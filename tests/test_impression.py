"""Impression : mentions barrees, champs vides et grandes zones vides barrees."""

import uuid

from test_admin import connecter_admin

from maincourante.impression import preparer

VIDE = '<span class="vide">Ø</span>'


def _apercu(app, tel, **champs):
    poste_id, _ = tel.creer_poste(**champs)
    tel.identite(poste_id)
    rep = tel.sync(poste_id, [
        {"action": "creer", "type": "membre", "id": str(uuid.uuid4()),
         "champs": {"nom": "DUPOND", "prenom": "Jacques", "fonction": "chef"}},
        {"action": "creer", "type": "intervention", "id": str(uuid.uuid4()), "champs": {
            "statut": "terminee", "h_arrivee": "2026-10-23T08:15", "h_depart": "2026-10-23T08:25",
            "nom": "Dupond", "prenom": "Samuel", "motifs": ["Malaise"], "gestes": ["DAE"],
            "depart_mode": "LSP", "depart_lsp": "retour"}},
        {"action": "creer", "type": "evenement", "id": str(uuid.uuid4()), "champs": {
            "categorie": "horodatage", "libelle": "Ouverture du poste", "h_debut": "2026-10-23T08:00"}},
    ])
    assert rep.status_code == 200, rep.json
    c = app.test_client()
    connecter_admin(app, c)
    rep = c.get(f"/admin/mc/{poste_id}/impression", base_url="https://exemple.test")
    assert rep.status_code == 200
    return rep.data.decode()


def test_mention_utile_entouree_et_inutile_barree(app, tel):
    page = _apercu(app, tel, nature="DPS")
    assert '<span class="barre">PAPS</span>' in page and '<span class="entoure">DPS</span>' in page
    # DAE utilise lors de l'intervention
    assert '<span class="entoure">Oui</span>' in page and '<span class="barre">Non</span>' in page


def test_champs_vides_marques_d_un_o_barre(app, tel):
    page = _apercu(app, tel)
    assert f'immatriculation 1 :</span><span class="val pointille">{VIDE}</span>' in page
    assert f'Numéro de poste :</span><span class="val pointille">{VIDE}</span>' in page
    assert f'A <span class="val pointille">{VIDE}</span>' in page
    assert f"<td>Jacques DUPOND</td><td>{VIDE}</td>" in page
    # Evenement sans numero d'intervention
    assert f'<span class="mc-num">{VIDE}</span>' in page
    # Un champ rempli ne recoit pas de Ø
    assert '<span class="val pointille">Finale coupe' in page


def test_grandes_zones_vides_barrees_d_un_trait(app, tel):
    page = _apercu(app, tel)
    # Observations vides, lignes vides de la feuille de presence, bas de la main courante
    assert page.count('class="biffure"') == 3
    assert page.count('<div class="ligne-obs"></div>') == 3
    observees = _apercu(app, tel, observations="RAS\nposte calme")
    assert observees.count('<div class="ligne-obs"></div>') == 1


def test_observations_sans_lignes_vides_finales():
    parametres = {"cd": "91", "association": "ALUPS"}
    poste = {"donnees": {"observations": "RAS\n\nCalme\n\n  \n"}, "cree_le": "2026-10-23T08:00:00Z"}
    assert preparer(poste, [], parametres)["observations"] == ["RAS", "", "Calme"]
    poste["donnees"]["observations"] = " \n"
    assert preparer(poste, [], parametres)["observations"] == []
