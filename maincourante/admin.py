"""Administration, reservee aux ROOT d'ALUPS-OPE (connexion par lien signe)."""

import csv
import io
import json
import os
import shutil
import uuid
from datetime import datetime, timedelta, timezone
from functools import wraps

from flask import (Blueprint, abort, current_app, flash, g, jsonify, redirect,
                   render_template, request, send_file, url_for)

from . import parametres
from .db import get_db, maintenant, transaction
from .impression import PARIS, date_fr, horodatage_fr, preparer, signature_svg, valeur_affichee
from .modele import (CHAMPS, LIBELLES_FONCTION, ChampInvalide, age, heure_courte,
                     synthese, valider_champs)
from .securite import (COOKIE_ADMIN, compte_recent, generer_code, hacher, ip_client,
                       nouveau_jeton, noter, origine_valide, poser_cookie,
                       verifier_jeton_sso)
from .sync import element_public, id_valide

bp = Blueprint("admin", __name__, url_prefix="/admin")


def _limite(minutes):
    return (datetime.now(timezone.utc) - timedelta(minutes=minutes)).strftime("%Y-%m-%dT%H:%M:%S")


def admin_courant():
    jeton = request.cookies.get(COOKIE_ADMIN)
    if not jeton or len(jeton) > 100:
        return None
    db = get_db()
    ligne = db.execute("SELECT * FROM admins WHERE jeton_hash = ?", (hacher(jeton),)).fetchone()
    conf = current_app.config
    if not ligne:
        return None
    if ligne["cree_le"] < _limite(conf["ADMIN_SESSION_MIN"]) or ligne["vu_le"] < _limite(conf["ADMIN_INACTIF_MIN"]):
        db.execute("DELETE FROM admins WHERE id = ?", (ligne["id"],))
        return None
    db.execute("UPDATE admins SET vu_le = ? WHERE id = ?", (maintenant(), ligne["id"]))
    return ligne


def admin_requis(f):
    @wraps(f)
    def decore(*args, **kwargs):
        g.admin = admin_courant()
        if not g.admin:
            return render_template("admin/expire.html"), 401
        if request.method == "POST":
            if not origine_valide() or request.form.get("_csrf") != g.admin["csrf"]:
                abort(403)
        return f(*args, **kwargs)
    return decore


def journaliser(action, cible=""):
    get_db().execute("INSERT INTO journal_admin (horodatage, utilisateur, action, cible) VALUES (?, ?, ?, ?)",
                     (maintenant(), g.admin["utilisateur"] if g.get("admin") else "?", action, cible))


@bp.app_template_global()
def csrf_admin():
    return g.admin["csrf"] if g.get("admin") else ""


bp.add_app_template_filter(date_fr, "date_fr")
bp.add_app_template_filter(horodatage_fr, "horodatage")
bp.add_app_template_filter(valeur_affichee, "valeur_bilan")
bp.add_app_template_filter(heure_courte, "heure")
bp.add_app_template_global(signature_svg)


# ── Connexion par lien signe depuis OPE ──────────────────────────────────

@bp.get("/connexion")
def connexion():
    return render_template("admin/connexion.html")


@bp.post("/connexion")
def connexion_post():
    if not origine_valide():
        abort(403)
    cle = f"sso:{ip_client()}"
    if compte_recent(cle, 900) >= 20:
        return jsonify({"erreur": "Trop de tentatives."}), 429
    noter(cle)
    res = verifier_jeton_sso((request.get_json(silent=True) or {}).get("jeton"))
    if not res:
        return jsonify({"erreur": "Lien expiré ou invalide : rouvrez depuis ALUPS-OPE."}), 403
    utilisateur, cible = res
    jeton, csrf, t = nouveau_jeton(), nouveau_jeton(), maintenant()
    db = get_db()
    db.execute("INSERT INTO admins (jeton_hash, csrf, utilisateur, cree_le, vu_le) VALUES (?, ?, ?, ?, ?)",
               (hacher(jeton), csrf, utilisateur, t, t))
    db.execute("INSERT INTO journal_admin (horodatage, utilisateur, action) VALUES (?, ?, 'Connexion')",
               (t, utilisateur))
    rep = jsonify({"redirection": request.script_root + cible})
    poser_cookie(rep, COOKIE_ADMIN, jeton, current_app.config["ADMIN_SESSION_MIN"] * 60)
    return rep


@bp.post("/deconnexion")
@admin_requis
def deconnexion():
    get_db().execute("DELETE FROM admins WHERE id = ?", (g.admin["id"],))
    rep = redirect(url_for("admin.connexion"))
    rep.delete_cookie(COOKIE_ADMIN, path=current_app.config["PREFIX"] + "/")
    return rep


# ── Liste ────────────────────────────────────────────────────────────────

def _resume(ligne):
    d = json.loads(ligne["donnees"])
    return {
        "id": ligne["id"], "code": ligne["code"], "statut": ligne["statut"], "origine": ligne["origine"],
        "manif": d.get("manif_nature") or "Sans nom", "lieu": d.get("manif_lieu", ""),
        "date": d.get("date") or ligne["cree_le"][:10], "numero": d.get("numero_poste", ""),
        "chef": d.get("chef_poste", ""), "nb_inter": ligne["nb_inter"],
        "valide_le": ligne["valide_le"], "imprime_le": ligne["imprime_le"], "purge_le": ligne["purge_le"],
        "cree_le": ligne["cree_le"],
    }


@bp.get("/")
@admin_requis
def liste():
    lignes = get_db().execute(
        "SELECT p.*, (SELECT COUNT(*) FROM elements e WHERE e.poste_id = p.id AND e.type = 'intervention' "
        "AND e.supprime = 0) AS nb_inter FROM postes p ORDER BY p.cree_le DESC").fetchall()
    postes = [_resume(l) for l in lignes]
    groupes = {
        "a_imprimer": [p for p in postes if p["statut"] == "validee" and not p["imprime_le"]],
        "en_cours": [p for p in postes if p["statut"] != "validee"],
        "imprimees": [p for p in postes if p["imprime_le"]],
    }
    return render_template("admin/liste.html", groupes=groupes)


# ── Preparation d'une main courante ──────────────────────────────────────

@bp.route("/preparer", methods=["GET", "POST"])
@admin_requis
def preparer_poste():
    postes_ope = sorted(parametres.referentiel()["postes"], key=lambda p: p.get("date", ""))
    if request.method == "POST":
        from .api import _donnees_depuis_ope, _membres_depuis_ope
        ope = None
        if request.form.get("ope_poste_id"):
            try:
                ope = parametres.poste_ope(int(request.form["ope_poste_id"]))
            except ValueError:
                ope = None
        champs = {k: request.form.get(k, "") for k in
                  ("manif_nature", "manif_lieu", "adresse", "numero_poste", "date", "h_debut", "h_fin",
                   "h_depart_local", "h_retour_local", "nature", "chef_poste", "presence")}
        try:
            champs = valider_champs("poste", champs)
        except ChampInvalide as e:
            flash(f"Champ invalide — {e}", "danger")
            return render_template("admin/preparer.html", postes_ope=postes_ope, saisie=request.form)
        donnees = _donnees_depuis_ope(ope) if ope else {}
        donnees.update({k: v for k, v in champs.items() if v})
        db = get_db()
        poste_id, t = str(uuid.uuid4()), maintenant()
        with transaction(db):
            code = generer_code()
            while db.execute("SELECT 1 FROM postes WHERE code = ?", (code,)).fetchone():
                code = generer_code()
            db.execute(
                "INSERT INTO postes (id, code, origine, ope_poste_id, donnees, rev, rev_donnees, cree_le, "
                "cree_par, modifie_le) VALUES (?, ?, 'admin', ?, ?, 1, 1, ?, ?, ?)",
                (poste_id, code, ope["id"] if ope else None, json.dumps(donnees, ensure_ascii=False),
                 t, g.admin["utilisateur"], t))
            if ope:
                for m in _membres_depuis_ope(ope):
                    db.execute(
                        "INSERT INTO elements (id, poste_id, type, donnees, rev, cree_le, cree_par, modifie_le, "
                        "modifie_par) VALUES (?, ?, 'membre', ?, 1, ?, 'ALUPS-OPE', ?, 'ALUPS-OPE')",
                        (str(uuid.uuid4()), poste_id, json.dumps(m, ensure_ascii=False), t, t))
            db.execute("INSERT INTO historique (poste_id, type, action, auteur, horodatage) "
                       "VALUES (?, 'poste', 'preparation', ?, ?)", (poste_id, g.admin["utilisateur"], t))
            journaliser("Préparation", poste_id)
        flash(f"Main courante préparée. Code à transmettre au chef de poste : {code}", "success")
        return redirect(url_for("admin.fiche", poste_id=poste_id))

    # Ouverte depuis la fiche d'un poste OPE : formulaire prerempli
    saisie = {}
    ope_id = request.args.get("ope_poste_id", "")
    if ope_id.isdigit():
        from .api import _donnees_depuis_ope
        ope = parametres.poste_ope(int(ope_id))
        if ope:
            saisie = {k: v for k, v in _donnees_depuis_ope(ope).items() if isinstance(v, str)}
            saisie["ope_poste_id"] = ope_id
        else:
            flash("Ce poste n'est pas encore connu de MainCourante (il arrive avec le prochain envoi d'OPE, "
                  "ou sa date est hors de la période transmise).", "warning")
    return render_template("admin/preparer.html", postes_ope=postes_ope, saisie=saisie)


# ── Fiche ────────────────────────────────────────────────────────────────

def _charger(poste_id):
    if not id_valide(poste_id):
        abort(404)
    db = get_db()
    poste = db.execute("SELECT * FROM postes WHERE id = ?", (poste_id,)).fetchone()
    if not poste:
        abort(404)
    elements = [element_public(e) for e in db.execute(
        "SELECT * FROM elements WHERE poste_id = ? ORDER BY cree_le", (poste_id,))]
    return poste, elements


@bp.get("/mc/<poste_id>")
@admin_requis
def fiche(poste_id):
    poste, elements = _charger(poste_id)
    db = get_db()
    d = json.loads(poste["donnees"])
    photos = {}
    for ph in db.execute("SELECT * FROM photos WHERE poste_id = ? AND supprime = 0 ORDER BY cree_le",
                         (poste_id,)):
        photos.setdefault(ph["element_id"], []).append(ph)
    historique = db.execute("SELECT * FROM historique WHERE poste_id = ? ORDER BY id DESC LIMIT 500",
                            (poste_id,)).fetchall()
    synth, auto = synthese(d, elements)
    nb_participants = db.execute("SELECT COUNT(*) FROM participants WHERE poste_id = ?", (poste_id,)).fetchone()[0]
    jour = d.get("date") or poste["cree_le"][:10]
    inters = sorted((e for e in elements if e["type"] == "intervention" and not e["supprime"]),
                    key=lambda e: e["donnees"].get("h_arrivee") or "")
    for e in inters:
        e["age"] = age(e["donnees"].get("naissance"), jour)
    return render_template(
        "admin/fiche.html", poste=poste, d=d, inters=inters,
        evenements=sorted((e for e in elements if e["type"] == "evenement" and not e["supprime"]),
                          key=lambda e: e["donnees"].get("h_debut") or ""),
        membres=[e for e in elements if e["type"] == "membre" and not e["supprime"]],
        photos=photos, historique=[dict(h, champs=json.loads(h["champs"])) for h in historique],
        synth=synth, auto=auto, nb_participants=nb_participants, fonctions=LIBELLES_FONCTION)


@bp.get("/mc/<poste_id>/photo/<photo_id>")
@admin_requis
def photo(poste_id, photo_id):
    if not id_valide(poste_id) or not id_valide(photo_id):
        abort(404)
    ligne = get_db().execute("SELECT 1 FROM photos WHERE id = ? AND poste_id = ? AND supprime = 0",
                             (photo_id, poste_id)).fetchone()
    if not ligne:
        abort(404)
    return send_file(os.path.join(current_app.config["DATA_DIR"], "photos", poste_id, f"{photo_id}.jpg"),
                     mimetype="image/jpeg", max_age=0)


@bp.get("/mc/<poste_id>/impression")
@admin_requis
def impression(poste_id):
    poste, elements = _charger(poste_id)
    journaliser("Aperçu d'impression", poste_id)
    return render_template("impression.html", poste=poste,
                           **preparer(poste, elements, parametres.tous()))


@bp.post("/mc/<poste_id>/imprimee")
@admin_requis
def marquer_imprimee(poste_id):
    poste, _ = _charger(poste_id)
    if poste["statut"] != "validee":
        flash("Seule une main courante validée peut être déclarée imprimée.", "danger")
        return redirect(url_for("admin.fiche", poste_id=poste_id))
    if not poste["imprime_le"]:
        t = datetime.now(timezone.utc)
        purge = t + timedelta(days=current_app.config["PURGE_APRES_IMPRESSION_JOURS"])
        get_db().execute("UPDATE postes SET imprime_le = ?, purge_le = ? WHERE id = ?",
                         (maintenant(), purge.strftime("%Y-%m-%dT%H:%M:%SZ"), poste_id))
        journaliser("Impression confirmée", poste_id)
        flash(f"Impression enregistrée : les données seront supprimées le {purge.astimezone(PARIS):%d/%m/%Y}.", "success")
    return redirect(url_for("admin.fiche", poste_id=poste_id))


@bp.post("/mc/<poste_id>/supprimer")
@admin_requis
def supprimer(poste_id):
    poste, _ = _charger(poste_id)
    if poste["statut"] == "validee":
        flash("Une main courante validée ne peut pas être supprimée : elle le sera 30 jours après impression.",
              "danger")
        return redirect(url_for("admin.fiche", poste_id=poste_id))
    if request.form.get("confirmation", "").strip().upper() != poste["code"].replace("-", ""):
        flash("Confirmation incorrecte : recopiez le code du poste sans tiret.", "danger")
        return redirect(url_for("admin.fiche", poste_id=poste_id))
    effacer_poste(get_db(), current_app.config["DATA_DIR"], poste_id)
    journaliser("Suppression", poste_id)
    flash("Main courante supprimée.", "success")
    return redirect(url_for("admin.liste"))


# ── Bibliotheque commune des bilans personnalises ───────────────────────

TYPES_BLOCS = {"titre": "Titre de section", "choix": "Liste", "nombre": "Nombre", "texte": "Texte",
               "ouinon": "Oui / Non", "heure": "Heure"}


@bp.get("/bilans")
@admin_requis
def bilans():
    modeles = [dict(r, blocs=json.loads(r["blocs"])) for r in get_db().execute(
        "SELECT * FROM bilans_modeles ORDER BY nom COLLATE NOCASE")]
    return render_template("admin/bilans.html", modeles=modeles, types=TYPES_BLOCS,
                           maxi=current_app.config["BIBLIOTHEQUE_MAX"])


@bp.post("/bilans/<modele_id>/supprimer")
@admin_requis
def supprimer_bilan(modele_id):
    db = get_db()
    ligne = db.execute("SELECT nom FROM bilans_modeles WHERE id = ?", (modele_id,)).fetchone() \
        if id_valide(modele_id) else None
    if ligne:
        db.execute("DELETE FROM bilans_modeles WHERE id = ?", (modele_id,))
        journaliser("Bilan retiré de la bibliothèque", ligne["nom"])
        flash(f"« {ligne['nom']} » retiré de la bibliothèque. Les mains courantes qui l'utilisent gardent leur copie.",
              "success")
    return redirect(url_for("admin.bilans"))


def effacer_poste(db, data_dir, poste_id):
    db.execute("DELETE FROM postes WHERE id = ?", (poste_id,))
    shutil.rmtree(os.path.join(data_dir, "photos", poste_id), ignore_errors=True)


# ── Participants (courses) ───────────────────────────────────────────────

COLONNES_PARTICIPANTS = ["dossard", "nom", "prenom", "naissance", "telephone", "adresse",
                         "code_postal", "ville", "pays"]


def _cle_colonne(nom):
    import unicodedata
    nom = unicodedata.normalize("NFKD", nom).encode("ascii", "ignore").decode().lower().strip()
    return {"prenom": "prenom", "date_naissance": "naissance", "date de naissance": "naissance",
            "naissance": "naissance", "tel": "telephone", "telephone": "telephone", "cp": "code_postal",
            "code postal": "code_postal", "code_postal": "code_postal"}.get(nom, nom)


def lire_participants(contenu):
    """CSV UTF-8 (separateur ; ou ,) avec ligne d'en-tete. Colonnes :
    dossard (obligatoire), nom (obligatoire), prenom, naissance (JJ/MM/AAAA ou
    AAAA-MM-JJ), telephone, adresse, code_postal, ville, pays."""
    texte = contenu.decode("utf-8-sig")
    try:
        dialecte = csv.Sniffer().sniff(texte[:4096], delimiters=";,\t")
    except csv.Error:
        dialecte = csv.excel
        dialecte.delimiter = ";"
    lecteur = csv.DictReader(io.StringIO(texte), dialect=dialecte)
    if not lecteur.fieldnames:
        raise ValueError("Fichier vide.")
    lecteur.fieldnames = [_cle_colonne(c or "") for c in lecteur.fieldnames]
    if "dossard" not in lecteur.fieldnames or "nom" not in lecteur.fieldnames:
        raise ValueError("Les colonnes « dossard » et « nom » sont obligatoires.")
    resultat, vus = [], set()
    for n, ligne in enumerate(lecteur, start=2):
        if n > 50001:
            raise ValueError("50 000 participants maximum.")
        dossard = (ligne.get("dossard") or "").strip()[:20]
        if not dossard:
            continue
        if dossard in vus:
            raise ValueError(f"Ligne {n} : dossard {dossard} en double.")
        vus.add(dossard)
        naissance = (ligne.get("naissance") or "").strip()
        if naissance and "/" in naissance:
            try:
                j, m, a = naissance.split("/")
                naissance = f"{int(a):04d}-{int(m):02d}-{int(j):02d}"
            except ValueError:
                raise ValueError(f"Ligne {n} : date de naissance illisible ({naissance}).")
        pays = (ligne.get("pays") or "").strip()
        etranger = bool(pays) and pays.lower() not in ("france", "fr")
        brut = {
            "dossard": dossard, "nom": (ligne.get("nom") or "").strip(),
            "prenom": (ligne.get("prenom") or "").strip(), "naissance": naissance,
            "telephone": (ligne.get("telephone") or "").strip(), "adresse": (ligne.get("adresse") or "").strip(),
            "cp": "" if etranger else (ligne.get("code_postal") or "").strip(),
            "ville": "" if etranger else (ligne.get("ville") or "").strip(),
            "pays": pays if etranger else "", "etranger": etranger,
        }
        try:
            propre = valider_champs("intervention", {k: v for k, v in brut.items()})
        except ChampInvalide as e:
            raise ValueError(f"Ligne {n} : {e}")
        resultat.append(propre)
    if not resultat:
        raise ValueError("Aucun participant trouvé.")
    return resultat


@bp.post("/mc/<poste_id>/participants")
@admin_requis
def importer_participants(poste_id):
    poste, _ = _charger(poste_id)
    if poste["statut"] == "validee":
        abort(409)
    fichier = request.files.get("fichier")
    if not fichier:
        flash("Choisissez un fichier CSV.", "danger")
        return redirect(url_for("admin.fiche", poste_id=poste_id))
    contenu = fichier.stream.read(current_app.config["IMPORT_MAX_OCTETS"] + 1)
    try:
        if len(contenu) > current_app.config["IMPORT_MAX_OCTETS"]:
            raise ValueError("Fichier trop lourd (5 Mo maximum).")
        liste = lire_participants(contenu)
    except (ValueError, UnicodeDecodeError) as e:
        flash(f"Import refusé : {e if isinstance(e, ValueError) else 'le fichier doit être en UTF-8.'}", "danger")
        return redirect(url_for("admin.fiche", poste_id=poste_id))
    db = get_db()
    with transaction(db):
        db.execute("DELETE FROM participants WHERE poste_id = ?", (poste_id,))
        db.executemany("INSERT INTO participants (poste_id, dossard, donnees) VALUES (?, ?, ?)",
                       [(poste_id, p["dossard"], json.dumps(p, ensure_ascii=False)) for p in liste])
        journaliser(f"Import de {len(liste)} participants", poste_id)
    flash(f"{len(liste)} participants importés.", "success")
    return redirect(url_for("admin.fiche", poste_id=poste_id))


@bp.get("/modele-participants.csv")
@admin_requis
def modele_participants():
    contenu = (";".join(COLONNES_PARTICIPANTS) + "\n"
               "101;DUPOND;Samuel;12/03/1990;0606060606;10 rue des Corneilles;91540;Mennecy;\n"
               "102;MARTIN;Léa;2010-05-21;;;;;Belgique\n")
    return send_file(io.BytesIO(contenu.encode("utf-8-sig")), mimetype="text/csv",
                     as_attachment=True, download_name="modele-participants.csv")


# ── Parametres ───────────────────────────────────────────────────────────

@bp.route("/parametres", methods=["GET", "POST"])
@admin_requis
def reglages():
    if request.method == "POST":
        def liste_lignes(nom, maxi):
            items = [l.strip()[:80] for l in request.form.get(nom, "").splitlines() if l.strip()]
            return list(dict.fromkeys(items))[:maxi]
        parametres.ecrire("cd", request.form.get("cd", "").strip()[:10])
        parametres.ecrire("association", request.form.get("association", "").strip()[:80])
        parametres.ecrire("motifs", liste_lignes("motifs", 80))
        parametres.ecrire("gestes", liste_lignes("gestes", 80))
        parametres.ecrire("evenements", [l[:200] for l in liste_lignes("evenements", 30)])
        journaliser("Paramètres modifiés")
        flash("Paramètres enregistrés.", "success")
        return redirect(url_for("admin.reglages"))
    return render_template("admin/parametres.html", p=parametres.tous(), ref=parametres.referentiel())
