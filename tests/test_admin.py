"""Administration (connexion depuis OPE), impression, import, purge, API interne."""

import io
import json
import time
import uuid
from datetime import datetime, timedelta, timezone

from conftest import ORIGINE
from maincourante.securite import (b64url, fabriquer_jeton_sso, lire_cle_ope, signer,
                                   signer_requete_interne)


def _cle(app):
    with app.app_context():
        return lire_cle_ope()


def connecter_admin(app, client):
    jeton = fabriquer_jeton_sso(_cle(app), "arthur")
    rep = client.post("/admin/connexion", json={"jeton": jeton}, headers={"Origin": ORIGINE},
                      base_url="https://exemple.test")
    assert rep.status_code == 200, rep.json
    page = client.get("/admin/", base_url="https://exemple.test")
    csrf = page.data.decode().split('name="_csrf" value="')[1].split('"')[0]
    return csrf


def test_admin_ferme_sans_jeton(app):
    c = app.test_client()
    assert c.get("/admin/", base_url="https://exemple.test").status_code == 401


def test_jeton_sso_usage_unique_et_signe(app):
    c = app.test_client()
    jeton = fabriquer_jeton_sso(_cle(app), "arthur")
    h = {"Origin": ORIGINE}
    assert c.post("/admin/connexion", json={"jeton": jeton}, headers=h, base_url="https://exemple.test").status_code == 200
    assert c.post("/admin/connexion", json={"jeton": jeton}, headers=h, base_url="https://exemple.test").status_code == 403
    faux = fabriquer_jeton_sso(b"x" * 64, "pirate")
    assert c.post("/admin/connexion", json={"jeton": faux}, headers=h, base_url="https://exemple.test").status_code == 403
    perime = fabriquer_jeton_sso(_cle(app), "arthur", duree_s=-5)
    assert c.post("/admin/connexion", json={"jeton": perime}, headers=h, base_url="https://exemple.test").status_code == 403
    # Charge modifiee (role ROOT retire puis signature recalculee impossible sans la cle)
    charge = b64url(json.dumps({"u": "x", "r": True, "c": "/admin/", "e": int(time.time()) + 30, "n": "a" * 16}).encode())
    assert c.post("/admin/connexion", json={"jeton": f"{charge}.{'0' * 64}"}, headers=h,
                  base_url="https://exemple.test").status_code == 403


def test_cible_sso_limitee_a_l_admin(app):
    c = app.test_client()
    jeton = fabriquer_jeton_sso(_cle(app), "arthur", cible="//pirate.test/")
    rep = c.post("/admin/connexion", json={"jeton": jeton}, headers={"Origin": ORIGINE}, base_url="https://exemple.test")
    assert rep.json["redirection"] == "/admin/"


def test_parcours_complet_admin(app, tel):
    poste_id, code = tel.creer_poste(adresse="5 rue DUPOND\n91100 Corbeil-Essonnes", numero_poste="91-ALB-2154")
    tel.identite(poste_id)
    i, m = str(uuid.uuid4()), str(uuid.uuid4())
    sig = {"l": 300, "h": 150, "t": [[10, 10, 50, 60, 90, 20]]}
    tel.sync(poste_id, [
        {"action": "creer", "type": "membre", "id": m, "champs": {"nom": "DUPOND", "prenom": "Jacques", "fonction": "chef", "signature": sig}},
        {"action": "creer", "type": "intervention", "id": i, "champs": {
            "statut": "terminee", "h_arrivee": "2026-10-23T08:15", "h_depart": "2026-10-23T08:25",
            "nom": "Dupond", "prenom": "Samuel", "naissance": "2012-03-01", "adresse": "10 rue des Corneilles",
            "cp": "91540", "ville": "Mennecy", "telephone": "0606060606", "rl_nom": "DUPOND", "rl_prenom": "Marie",
            "rl_qualite": "Mère", "rl_tel": "0707070707", "motifs": ["Plaie"], "detail": "genou droit",
            "gestes": ["Désinfection", "Pansement", "DAE"], "depart_mode": "LSP", "depart_lsp": "retour"}},
        {"action": "creer", "type": "evenement", "id": str(uuid.uuid4()), "champs": {
            "categorie": "horodatage", "libelle": "Ouverture du poste au SAMU", "h_debut": "2026-10-23T08:00"}},
        {"action": "valider", "type": "poste", "id": poste_id, "champs": {
            "signature_chef": sig, "signature_organisateur": sig, "organisateur_nom": "MARTIN", "organisateur_prenom": "Paul",
            "h_fin": "18:00", "h_retour_local": "18:45"}},
    ])
    c = app.test_client()
    csrf = connecter_admin(app, c)
    b = "https://exemple.test"
    assert "Finale coupe" in c.get("/admin/", base_url=b).data.decode()
    fiche = c.get(f"/admin/mc/{poste_id}", base_url=b).data.decode()
    assert "Samuel" in fiche and "Représentant légal" in fiche

    page = c.get(f"/admin/mc/{poste_id}/impression", base_url=b).data.decode()
    assert "DONNÉES ET SYNTHÈSE DE POSTE" in page and "MAIN COURANTE" in page
    assert "Feuille de présence des intervenants" in page
    assert "Retour à la manifestation à 8h25" in page
    assert "→ Gestes effectués : Désinfection + pansement + dae" in page
    assert "Représentant légal (Mère) : Marie DUPOND" in page
    assert "91-ALB-2154" in page and "<svg" in page

    # Impression confirmee : purge programmee a J+30
    rep = c.post(f"/admin/mc/{poste_id}/imprimee", data={"_csrf": csrf}, headers={"Origin": ORIGINE}, base_url=b)
    assert rep.status_code == 302
    # Sans jeton CSRF : refuse
    assert c.post(f"/admin/mc/{poste_id}/imprimee", data={}, headers={"Origin": ORIGINE}, base_url=b).status_code == 403

    from maincourante.cli import purger
    from maincourante.db import chemin_base, connecter
    assert purger(app, journal=lambda *_: None) == (0, 0)
    db = connecter(chemin_base(app))
    passe = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%dT%H:%M:%SZ")
    db.execute("UPDATE postes SET purge_le = ? WHERE id = ?", (passe, poste_id))
    assert purger(app, journal=lambda *_: None) == (1, 0)
    assert db.execute("SELECT COUNT(*) FROM elements").fetchone()[0] == 0
    assert db.execute("SELECT COUNT(*) FROM historique").fetchone()[0] == 0


def test_poste_vide_purge_apres_24h(app, tel):
    poste_id, _ = tel.creer_poste()
    plein_id, _ = tel.creer_poste(manif_nature="Poste actif")
    tel.identite(plein_id)
    tel.sync(plein_id, [{"action": "creer", "type": "evenement", "id": str(uuid.uuid4()),
                         "champs": {"categorie": "horodatage", "libelle": "Arrivée", "h_debut": "2026-10-23T07:45"}}])
    from maincourante.cli import purger
    from maincourante.db import chemin_base, connecter
    db = connecter(chemin_base(app))
    vieux = (datetime.now(timezone.utc) - timedelta(hours=25)).strftime("%Y-%m-%dT%H:%M:%S")
    db.execute("UPDATE postes SET cree_le = ?", (vieux,))
    assert purger(app, journal=lambda *_: None) == (0, 1)
    assert [r[0] for r in db.execute("SELECT id FROM postes")] == [plein_id]


def test_import_participants(app, tel):
    poste_id, code = tel.creer_poste()
    c = app.test_client()
    csrf = connecter_admin(app, c)
    csv = "dossard;nom;prenom;date de naissance;telephone;code postal;ville;pays\n101;DUPOND;Samuel;12/03/1990;06;91540;Mennecy;\n102;MARTIN;Léa;2010-05-21;;;;Belgique\n"
    rep = c.post(f"/admin/mc/{poste_id}/participants", data={"_csrf": csrf, "fichier": (io.BytesIO(csv.encode("utf-8-sig")), "p.csv")},
                 headers={"Origin": ORIGINE}, content_type="multipart/form-data", base_url="https://exemple.test")
    assert rep.status_code == 302
    liste = tel.get(f"/api/postes/{poste_id}/participants").json
    assert liste[0]["naissance"] == "1990-03-12" and liste[1]["etranger"] is True and liste[1]["pays"] == "Belgique"


def test_api_interne_signee_et_locale(app):
    c = app.test_client()
    corps = json.dumps({"benevoles": [{"id": 1, "nom": "DUPOND", "prenom": "Jacques", "diplome": "PSE2"}],
                        "vehicules": [], "postes": [{"id": 9, "nom": "Course", "date": "2026-10-23",
                                                     "equipe": [{"benevole_id": 1, "role": "chef"}]}]}).encode()
    cle = _cle(app)
    sig = signer_requete_interne(cle, "PUT", "/api/interne/referentiel", corps)
    env = {"REMOTE_ADDR": "127.0.0.1"}
    assert c.put("/api/interne/referentiel", data=corps, content_type="application/json",
                 environ_base=env).status_code == 403
    rep = c.put("/api/interne/referentiel", data=corps, content_type="application/json",
                headers={"X-MC-Signature": sig}, environ_base=env)
    assert rep.status_code == 200 and rep.json["benevoles"] == 1
    # Passee par nginx (X-Forwarded-For) ou depuis l'exterieur : introuvable
    assert c.put("/api/interne/referentiel", data=corps, content_type="application/json",
                 headers={"X-MC-Signature": sig, "X-Forwarded-For": "1.2.3.4"}, environ_base=env).status_code == 404
    # Corps modifie : signature invalide
    assert c.put("/api/interne/referentiel", data=corps + b" ", content_type="application/json",
                 headers={"X-MC-Signature": sig}, environ_base=env).status_code == 403


def test_creation_depuis_poste_ope(app, tel):
    with app.app_context():
        from maincourante import parametres
        from maincourante.db import get_db  # noqa: F401
        parametres.enregistrer_referentiel({
            "benevoles": [{"id": 1, "nom": "DUPOND", "prenom": "Jacques", "diplome": "PSE2", "actif": True}],
            "vehicules": [], "postes": [{"id": 9, "nom": "Course des Ulis", "lieu": "Stade", "date": "2026-10-23",
                                         "equipe": [{"benevole_id": 1, "role": "chef"}]}]})
    poste_id = str(uuid.uuid4())
    rep = tel.post("/api/postes", json={"id": poste_id, "champs": {"date": "2026-10-23"}, "ope_poste_id": 9})
    assert rep.status_code == 201
    assert rep.json["poste"]["donnees"]["manif_nature"] == "Course des Ulis"
    tel.identite(poste_id)
    membres = [e for e in tel.sync(poste_id, []).json["elements"] if e["type"] == "membre"]
    assert membres[0]["donnees"]["fonction"] == "chef"


def test_entetes_de_securite(app):
    rep = app.test_client().get("/")
    assert "script-src 'self'" in rep.headers["Content-Security-Policy"]
    assert rep.headers["X-Frame-Options"] == "DENY"
    assert rep.headers["Referrer-Policy"] == "same-origin"


def test_referentiel_au_format_ope(app, tel):
    """Fonctions OPE (chef de PAPS, conducteur VPSP), numero de poste et
    vehicule repris ; la liste publique ne montre ni vehicule ni chauffeur."""
    with app.app_context():
        from maincourante import parametres
        parametres.enregistrer_referentiel({
            "benevoles": [{"id": 1, "nom": "DUPOND", "prenom": "Jacques", "diplome": "PSE2", "actif": True},
                          {"id": 2, "nom": "DUPOND", "prenom": "Alfred", "diplome": "PSE1", "actif": True}],
            "vehicules": [{"id": 5, "immatriculation": "XX-000-XX", "nom": "VPSP 91-1"}],
            "postes": [{"id": 12, "nom": "Foot", "lieu": "Stade", "numero": "91-ALUPS-2154",
                        "date": "2026-10-23", "h_debut": "8h00", "h_fin": "18:00", "nature_dps": "PAPS",
                        "equipe": [{"benevole_id": 1, "role": "chef_paps"},
                                   {"benevole_id": 2, "role": "conducteur_vpsp"}],
                        "vehicules": [5]}]})
    from maincourante.api import _donnees_depuis_ope, _membres_depuis_ope
    with app.app_context():
        ope = parametres.poste_ope(12)
        d = _donnees_depuis_ope(ope)
        assert d["numero_poste"] == "91-ALUPS-2154" and d["nature"] == "PAPS"
        assert "h_debut" not in d                 # heure mal formee ignoree
        assert d["vehicules"] == [{"immat": "XX-000-XX", "role": "", "chauffeur": "Alfred DUPOND"}]
        assert [m["fonction"] for m in _membres_depuis_ope(ope)] == ["chef", "secouriste"]
        assert "vehicules" not in _donnees_depuis_ope(ope, avec_vehicules=False)


def test_preparation_preremplie_depuis_ope(app):
    with app.app_context():
        from maincourante import parametres
        parametres.enregistrer_referentiel({"benevoles": [], "vehicules": [], "postes": [
            {"id": 12, "nom": "Course des Ulis", "lieu": "Stade", "date": "2026-10-23", "equipe": [], "vehicules": []}]})
    c = app.test_client()
    connecter_admin(app, c)
    page = c.get("/admin/preparer?ope_poste_id=12", base_url="https://exemple.test").data.decode()
    assert 'value="Course des Ulis"' in page and '<option value="12" selected>' in page


def test_dates_affichees_a_l_heure_de_paris():
    from maincourante.impression import date_fr, horodatage_fr
    assert date_fr("2026-10-23T22:39:00.000000Z") == "24/10/2026"   # 0h39 a Paris (UTC+2)
    assert date_fr("2026-12-31T23:30:00Z") == "01/01/2027"          # UTC+1 en hiver
    assert date_fr("2026-10-24") == "24/10/2026"                     # date saisie : inchangee
    assert horodatage_fr("2026-10-23T22:39:00.000000Z") == "24/10/2026 0h39"
    assert date_fr(None) == "" and horodatage_fr("") == ""
