"""Synchronisation : application des operations envoyees par les telephones
et calcul de ce qui a change depuis une revision donnee.

Chaque operation modifie quelques champs (fusion champ par champ : deux
personnes qui remplissent des champs differents ne s'ecrasent pas). Chaque
modification incremente la revision du poste et laisse une trace dans
l'historique.
"""

import json
import re

from flask import current_app

from .db import maintenant, transaction
from .modele import (CHAMPS_SIGNATURE, CHAMPS_VALIDATION, HEURES_VALIDATION, TYPES_ELEMENTS,
                     ChampInvalide, date_trop_lointaine, valider_champs)

RE_ID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
OPS_MAX = 200


class Refus(Exception):
    def __init__(self, raison, message):
        super().__init__(message)
        self.raison = raison
        self.message = message


def id_valide(x):
    return isinstance(x, str) and RE_ID.match(x) is not None


def _pour_historique(champs):
    return {k: ("(signature)" if k in CHAMPS_SIGNATURE and v else v) for k, v in champs.items()}


def _diff(avant, apres):
    return {k: [avant.get(k), v] for k, v in apres.items() if avant.get(k) != v}


def _tracer(db, poste_id, element_id, type_, action, auteur, champs):
    db.execute(
        "INSERT INTO historique (poste_id, element_id, type, action, auteur, horodatage, champs) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)",
        (poste_id, element_id, type_, action, auteur, maintenant(),
         json.dumps({k: [_pour_historique({k: a})[k], _pour_historique({k: b})[k]]
                     for k, (a, b) in champs.items()}, ensure_ascii=False)))


def _nouvelle_rev(db, poste_id):
    db.execute("UPDATE postes SET rev = rev + 1, modifie_le = ? WHERE id = ?",
               (maintenant(), poste_id))
    return db.execute("SELECT rev FROM postes WHERE id = ?", (poste_id,)).fetchone()[0]


def appliquer_une(db, poste, acces, op):
    """Applique une operation dans la transaction en cours. Retourne un
    dict de resultat ; leve Refus si elle est rejetee."""
    poste_id = poste["id"]
    auteur = acces_auteur(acces)
    action, type_ = op.get("action"), op.get("type")
    statut = db.execute("SELECT statut FROM postes WHERE id = ?", (poste_id,)).fetchone()[0]
    if statut == "validee":
        raise Refus("verrouillee", "La main courante est validée : plus aucune modification n'est possible.")

    if type_ == "poste":
        if action == "maj":
            champs = valider_champs("poste", op.get("champs"))
            if champs.get("date") and date_trop_lointaine(champs["date"], current_app.config["PREPARATION_MAX_JOURS"]):
                raise Refus("invalide", f"Une main courante se prépare au plus {current_app.config['PREPARATION_MAX_JOURS']} jours à l'avance.")
            avant = json.loads(db.execute("SELECT donnees FROM postes WHERE id = ?",
                                          (poste_id,)).fetchone()[0])
            diff = _diff(avant, champs)
            if not diff:
                return {"ok": True}
            avant.update(champs)
            rev = _nouvelle_rev(db, poste_id)
            db.execute("UPDATE postes SET donnees = ?, rev_donnees = ? WHERE id = ?",
                       (json.dumps(avant, ensure_ascii=False), rev, poste_id))
            _tracer(db, poste_id, None, "poste", "modification", auteur, diff)
            return {"ok": True}
        if action == "valider":
            if acces["role"] != "chef":
                raise Refus("droits", "Seul le chef de poste peut valider la main courante.")
            champs = valider_champs("poste", op.get("champs"), {**CHAMPS_VALIDATION, **HEURES_VALIDATION})
            manquants = [k for k in CHAMPS_VALIDATION if not champs.get(k)]
            if manquants:
                raise Refus("invalide", "Signatures et nom de l'organisateur obligatoires.")
            donnees = json.loads(db.execute("SELECT donnees FROM postes WHERE id = ?",
                                            (poste_id,)).fetchone()[0])
            heures_avant = {k: donnees.get(k) or "" for k in HEURES_VALIDATION}
            donnees.update({k: v for k, v in champs.items() if v})
            if not all(donnees.get(k) for k in HEURES_VALIDATION):
                raise Refus("invalide", "Heure de fin du DPS et heure de retour au local obligatoires.")
            donnees["valide_par"] = auteur
            rev = _nouvelle_rev(db, poste_id)
            t = maintenant()
            db.execute("UPDATE postes SET donnees = ?, rev_donnees = ?, statut = 'validee', "
                       "valide_le = ? WHERE id = ?",
                       (json.dumps(donnees, ensure_ascii=False), rev, t, poste_id))
            trace = {"organisateur": [None, f"{champs['organisateur_prenom']} {champs['organisateur_nom']}"]}
            trace.update({k: [heures_avant[k], donnees[k]] for k in HEURES_VALIDATION if donnees[k] != heures_avant[k]})
            _tracer(db, poste_id, None, "poste", "validation", auteur, trace)
            return {"ok": True}
        raise Refus("invalide", "Opération inconnue.")

    if type_ not in TYPES_ELEMENTS:
        raise Refus("invalide", "Type inconnu.")
    if type_ == "bilan" and acces["role"] != "chef":
        raise Refus("droits", "Seul le chef de poste peut modifier les bilans.")
    element_id = op.get("id")
    if not id_valide(element_id):
        raise Refus("invalide", "Identifiant invalide.")
    ligne = db.execute("SELECT * FROM elements WHERE id = ?", (element_id,)).fetchone()
    if ligne and (ligne["poste_id"] != poste_id or ligne["type"] != type_):
        raise Refus("invalide", "Identifiant déjà utilisé.")

    if action == "creer":
        if ligne:
            return {"ok": True, "numero": ligne["numero"]}
        champs = valider_champs(type_, op.get("champs") or {})
        rev = _nouvelle_rev(db, poste_id)
        numero = None
        if type_ == "intervention":
            numero = db.execute(
                "SELECT COALESCE(MAX(numero), 0) + 1 FROM elements "
                "WHERE poste_id = ? AND type = 'intervention'", (poste_id,)).fetchone()[0]
        if "signature" in champs and champs["signature"]:
            champs["signe_le"] = maintenant()
        t = maintenant()
        db.execute(
            "INSERT INTO elements (id, poste_id, type, numero, donnees, rev, cree_le, cree_par, "
            "modifie_le, modifie_par) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (element_id, poste_id, type_, numero, json.dumps(champs, ensure_ascii=False),
             rev, t, auteur, t, auteur))
        _tracer(db, poste_id, element_id, type_, "creation", auteur,
                {k: [None, v] for k, v in champs.items() if v not in (None, "", [], False)})
        return {"ok": True, "numero": numero}

    if not ligne:
        raise Refus("introuvable", "Élément introuvable.")

    if action == "maj":
        if ligne["supprime"]:
            raise Refus("supprime", "Cet élément a été supprimé.")
        champs = valider_champs(type_, op.get("champs"))
        avant = json.loads(ligne["donnees"])
        diff = _diff(avant, champs)
        if not diff:
            return {"ok": True}
        if "signature" in diff:
            champs["signe_le"] = maintenant() if champs["signature"] else None
        avant.update(champs)
        rev = _nouvelle_rev(db, poste_id)
        db.execute("UPDATE elements SET donnees = ?, rev = ?, modifie_le = ?, modifie_par = ? "
                   "WHERE id = ?",
                   (json.dumps(avant, ensure_ascii=False), rev, maintenant(), auteur, element_id))
        _tracer(db, poste_id, element_id, type_, "modification", auteur, diff)
        return {"ok": True}

    if action == "supprimer":
        if ligne["supprime"]:
            return {"ok": True}
        rev = _nouvelle_rev(db, poste_id)
        db.execute("UPDATE elements SET supprime = 1, rev = ?, modifie_le = ?, modifie_par = ? "
                   "WHERE id = ?", (rev, maintenant(), auteur, element_id))
        db.execute("UPDATE photos SET supprime = 1, rev = ? WHERE element_id = ?", (rev, element_id))
        _tracer(db, poste_id, element_id, type_, "suppression", auteur, {})
        return {"ok": True}

    raise Refus("invalide", "Opération inconnue.")


def acces_auteur(acces):
    role = {"chef": "chef de poste", "equipier": "équipier"}.get(acces["role"], "")
    nom = acces["personne"] or "Inconnu"
    return f"{nom} ({role})" if role else nom


def appliquer(db, poste, acces, ops):
    """Applique un lot d'operations dans l'ordre. Chacune est idempotente
    grace a son op_id : un telephone qui renvoie un lot apres une coupure ne
    cree pas de doublon."""
    if not isinstance(ops, list) or len(ops) > OPS_MAX:
        raise Refus("invalide", "Lot d'opérations invalide.")
    resultats = []
    with transaction(db):
        for op in ops:
            op_id = op.get("op_id") if isinstance(op, dict) else None
            if not id_valide(op_id):
                resultats.append({"op_id": op_id, "ok": False, "raison": "invalide",
                                  "message": "Opération mal formée."})
                continue
            deja = db.execute("SELECT resultat FROM operations WHERE op_id = ?", (op_id,)).fetchone()
            if deja:
                resultats.append(json.loads(deja[0]))
                continue
            db.execute("SAVEPOINT op")
            try:
                res = appliquer_une(db, poste, acces, op)
                res["op_id"] = op_id
                db.execute("RELEASE op")
            except (Refus, ChampInvalide) as e:
                db.execute("ROLLBACK TO op")
                db.execute("RELEASE op")
                raison = e.raison if isinstance(e, Refus) else "invalide"
                message = e.message if isinstance(e, Refus) else str(e)
                res = {"op_id": op_id, "ok": False, "raison": raison, "message": message}
                if raison != "verrouillee":
                    _tracer(db, poste["id"], op.get("id") if isinstance(op.get("id"), str) else None,
                            str(op.get("type"))[:20], "refus", acces_auteur(acces),
                            {"motif": [None, message]})
            db.execute("INSERT INTO operations (op_id, poste_id, resultat) VALUES (?, ?, ?)",
                       (op_id, poste["id"], json.dumps(res, ensure_ascii=False)))
            resultats.append(res)
    return resultats


def element_public(ligne):
    return {
        "id": ligne["id"], "type": ligne["type"], "numero": ligne["numero"],
        "donnees": json.loads(ligne["donnees"]), "supprime": bool(ligne["supprime"]),
        "cree_le": ligne["cree_le"], "cree_par": ligne["cree_par"],
        "modifie_le": ligne["modifie_le"], "modifie_par": ligne["modifie_par"],
    }


def photo_publique(ligne):
    return {
        "id": ligne["id"], "element_id": ligne["element_id"], "largeur": ligne["largeur"],
        "hauteur": ligne["hauteur"], "supprime": bool(ligne["supprime"]),
        "cree_le": ligne["cree_le"], "cree_par": ligne["cree_par"],
    }


def poste_public(ligne, avec_code=True):
    p = {
        "id": ligne["id"], "statut": ligne["statut"], "origine": ligne["origine"],
        "ope_poste_id": ligne["ope_poste_id"],
        "donnees": json.loads(ligne["donnees"]), "cree_le": ligne["cree_le"],
        "valide_le": ligne["valide_le"],
    }
    if avec_code:
        p["code"] = ligne["code"]
    return p


def changements(db, poste_id, depuis):
    poste = db.execute("SELECT * FROM postes WHERE id = ?", (poste_id,)).fetchone()
    resultat = {"rev": poste["rev"], "statut": poste["statut"]}
    if depuis <= 0 or poste["rev_donnees"] > depuis:
        resultat["poste"] = poste_public(poste)
    resultat["elements"] = [element_public(e) for e in db.execute(
        "SELECT * FROM elements WHERE poste_id = ? AND rev > ? ORDER BY rev",
        (poste_id, depuis))]
    resultat["photos"] = [photo_publique(p) for p in db.execute(
        "SELECT * FROM photos WHERE poste_id = ? AND rev > ? ORDER BY rev",
        (poste_id, depuis))]
    return resultat
