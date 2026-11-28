"""Creation, acces par code, synchronisation, verrouillage."""

import io
import json
import uuid

from conftest import ORIGINE, image_jpeg


def inter(champs=None, action="creer", id_=None):
    return {"action": action, "type": "intervention", "id": id_ or str(uuid.uuid4()), "champs": champs or {}}


def test_creation_et_code(tel):
    poste_id, code = tel.creer_poste()
    assert len(code) == 9 and code[4] == "-"
    assert not set(code.replace("-", "")) & set("01OIL")
    rep = tel.get(f"/api/postes/{poste_id}/contexte")
    assert rep.status_code == 200


def test_cookie_appareil_securise(tel):
    tel.creer_poste()
    cookie = tel.c.get_cookie("mc_appareil", domain="exemple.test")
    assert cookie is not None and cookie.http_only and cookie.secure and cookie.same_site == "Strict"


def test_rejoindre_avec_code(tel, autre_tel):
    poste_id, code = tel.creer_poste()
    assert autre_tel.post("/api/rejoindre", json={"code": "ZZZZ-ZZZZ"}).status_code == 404
    rep = autre_tel.post("/api/rejoindre", json={"code": code.lower().replace("-", " ")})
    assert rep.status_code == 200 and rep.json["poste"]["id"] == poste_id


def test_poste_inaccessible_sans_code(tel, autre_tel):
    poste_id, _ = tel.creer_poste()
    autre_tel.creer_poste(manif_nature="Autre poste")
    assert autre_tel.get(f"/api/postes/{poste_id}/contexte").status_code == 404
    assert autre_tel.sync(poste_id, []).status_code == 404


def test_force_brute_du_code_bloquee(app, autre_tel):
    for _ in range(app.config["CODE_ESSAIS_MAX"]):
        assert autre_tel.post("/api/rejoindre", json={"code": "AAAA-AAAA"}).status_code == 404
    assert autre_tel.post("/api/rejoindre", json={"code": "AAAA-AAAA"}).status_code == 429


def test_creations_limitees(app, tel):
    for _ in range(app.config["CREATIONS_MAX"]):
        tel.creer_poste()
    rep = tel.post("/api/postes", json={"id": str(uuid.uuid4()), "champs": {}})
    assert rep.status_code == 429


def test_csrf_et_origine_exiges(tel):
    poste_id, _ = tel.creer_poste()
    tel.identite(poste_id)
    sans_csrf = tel.c.post(f"/api/postes/{poste_id}/sync", json={"depuis": 0, "ops": []},
                           headers={"Origin": ORIGINE}, base_url="https://exemple.test")
    assert sans_csrf.status_code == 403
    mauvaise_origine = tel.c.post(f"/api/postes/{poste_id}/sync", json={"depuis": 0, "ops": []},
                                  headers={"Origin": "https://pirate.test", "X-MC-CSRF": tel.csrf},
                                  base_url="https://exemple.test")
    assert mauvaise_origine.status_code == 403


def test_identite_obligatoire_avant_saisie(tel):
    poste_id, _ = tel.creer_poste()
    rep = tel.sync(poste_id, [inter({"statut": "en_cours"})])
    assert rep.status_code == 409 and rep.json["raison"] == "identite"


def test_numerotation_fusion_et_idempotence(tel, autre_tel):
    poste_id, code = tel.creer_poste()
    tel.identite(poste_id)
    autre_tel.post("/api/rejoindre", json={"code": code})
    autre_tel.identite(poste_id, "equipier", "Anaïs DUPOND")

    a, b = str(uuid.uuid4()), str(uuid.uuid4())
    op_a = inter({"statut": "en_cours", "h_arrivee": "2026-10-23T08:15", "nom": "DUPOND"}, id_=a)
    rep = tel.sync(poste_id, [op_a])
    assert rep.json["resultats"][0] == {"ok": True, "numero": 1, "op_id": op_a["op_id"]}
    # Rejeu du meme lot apres une coupure : pas de doublon
    rep = tel.post(f"/api/postes/{poste_id}/sync", json={"depuis": 0, "ops": [op_a]})
    assert rep.json["resultats"][0]["numero"] == 1
    autre_tel.sync(poste_id, [inter({"statut": "en_cours"}, id_=b)])

    # Deux telephones modifient des champs differents : rien n'est ecrase
    tel.sync(poste_id, [{"action": "maj", "type": "intervention", "id": a, "champs": {"prenom": "Samuel"}}])
    autre_tel.sync(poste_id, [{"action": "maj", "type": "intervention", "id": a, "champs": {"motifs": ["Plaie"]}}])
    rep = tel.sync(poste_id, [])
    elements = {e["id"]: e for e in rep.json["elements"]}
    assert elements[a]["donnees"]["prenom"] == "Samuel"
    assert elements[a]["donnees"]["motifs"] == ["Plaie"]
    assert elements[a]["donnees"]["nom"] == "DUPOND"
    assert elements[b]["numero"] == 2

    # Ne recupere que ce qui a change
    rev = rep.json["rev"]
    assert tel.sync(poste_id, [], depuis=rev).json["elements"] == []


def test_champs_refuses(tel):
    poste_id, _ = tel.creer_poste()
    tel.identite(poste_id)
    for champs in ({"inconnu": 1}, {"h_arrivee": "25:00"}, {"naissance": "1990-02-30"},
                   {"depart_mode": "TELEPORTATION"}, {"nom": "x" * 61}, {"motifs": "Plaie"}):
        rep = tel.sync(poste_id, [inter(champs)])
        assert rep.json["resultats"][0]["ok"] is False, champs


def test_signature_validee(tel):
    poste_id, _ = tel.creer_poste()
    tel.identite(poste_id)
    m = str(uuid.uuid4())
    ok = tel.sync(poste_id, [{"action": "creer", "type": "membre", "id": m,
                              "champs": {"nom": "DUPOND", "signature": {"l": 300, "h": 200, "t": [[1, 2, 30, 40]]}}}])
    assert ok.json["resultats"][0]["ok"]
    ko = tel.sync(poste_id, [{"action": "maj", "type": "membre", "id": m,
                              "champs": {"signature": {"l": 300, "h": 200, "t": [[1, 2, 3000, 40]]}}}])
    assert ko.json["resultats"][0]["ok"] is False


def _valider(tel, poste_id, heures=None):
    """Validation telle que l'envoie l'application : heures de fin demandees au chef."""
    sig = {"l": 300, "h": 150, "t": [[10, 10, 50, 60, 90, 20]]}
    heures = {"h_fin": "18:30", "h_retour_local": "19:15"} if heures is None else heures
    return tel.sync(poste_id, [{"action": "valider", "type": "poste", "id": poste_id, "champs": {
        "signature_chef": sig, "signature_organisateur": sig,
        "organisateur_nom": "MARTIN", "organisateur_prenom": "Paul", **heures}}])


def test_validation_exige_fin_du_dps_et_retour_au_local(tel):
    poste_id, _ = tel.creer_poste(h_fin="")  # ni fin ni retour connus
    tel.identite(poste_id)
    for heures in ({}, {"h_fin": "18:40"}, {"h_retour_local": "19:25"}, {"h_fin": "", "h_retour_local": ""}):
        rep = _valider(tel, poste_id, heures)
        assert rep.json["resultats"][0]["raison"] == "invalide", heures
        assert rep.json["statut"] != "validee"
    assert _valider(tel, poste_id, {"h_fin": "25:00", "h_retour_local": "19:25"}).json["resultats"][0]["ok"] is False
    # Heures deja saisies sur la fiche du poste : elles suffisent
    tel.sync(poste_id, [{"action": "maj", "type": "poste", "id": poste_id,
                         "champs": {"h_fin": "18:40", "h_retour_local": "19:25"}}])
    rep = _valider(tel, poste_id, {})
    assert rep.json["resultats"][0]["ok"] and rep.json["statut"] == "validee"


def test_validation_enregistre_les_heures_et_les_trace(app, tel):
    poste_id, _ = tel.creer_poste()  # fin prevue a 18h00, retour inconnu
    tel.identite(poste_id)
    rep = _valider(tel, poste_id, {"h_fin": "18:40", "h_retour_local": "19:25"})
    assert rep.json["statut"] == "validee"
    from maincourante.db import chemin_base, connecter
    db = connecter(chemin_base(app))
    donnees = json.loads(db.execute("SELECT donnees FROM postes WHERE id = ?", (poste_id,)).fetchone()[0])
    assert (donnees["h_fin"], donnees["h_retour_local"]) == ("18:40", "19:25")
    trace = json.loads(db.execute("SELECT champs FROM historique WHERE poste_id = ? AND action = 'validation'",
                                  (poste_id,)).fetchone()[0])
    assert trace["h_fin"] == ["18:00", "18:40"] and trace["h_retour_local"] == ["", "19:25"]


def test_validation_reservee_au_chef_puis_verrou(tel, autre_tel):
    poste_id, code = tel.creer_poste()
    tel.identite(poste_id)
    autre_tel.post("/api/rejoindre", json={"code": code})
    autre_tel.identite(poste_id, "equipier", "Anaïs DUPOND")
    assert _valider(autre_tel, poste_id).json["resultats"][0]["raison"] == "droits"

    i = str(uuid.uuid4())
    tel.sync(poste_id, [inter({"statut": "en_cours"}, id_=i)])
    rep = _valider(tel, poste_id)
    assert rep.json["resultats"][0]["ok"] and rep.json["statut"] == "validee"

    # Plus rien ne passe, pour personne
    rep = autre_tel.sync(poste_id, [{"action": "maj", "type": "intervention", "id": i, "champs": {"nom": "X"}}])
    assert rep.json["resultats"][0]["raison"] == "verrouillee"
    rep = autre_tel.post(f"/api/postes/{poste_id}/photos", data={
        "id": str(uuid.uuid4()), "element_id": i, "fichier": (io.BytesIO(image_jpeg()), "p.jpg")})
    assert rep.status_code == 409
    assert autre_tel.post("/api/rejoindre", json={"code": code}).status_code == 410


def test_photo_reencodee_sans_metadonnees(app, tel):
    poste_id, _ = tel.creer_poste()
    tel.identite(poste_id)
    i = str(uuid.uuid4())
    tel.sync(poste_id, [inter({"statut": "en_cours"}, id_=i)])
    ph = str(uuid.uuid4())
    contenu = image_jpeg()
    assert b"Fabricant secret" in contenu
    rep = tel.post(f"/api/postes/{poste_id}/photos", data={
        "id": ph, "element_id": i, "fichier": (io.BytesIO(contenu), "p.jpg")}, content_type="multipart/form-data")
    assert rep.status_code == 201, rep.json
    stockee = tel.get(f"/api/postes/{poste_id}/photos/{ph}").data
    assert stockee[:2] == b"\xff\xd8" and b"Fabricant secret" not in stockee

    # Un faux fichier image est refuse
    rep = tel.post(f"/api/postes/{poste_id}/photos", data={
        "id": str(uuid.uuid4()), "element_id": i,
        "fichier": (io.BytesIO(b"<?php system($_GET[1]); ?>"), "p.jpg")}, content_type="multipart/form-data")
    assert rep.status_code == 415

    # Photo visible dans la synchro de l'autre telephone, pas a l'impression
    assert tel.sync(poste_id, []).json["photos"][0]["id"] == ph


def test_historique_trace_tout(app, tel):
    poste_id, _ = tel.creer_poste()
    tel.identite(poste_id)
    i = str(uuid.uuid4())
    tel.sync(poste_id, [inter({"statut": "en_cours", "nom": "A"}, id_=i)])
    tel.sync(poste_id, [{"action": "maj", "type": "intervention", "id": i, "champs": {"nom": "B"}}])
    tel.sync(poste_id, [{"action": "supprimer", "type": "intervention", "id": i}])
    from maincourante.db import chemin_base, connecter
    db = connecter(chemin_base(app))
    actions = [(r["action"], r["auteur"]) for r in db.execute(
        "SELECT action, auteur FROM historique WHERE element_id = ? ORDER BY id", (i,))]
    assert actions == [("creation", "Jacques DUPOND (chef de poste)"), ("modification", "Jacques DUPOND (chef de poste)"),
                       ("suppression", "Jacques DUPOND (chef de poste)")]
    assert '"B"' in db.execute("SELECT champs FROM historique WHERE action = 'modification'").fetchone()[0]
