"""API des telephones : creer ou rejoindre un poste, synchroniser, photos."""

import io
import json
import os
import uuid

from flask import Blueprint, current_app, g, jsonify, request, send_file

from . import parametres
from .db import get_db, maintenant, transaction
from .modele import ChampInvalide, date_trop_lointaine, valider_champs
from .securite import (acces_poste, api_erreur, api_protegee, appareil_courant,
                       compte_recent, creer_appareil, generer_code, ip_client,
                       normaliser_code, noter, origine_valide)
from .sync import Refus, appliquer, changements, id_valide, poste_public

bp = Blueprint("api", __name__, url_prefix="/api")

ROLES = ("chef", "equipier")


def _poste_ou_404(poste_id):
    if not id_valide(poste_id):
        return None
    return get_db().execute("SELECT * FROM postes WHERE id = ?", (poste_id,)).fetchone()


def _donner_acces(poste, personne="", role=""):
    """Rattache l'appareil courant (cree au besoin) au poste."""
    db = get_db()
    appareil = appareil_courant() or creer_appareil()
    t = maintenant()
    db.execute(
        "INSERT INTO acces (appareil_id, poste_id, personne, role, rejoint_le, vu_le) "
        "VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(appareil_id, poste_id) DO UPDATE SET vu_le = excluded.vu_le",
        (appareil["id"], poste["id"], personne, role, t, t))
    g.rafraichir_cookie = True
    return appareil


def _resume_acces(poste, appareil):
    acces = get_db().execute("SELECT * FROM acces WHERE appareil_id = ? AND poste_id = ?",
                             (appareil["id"], poste["id"])).fetchone()
    return {
        "poste": poste_public(poste),
        "csrf": appareil["csrf"],
        "moi": {"personne": acces["personne"], "role": acces["role"]},
    }


# ── Creation sur place ───────────────────────────────────────────────────

@bp.get("/postes-ope")
def postes_ope():
    """Postes d'OPE proches de la date du jour, pour preremplir la creation."""
    cle = f"ope:{ip_client()}"
    if compte_recent(cle, 3600) >= 120:
        return api_erreur("Trop de requêtes.", 429)
    noter(cle)
    # Liste publique : pas de noms de personnes (vehicules et chauffeurs exclus)
    return jsonify([dict(_donnees_depuis_ope(p, avec_vehicules=False), id=p["id"])
                    for p in parametres.postes_proches()])


def _donnees_depuis_ope(ope, avec_vehicules=True):
    donnees = {k: v for k, v in {
        "manif_nature": ope.get("nom", ""), "manif_lieu": ope.get("lieu", ""),
        "adresse": ope.get("adresse", ""), "numero_poste": ope.get("numero", ""),
        "date": ope.get("date", ""),
        "h_debut": ope.get("h_debut", ""), "h_fin": ope.get("h_fin", ""),
        "h_depart_local": ope.get("h_depart_local", ""),
        "h_retour_local": ope.get("h_retour_local", ""),
        "nature": ope.get("nature_dps", ""),
    }.items() if v}
    par_benevole = {b["id"]: b for b in parametres.referentiel()["benevoles"]}
    if avec_vehicules:
        # Chef de poste : le benevole affecte comme chef dans OPE
        for a in ope.get("equipe", []):
            b = par_benevole.get(a.get("benevole_id"))
            if b and a.get("role") in ("chef_poste", "chef_paps"):
                donnees["chef_poste"] = f"{b.get('prenom', '')} {b['nom']}".strip()
                break
    if avec_vehicules and ope.get("vehicules"):
        par_id = {v["id"]: v for v in parametres.referentiel()["vehicules"]}
        conducteurs = [par_benevole[a["benevole_id"]] for a in ope.get("equipe", [])
                       if a.get("role") == "conducteur_vpsp" and a.get("benevole_id") in par_benevole]
        vehicules = []
        for i, vid in enumerate(ope["vehicules"][:2]):
            v = par_id.get(vid)
            if not v:
                continue
            c = conducteurs[i] if i < len(conducteurs) else None
            vehicules.append({"immat": v["immatriculation"][:20], "role": "",
                              "chauffeur": f"{c.get('prenom', '')} {c['nom']}".strip()[:120] if c else ""})
        if vehicules:
            donnees["vehicules"] = vehicules
    # Meme controle que pour une saisie : un champ mal forme venu d'OPE est ignore
    propres = {}
    for cle_champ, valeur in donnees.items():
        try:
            propres.update(valider_champs("poste", {cle_champ: valeur}))
        except ChampInvalide:
            pass
    return propres


# Fonctions OPE -> lignes du tableau federal (chef, equipiers secouristes...)
FONCTIONS_OPE = {"chef": "chef", "chef_poste": "chef", "chef_paps": "chef", "chef_equipe": "chef",
                 "pse2": "equipier", "equipier": "equipier", "pse1": "secouriste",
                 "secouriste": "secouriste", "stagiaire": "stagiaire", "lat": "lat",
                 "medecin": "medecin"}


def _membres_depuis_ope(ope):
    par_id = {b["id"]: b for b in parametres.referentiel()["benevoles"]}
    membres = []
    for aff in ope.get("equipe", []):
        b = par_id.get(aff.get("benevole_id"))
        if not b:
            continue
        # Conducteur VPSP et roles inconnus : rang selon le diplome
        fonction = FONCTIONS_OPE.get(str(aff.get("role", "")).lower())
        if not fonction:
            fonction = "equipier" if b.get("diplome") in ("PSE2", "CO1", "CO2") else "secouriste"
        membres.append({"nom": b["nom"], "prenom": b.get("prenom", ""),
                        "qualification": b.get("diplome", ""), "fonction": fonction,
                        "equipe": "1", "benevole_id": b["id"]})
    return membres


@bp.post("/postes")
def creer_poste():
    if not origine_valide():
        return api_erreur("Origine refusée.", 403)
    cle = f"creation:{ip_client()}"
    if compte_recent(cle, 3600) >= current_app.config["CREATIONS_MAX"]:
        return api_erreur("Trop de postes créés depuis cet appareil. Réessayez dans une heure.", 429)
    corps = request.get_json(silent=True) or {}
    poste_id = corps.get("id")
    if not id_valide(poste_id):
        return api_erreur("Identifiant invalide.")
    db = get_db()
    existant = _poste_ou_404(poste_id)
    if existant:
        # Renvoi apres une coupure : seul l'appareil createur peut le reprendre
        appareil = appareil_courant()
        if appareil and db.execute("SELECT 1 FROM acces WHERE appareil_id = ? AND poste_id = ?",
                                   (appareil["id"], poste_id)).fetchone():
            return jsonify(_resume_acces(existant, appareil))
        return api_erreur("Identifiant déjà utilisé.", 409)
    try:
        champs = valider_champs("poste", corps.get("champs") or {})
    except ChampInvalide as e:
        return api_erreur(str(e))
    jours_max = current_app.config["PREPARATION_MAX_JOURS"]
    if champs.get("date") and date_trop_lointaine(champs["date"], jours_max):
        return api_erreur(f"Une main courante se prépare au plus {jours_max} jours à l'avance.")
    personne = str(corps.get("personne") or "")[:120].strip()
    ope = None
    if corps.get("ope_poste_id") is not None:
        ope = parametres.poste_ope(corps.get("ope_poste_id"))
    donnees = _donnees_depuis_ope(ope) if ope else {}
    donnees.update({k: v for k, v in champs.items() if v not in ("", None, [])})
    noter(cle)
    t = maintenant()
    with transaction(db):
        code = generer_code()
        while db.execute("SELECT 1 FROM postes WHERE code = ?", (code,)).fetchone():
            code = generer_code()
        db.execute(
            "INSERT INTO postes (id, code, origine, ope_poste_id, donnees, rev, rev_donnees, "
            "cree_le, cree_par, modifie_le) VALUES (?, ?, 'terrain', ?, ?, 1, 1, ?, ?, ?)",
            (poste_id, code, ope["id"] if ope else None, json.dumps(donnees, ensure_ascii=False),
             t, personne, t))
        if ope:
            for m in _membres_depuis_ope(ope):
                db.execute(
                    "INSERT INTO elements (id, poste_id, type, donnees, rev, cree_le, cree_par, "
                    "modifie_le, modifie_par) VALUES (?, ?, 'membre', ?, 1, ?, 'ALUPS-OPE', ?, 'ALUPS-OPE')",
                    (str(uuid.uuid4()), poste_id, json.dumps(m, ensure_ascii=False), t, t))
        db.execute(
            "INSERT INTO historique (poste_id, type, action, auteur, horodatage) "
            "VALUES (?, 'poste', 'creation', ?, ?)", (poste_id, personne or "Création sur place", t))
        poste = _poste_ou_404(poste_id)
        appareil = _donner_acces(poste, personne, "chef" if personne else "")
    return jsonify(_resume_acces(poste, appareil)), 201


# ── Rejoindre un poste ───────────────────────────────────────────────────

@bp.post("/rejoindre")
def rejoindre():
    if not origine_valide():
        return api_erreur("Origine refusée.", 403)
    conf = current_app.config
    cle = f"code:{ip_client()}"
    if (compte_recent(cle, conf["CODE_FENETRE_S"]) >= conf["CODE_ESSAIS_MAX"]
            or compte_recent("code:*", 3600) >= conf["CODE_ECHECS_GLOBAL_MAX"]):
        return api_erreur("Trop de codes erronés. Patientez quelques minutes.", 429)
    code = normaliser_code((request.get_json(silent=True) or {}).get("code"))
    poste = None
    if code:
        poste = get_db().execute("SELECT * FROM postes WHERE code = ?", (code,)).fetchone()
    if not poste:
        noter(cle)
        noter("code:*")
        return api_erreur("Code inconnu. Vérifiez-le auprès de votre chef de poste.", 404)
    if poste["statut"] == "validee":
        return api_erreur("Cette main courante est validée et close.", 410)
    with transaction(get_db()):
        appareil = _donner_acces(poste)
    return jsonify(_resume_acces(poste, appareil))


@bp.get("/mes-postes")
@api_protegee
def mes_postes():
    db = get_db()
    lignes = db.execute(
        "SELECT p.*, a.personne, a.role FROM acces a JOIN postes p ON p.id = a.poste_id "
        "WHERE a.appareil_id = ?", (appareil_courant()["id"],)).fetchall()
    return jsonify({"csrf": appareil_courant()["csrf"], "postes": [
        dict(poste_public(p), moi={"personne": p["personne"], "role": p["role"]}) for p in lignes]})


@bp.post("/postes/<poste_id>/identite")
@api_protegee
def identite(poste_id):
    acces_poste(poste_id)
    corps = request.get_json(silent=True) or {}
    role = corps.get("role")
    personne = corps.get("personne")
    if role not in ROLES or not isinstance(personne, str) or not 2 <= len(personne.strip()) <= 120:
        return api_erreur("Rôle ou nom invalide.")
    db = get_db()
    db.execute("UPDATE acces SET role = ?, personne = ?, vu_le = ? WHERE appareil_id = ? AND poste_id = ?",
               (role, personne.strip(), maintenant(), appareil_courant()["id"], poste_id))
    if role == "chef":
        db.execute("UPDATE postes SET cree_par = ? WHERE id = ? AND cree_par = ''", (personne.strip(), poste_id))
    db.execute("INSERT INTO historique (poste_id, type, action, auteur, horodatage) VALUES (?, 'acces', ?, ?, ?)",
               (poste_id, "connexion", f"{personne.strip()} ({'chef de poste' if role == 'chef' else 'équipier'})",
                maintenant()))
    return jsonify({"moi": {"personne": personne.strip(), "role": role}})


@bp.get("/postes/<poste_id>/qr.svg")
@api_protegee
def qr(poste_id):
    """QR code du lien d'acces (le code est dans le fragment # : il n'est ni
    envoye au serveur ni journalise par nginx quand on le scanne)."""
    import segno
    acces_poste(poste_id)
    poste = _poste_ou_404(poste_id)
    origine = request.host_url.rstrip("/") if current_app.config["DEBUG"] else current_app.config["ORIGINE"]
    lien = f"{origine}{request.script_root}/#rejoindre={poste['code']}"
    sortie = io.BytesIO()
    segno.make(lien, error="m").save(sortie, kind="svg", scale=8, border=2, dark="#1B3A6B", xmldecl=False)
    rep = current_app.response_class(sortie.getvalue(), mimetype="image/svg+xml")
    rep.headers["Cache-Control"] = "private, max-age=3600"
    return rep


@bp.post("/postes/<poste_id>/quitter")
@api_protegee
def quitter(poste_id):
    acces_poste(poste_id)
    get_db().execute("DELETE FROM acces WHERE appareil_id = ? AND poste_id = ?",
                     (appareil_courant()["id"], poste_id))
    return jsonify({"ok": True})


@bp.get("/postes/<poste_id>/contexte")
@api_protegee
def contexte(poste_id):
    """Ce qu'il faut au telephone pour travailler hors ligne."""
    acces = acces_poste(poste_id)
    db = get_db()
    appareils = [{"personne": a["personne"], "role": a["role"], "vu_le": a["vu_le"]}
                 for a in db.execute("SELECT personne, role, vu_le FROM acces WHERE poste_id = ? "
                                     "ORDER BY vu_le DESC", (poste_id,))]
    nb_participants = db.execute("SELECT COUNT(*) FROM participants WHERE poste_id = ?",
                                 (poste_id,)).fetchone()[0]
    p = parametres.tous()
    return jsonify({
        "moi": {"personne": acces["personne"], "role": acces["role"]},
        "benevoles": parametres.benevoles(),
        "vehicules": parametres.vehicules(),
        "motifs": p["motifs"], "gestes": p["gestes"], "evenements": p["evenements"],
        "cd": p["cd"], "association": p["association"],
        "appareils": appareils,
        "nb_participants": nb_participants,
    })


@bp.get("/postes/<poste_id>/participants")
@api_protegee
def participants(poste_id):
    acces_poste(poste_id)
    lignes = get_db().execute("SELECT donnees FROM participants WHERE poste_id = ? ORDER BY dossard",
                              (poste_id,)).fetchall()
    return jsonify([json.loads(r[0]) for r in lignes])


# ── Synchronisation ──────────────────────────────────────────────────────

@bp.post("/postes/<poste_id>/sync")
@api_protegee
def synchroniser(poste_id):
    acces = acces_poste(poste_id)
    db = get_db()
    poste = _poste_ou_404(poste_id)
    corps = request.get_json(silent=True) or {}
    depuis = corps.get("depuis", 0)
    if not isinstance(depuis, int) or depuis < 0:
        return api_erreur("Révision invalide.")
    ops = corps.get("ops") or []
    resultats = []
    if ops:
        if not acces["role"] or not acces["personne"]:
            return api_erreur("Indiquez d'abord qui vous êtes.", 409, raison="identite")
        try:
            resultats = appliquer(db, poste, acces, ops)
        except Refus as e:
            return api_erreur(e.message, raison=e.raison)
    t = maintenant()
    db.execute("UPDATE acces SET vu_le = ? WHERE appareil_id = ? AND poste_id = ?",
               (t, acces["appareil_id"], poste_id))
    db.execute("UPDATE appareils SET vu_le = ? WHERE id = ?", (t, acces["appareil_id"]))
    g.rafraichir_cookie = True
    reponse = changements(db, poste_id, depuis)
    reponse["resultats"] = resultats
    return jsonify(reponse)


# ── Photos (jamais imprimees) ────────────────────────────────────────────

def _dossier_photos(poste_id):
    chemin = os.path.join(current_app.config["DATA_DIR"], "photos", poste_id)
    os.makedirs(chemin, mode=0o700, exist_ok=True)
    return chemin


def traiter_image(flux):
    """Ouvre l'image avec Pillow, refuse tout ce qui n'est pas une vraie
    photo, la redresse, la reduit et la reencode en JPEG sans metadonnees
    (GPS, appareil...)."""
    from PIL import Image, ImageOps, UnidentifiedImageError
    conf = current_app.config
    Image.MAX_IMAGE_PIXELS = conf["PHOTO_MAX_PIXELS"]
    donnees = flux.read(conf["PHOTO_MAX_OCTETS"] + 1)
    if len(donnees) > conf["PHOTO_MAX_OCTETS"]:
        raise ValueError("Photo trop lourde.")
    try:
        with Image.open(io.BytesIO(donnees)) as im:
            if im.format not in ("JPEG", "PNG", "WEBP"):
                raise ValueError("Format de photo non pris en charge.")
            im.verify()
        im = Image.open(io.BytesIO(donnees))
        im = ImageOps.exif_transpose(im).convert("RGB")
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, SyntaxError):
        raise ValueError("Fichier illisible : ce n'est pas une photo.")
    cote = conf["PHOTO_COTE_MAX"]
    im.thumbnail((cote, cote))
    sortie = io.BytesIO()
    im.save(sortie, "JPEG", quality=82, optimize=True, progressive=True)
    return sortie.getvalue(), im.width, im.height


@bp.post("/postes/<poste_id>/photos")
@api_protegee
def envoyer_photo(poste_id):
    acces = acces_poste(poste_id)
    if not acces["personne"]:
        return api_erreur("Indiquez d'abord qui vous êtes.", 409, raison="identite")
    db = get_db()
    photo_id, element_id = request.form.get("id"), request.form.get("element_id")
    if not id_valide(photo_id) or not id_valide(element_id) or "fichier" not in request.files:
        return api_erreur("Photo invalide.")
    if db.execute("SELECT 1 FROM photos WHERE id = ?", (photo_id,)).fetchone():
        return jsonify({"ok": True})  # deja recue
    poste = _poste_ou_404(poste_id)
    if poste["statut"] == "validee":
        return api_erreur("La main courante est validée.", 409, raison="verrouillee")
    element = db.execute("SELECT * FROM elements WHERE id = ? AND poste_id = ? AND type = 'intervention'",
                         (element_id, poste_id)).fetchone()
    if not element:
        # L'intervention n'est pas encore arrivee : le telephone renverra
        return api_erreur("Intervention pas encore synchronisée.", 409, raison="attente")
    try:
        contenu, largeur, hauteur = traiter_image(request.files["fichier"].stream)
    except ValueError as e:
        return api_erreur(str(e), 415)
    chemin = os.path.join(_dossier_photos(poste_id), f"{photo_id}.jpg")
    fd = os.open(chemin, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(contenu)
    from .sync import acces_auteur, _nouvelle_rev, _tracer
    with transaction(db):
        rev = _nouvelle_rev(db, poste_id)
        db.execute("INSERT INTO photos (id, poste_id, element_id, largeur, hauteur, taille, rev, cree_le, cree_par) "
                   "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                   (photo_id, poste_id, element_id, largeur, hauteur, len(contenu), rev, maintenant(),
                    acces_auteur(acces)))
        _tracer(db, poste_id, element_id, "photo", "ajout", acces_auteur(acces), {})
    return jsonify({"ok": True}), 201


@bp.get("/postes/<poste_id>/photos/<photo_id>")
@api_protegee
def lire_photo(poste_id, photo_id):
    acces_poste(poste_id)
    if not id_valide(photo_id):
        return api_erreur("Introuvable.", 404)
    ligne = get_db().execute("SELECT * FROM photos WHERE id = ? AND poste_id = ? AND supprime = 0",
                             (photo_id, poste_id)).fetchone()
    if not ligne:
        return api_erreur("Introuvable.", 404)
    return send_file(os.path.join(_dossier_photos(poste_id), f"{photo_id}.jpg"),
                     mimetype="image/jpeg", max_age=0)


@bp.post("/postes/<poste_id>/photos/<photo_id>/supprimer")
@api_protegee
def supprimer_photo(poste_id, photo_id):
    acces = acces_poste(poste_id)
    db = get_db()
    poste = _poste_ou_404(poste_id)
    if poste["statut"] == "validee":
        return api_erreur("La main courante est validée.", 409, raison="verrouillee")
    ligne = db.execute("SELECT * FROM photos WHERE id = ? AND poste_id = ?", (photo_id, poste_id)).fetchone() \
        if id_valide(photo_id) else None
    if not ligne:
        return api_erreur("Introuvable.", 404)
    from .sync import acces_auteur, _nouvelle_rev, _tracer
    with transaction(db):
        rev = _nouvelle_rev(db, poste_id)
        db.execute("UPDATE photos SET supprime = 1, rev = ? WHERE id = ?", (rev, photo_id))
        _tracer(db, poste_id, ligne["element_id"], "photo", "suppression", acces_auteur(acces), {})
    try:
        os.remove(os.path.join(_dossier_photos(poste_id), f"{photo_id}.jpg"))
    except OSError:
        pass
    return jsonify({"ok": True})


# ── Bibliotheque commune des bilans personnalises ───────────────────────

def _modele_public(ligne, avec_blocs=False):
    blocs = json.loads(ligne["blocs"])
    m = {"id": ligne["id"], "nom": ligne["nom"], "auteur": ligne["auteur"], "cree_le": ligne["cree_le"],
         "champs": [b["libelle"] for b in blocs if b["type"] != "titre"]}
    if avec_blocs:
        m["blocs"] = blocs
    return m


@bp.get("/postes/<poste_id>/bibliotheque")
@api_protegee
def bibliotheque(poste_id):
    acces_poste(poste_id)
    return jsonify([_modele_public(r) for r in get_db().execute(
        "SELECT * FROM bilans_modeles ORDER BY nom COLLATE NOCASE")])


@bp.get("/postes/<poste_id>/bibliotheque/<modele_id>")
@api_protegee
def modele_bibliotheque(poste_id, modele_id):
    acces_poste(poste_id)
    ligne = get_db().execute("SELECT * FROM bilans_modeles WHERE id = ?", (modele_id,)).fetchone() \
        if id_valide(modele_id) else None
    if not ligne:
        return api_erreur("Ce bilan n'est plus dans la bibliothèque.", 404)
    return jsonify(_modele_public(ligne, avec_blocs=True))


@bp.post("/postes/<poste_id>/bibliotheque")
@api_protegee
def enregistrer_modele(poste_id):
    """Copie un bilan du poste dans la bibliotheque. Il n'y sera plus modifie."""
    acces = acces_poste(poste_id)
    if acces["role"] != "chef":
        return api_erreur("Seul le chef de poste peut enregistrer un bilan.", 403)
    corps = request.get_json(silent=True) or {}
    try:
        champs = valider_champs("bilan", {"nom": corps.get("nom"), "blocs": corps.get("blocs")})
    except ChampInvalide as e:
        return api_erreur(str(e))
    if not champs["nom"] or not any(b["type"] != "titre" for b in champs["blocs"]):
        return api_erreur("Il faut un nom et au moins un champ pour enregistrer le bilan.")
    conf = current_app.config
    cle = f"bibliotheque:{ip_client()}"
    if compte_recent(cle, 3600) >= conf["BIBLIOTHEQUE_AJOUTS_MAX"]:
        return api_erreur("Trop d'enregistrements depuis cet appareil. Réessayez dans une heure.", 429)
    db = get_db()
    with transaction(db):
        if db.execute("SELECT COUNT(*) FROM bilans_modeles").fetchone()[0] >= conf["BIBLIOTHEQUE_MAX"]:
            return api_erreur("La bibliothèque est pleine : demandez à un ROOT de faire le ménage.", 409)
        if db.execute("SELECT 1 FROM bilans_modeles WHERE nom = ?", (champs["nom"],)).fetchone():
            return api_erreur("Un bilan porte déjà ce nom dans la bibliothèque : choisissez-en un autre.",
                              409, raison="nom")
        noter(cle)
        modele_id = str(uuid.uuid4())
        db.execute("INSERT INTO bilans_modeles (id, nom, blocs, auteur, cree_le) VALUES (?, ?, ?, ?, ?)",
                   (modele_id, champs["nom"], json.dumps(champs["blocs"], ensure_ascii=False),
                    acces["personne"] or "", maintenant()))
    return jsonify({"ok": True, "id": modele_id}), 201


@bp.errorhandler(Refus)
def _refus(e):
    return api_erreur(e.message, raison=e.raison)
