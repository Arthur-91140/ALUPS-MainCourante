"""Bilans personnalises, bibliotheque commune et preparation a l'avance."""

import uuid
from datetime import date, datetime, timedelta, timezone

from conftest import ORIGINE
from test_admin import connecter_admin

BLOCS = [
    {"id": "t1", "type": "titre", "libelle": "Constantes"},
    {"id": "temp", "type": "nombre", "libelle": "Température", "unite": "°C", "recueillir": True},
    {"id": "motifs", "type": "choix", "libelle": "Signes", "role": "motifs", "multiple": True,
     "options": ["Sueurs", "Crampes", "Nausées"], "defaut": ["Sueurs"]},
    {"id": "mat", "type": "choix", "libelle": "Matériel utilisé", "multiple": True, "quantites": True,
     "options": ["Compresses", "Sucre", "Eau"]},
    {"id": "hydra", "type": "ouinon", "libelle": "Hydratation", "defaut": "Non"},
    {"id": "obs", "type": "texte", "libelle": "Évolution", "long": True},
    {"id": "h1", "type": "heure", "libelle": "Heure du contrôle"},
]


def _ouvrir(tel, **champs):
    poste_id, code = tel.creer_poste(**champs)
    tel.identite(poste_id)
    return poste_id, code


def _bilan(tel, poste_id, blocs=BLOCS, nom="Malaise chaleur"):
    bilan_id = str(uuid.uuid4())
    rep = tel.sync(poste_id, [{"action": "creer", "type": "bilan", "id": bilan_id,
                               "champs": {"nom": nom, "ordre": 0, "blocs": blocs}}])
    return bilan_id, rep.json["resultats"][0]


def test_seul_le_chef_modifie_les_bilans(tel, autre_tel):
    poste_id, code = _ouvrir(tel)
    bilan_id, res = _bilan(tel, poste_id)
    assert res["ok"], res
    autre_tel.post("/api/rejoindre", json={"code": code})
    autre_tel.identite(poste_id, role="equipier", personne="Albert DUPOND")
    rep = autre_tel.sync(poste_id, [{"action": "maj", "type": "bilan", "id": bilan_id, "champs": {"nom": "Piraté"}}])
    assert rep.json["resultats"][0]["raison"] == "droits"
    # L'equipier recoit quand meme le bilan pour s'en servir
    bilans = [e for e in rep.json["elements"] if e["type"] == "bilan"]
    assert bilans[0]["donnees"]["nom"] == "Malaise chaleur"
    assert bilans[0]["donnees"]["blocs"][2]["defaut"] == ["Sueurs"]


def test_blocs_mal_formes_refuses(tel):
    poste_id, _ = _ouvrir(tel)
    liste = {"id": "l", "type": "choix", "libelle": "Liste", "multiple": True, "options": ["A", "B"]}
    mauvais = [
        [{"id": "x", "type": "script", "libelle": "?"}],                          # type inconnu
        [{"id": "x", "type": "nombre", "libelle": "A"}, {"id": "x", "type": "nombre", "libelle": "B"}],
        [dict(liste, id="a", role="motifs"), dict(liste, id="b", role="motifs")],  # deux blocs de motifs
        [dict(liste, defaut=["C"])],                                                # defaut hors options
        [dict(liste, multiple=False, quantites=True)],                              # quantites en choix unique
        [dict(liste, couleur="rouge")],                                             # cle inconnue
        [{"id": "x", "type": "nombre", "libelle": "", "unite": "°C"}],              # libelle vide
        [{"id": "x", "type": "nombre", "libelle": "T", "defaut": "abc"}],           # defaut non numerique
        [dict(liste, id=f"b{i}") for i in range(41)],                               # trop de blocs
    ]
    for blocs in mauvais:
        _, res = _bilan(tel, poste_id, blocs)
        assert not res["ok"] and res["raison"] == "invalide", blocs


def test_valeurs_du_bilan_dans_l_intervention_et_a_l_impression(tel):
    poste_id, _ = _ouvrir(tel)
    bilan_id, _ = _bilan(tel, poste_id)
    inter_id = str(uuid.uuid4())
    valeurs = [
        {"b": "temp", "l": "Température", "u": "°C", "v": "38,4"},
        {"b": "mat", "l": "Matériel utilisé", "u": "", "v": [["Compresses", 2], ["Sucre", 1]]},
        {"b": "hydra", "l": "Hydratation", "u": "", "v": "Oui"},
        {"b": "obs", "l": "Évolution", "u": "", "v": "Amélioration\nRepart seul"},
    ]
    rep = tel.sync(poste_id, [{"action": "creer", "type": "intervention", "id": inter_id, "champs": {
        "statut": "en_cours", "h_arrivee": "2026-10-23T10:00", "dossard": "128", "nom": "BERNARD",
        "bilan_id": bilan_id, "bilan_nom": "Malaise chaleur", "motifs": ["Sueurs"], "gestes": ["DAE"],
        "valeurs": valeurs}}])
    assert rep.json["resultats"][0]["ok"], rep.json

    from maincourante.impression import lignes_intervention
    d = [e for e in rep.json["elements"] if e["id"] == inter_id][0]["donnees"]
    textes = [l[0] for l in lignes_intervention(d, "2026-10-23")]
    assert "Dossard 128" in textes
    assert "• Motif de prise en charge : Sueurs" in textes
    assert "• Température : 38,4 °C" in textes
    assert "• Matériel utilisé : Compresses ×2, Sucre" in textes
    assert "• Hydratation : Oui" in textes
    assert "• Évolution : Amélioration" in textes and "Repart seul" in textes
    assert textes.index("• Température : 38,4 °C") < textes.index("→ Gestes effectués : DAE")

    # Valeurs mal formees : refusees
    for v in ([["Sucre", 0]], [["Sucre", "2"]], {"a": 1}, [1, 2]):
        rep = tel.sync(poste_id, [{"action": "maj", "type": "intervention", "id": inter_id,
                                   "champs": {"valeurs": [{"b": "mat", "l": "M", "u": "", "v": v}]}}])
        assert not rep.json["resultats"][0]["ok"], v
    rep = tel.sync(poste_id, [{"action": "maj", "type": "intervention", "id": inter_id,
                               "champs": {"valeurs": [{"b": "mat", "l": "M", "v": "x", "html": "<b>"}]}}])
    assert not rep.json["resultats"][0]["ok"]


def test_bibliotheque_commune(app, tel, autre_tel):
    poste_id, code = _ouvrir(tel)
    url = f"/api/postes/{poste_id}/bibliotheque"
    rep = tel.post(url, json={"nom": "Malaise chaleur", "blocs": BLOCS})
    assert rep.status_code == 201, rep.json
    modele_id = rep.json["id"]
    # Un bilan enregistre ne change plus : meme nom refuse (sans tenir compte de la casse)
    rep = tel.post(url, json={"nom": "malaise CHALEUR", "blocs": BLOCS})
    assert rep.status_code == 409 and rep.json["raison"] == "nom"
    assert tel.post(url, json={"nom": "Vide", "blocs": [BLOCS[0]]}).status_code == 400
    assert tel.post(url, json={"nom": "Faux", "blocs": [{"id": "x", "type": "script", "libelle": "?"}]}).status_code == 400

    # Un equipier d'un autre poste lit la bibliotheque mais n'y ecrit pas
    autre_id, _ = autre_tel.creer_poste()
    autre_tel.identite(autre_id, role="equipier", personne="Albert DUPOND")
    autre_url = f"/api/postes/{autre_id}/bibliotheque"
    assert autre_tel.post(autre_url, json={"nom": "Autre", "blocs": BLOCS}).status_code == 403
    liste = autre_tel.get(autre_url).json
    assert [m["nom"] for m in liste] == ["Malaise chaleur"]
    assert liste[0]["auteur"] == "Jacques DUPOND" and "blocs" not in liste[0]
    assert "Température" in liste[0]["champs"] and "Constantes" not in liste[0]["champs"]
    assert autre_tel.get(f"{autre_url}/{modele_id}").json["blocs"][1]["unite"] == "°C"
    # Sans acces au poste : rien
    assert autre_tel.get(url).status_code == 404

    # Les ROOT retirent un bilan
    c = app.test_client()
    csrf = connecter_admin(app, c)
    page = c.get("/admin/bilans", base_url="https://exemple.test").data.decode()
    assert "Malaise chaleur" in page and "Jacques DUPOND" in page
    c.post(f"/admin/bilans/{modele_id}/supprimer", data={"_csrf": csrf}, headers={"Origin": ORIGINE},
           base_url="https://exemple.test")
    assert autre_tel.get(autre_url).json == []


def test_bibliotheque_limitee(app, tel):
    app.config["BIBLIOTHEQUE_AJOUTS_MAX"] = 2
    poste_id, _ = _ouvrir(tel)
    url = f"/api/postes/{poste_id}/bibliotheque"
    for i in range(2):
        assert tel.post(url, json={"nom": f"Bilan {i}", "blocs": BLOCS}).status_code == 201
    assert tel.post(url, json={"nom": "Bilan 3", "blocs": BLOCS}).status_code == 429


def test_preparation_a_l_avance(app, tel):
    dans = lambda jours: (date.today() + timedelta(days=jours)).isoformat()  # noqa: E731
    rep = tel.post("/api/postes", json={"id": str(uuid.uuid4()), "champs": {
        "manif_nature": "Trop tôt", "manif_lieu": "Stade", "date": dans(75), "nature": "DPS", "presence": "papier"}})
    assert rep.status_code == 400
    futur_id, _ = _ouvrir(tel, date=dans(20))
    rep = tel.sync(futur_id, [{"action": "maj", "type": "poste", "id": futur_id, "champs": {"date": dans(90)}}])
    assert rep.json["resultats"][0]["raison"] == "invalide"
    _bilan(tel, futur_id)                    # preparee : un bilan mais aucune intervention
    passe_id, _ = _ouvrir(tel, date=dans(-2))

    from maincourante.cli import purger
    from maincourante.db import chemin_base, connecter
    db = connecter(chemin_base(app))
    vieux = (datetime.now(timezone.utc) - timedelta(days=3)).strftime("%Y-%m-%dT%H:%M:%S")
    db.execute("UPDATE postes SET cree_le = ?", (vieux,))
    assert purger(app, journal=lambda *_: None) == (0, 1)
    assert [r[0] for r in db.execute("SELECT id FROM postes")] == [futur_id]
