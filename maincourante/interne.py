"""API interne appelee par ALUPS-OPE sur 127.0.0.1 (jamais exposee par
nginx), authentifiee par signature HMAC avec la cle partagee."""

import json

from flask import Blueprint, abort, jsonify, request

from . import parametres
from .db import get_db
from .securite import verifier_requete_interne

bp = Blueprint("interne", __name__, url_prefix="/api/interne")


@bp.before_request
def _controle():
    # Appel direct en local uniquement : une requete passee par nginx porte
    # un X-Forwarded-For.
    if request.headers.get("X-Forwarded-For") or request.remote_addr not in ("127.0.0.1", "::1"):
        abort(404)
    if not verifier_requete_interne():
        abort(403)


def _ints(liste):
    return [x for x in liste if isinstance(x, int) and not isinstance(x, bool)]


@bp.put("/referentiel")
def referentiel():
    """Benevoles, vehicules et postes a venir, envoyes par OPE."""
    corps = request.get_json(silent=True)
    if not isinstance(corps, dict):
        abort(400)

    def txt(x, n):
        return str(x or "")[:n]

    ref = {
        "benevoles": [{
            "id": b["id"], "nom": txt(b.get("nom"), 60), "prenom": txt(b.get("prenom"), 60),
            "diplome": txt(b.get("diplome"), 20), "actif": bool(b.get("actif", True)),
        } for b in corps.get("benevoles", []) if isinstance(b, dict) and isinstance(b.get("id"), int)],
        "vehicules": [{
            "id": v["id"], "immatriculation": txt(v.get("immatriculation"), 20), "nom": txt(v.get("nom"), 60),
        } for v in corps.get("vehicules", []) if isinstance(v, dict) and isinstance(v.get("id"), int)],
        "postes": [{
            "id": p["id"], "nom": txt(p.get("nom"), 200), "lieu": txt(p.get("lieu"), 200),
            "adresse": txt(p.get("adresse"), 300), "numero": txt(p.get("numero"), 40),
            "date": txt(p.get("date"), 10),
            "h_debut": txt(p.get("h_debut"), 5), "h_fin": txt(p.get("h_fin"), 5),
            "h_depart_local": txt(p.get("h_depart_local"), 5), "h_retour_local": txt(p.get("h_retour_local"), 5),
            "nature_dps": p.get("nature_dps") if p.get("nature_dps") in ("PAPS", "DPS") else "",
            "equipe": [{"benevole_id": a["benevole_id"], "role": txt(a.get("role"), 20)}
                       for a in p.get("equipe", []) if isinstance(a, dict) and isinstance(a.get("benevole_id"), int)],
            "vehicules": _ints(p.get("vehicules", [])),
        } for p in corps.get("postes", []) if isinstance(p, dict) and isinstance(p.get("id"), int)],
    }
    parametres.enregistrer_referentiel(ref)
    return jsonify({"ok": True, "benevoles": len(ref["benevoles"]), "postes": len(ref["postes"])})


@bp.get("/resume")
def resume():
    """Mains courantes rattachees a un poste OPE (section « Main courante »
    de la fiche du poste dans OPE)."""
    try:
        ope_id = int(request.args.get("ope_poste_id", ""))
    except ValueError:
        abort(400)
    lignes = get_db().execute(
        "SELECT p.id, p.code, p.statut, p.donnees, p.valide_le, p.imprime_le, p.purge_le, "
        "(SELECT COUNT(*) FROM elements e WHERE e.poste_id = p.id AND e.type = 'intervention' "
        "AND e.supprime = 0) AS nb_inter FROM postes p WHERE p.ope_poste_id = ? ORDER BY p.cree_le",
        (ope_id,)).fetchall()
    return jsonify([{
        "id": l["id"], "code": l["code"], "statut": l["statut"], "nb_interventions": l["nb_inter"],
        "manif": json.loads(l["donnees"]).get("manif_nature", ""), "valide_le": l["valide_le"],
        "imprime_le": l["imprime_le"], "purge_le": l["purge_le"],
    } for l in lignes])
