"""Parametres reglables par les ROOT et referentiel recu d'ALUPS-OPE."""

import json
from datetime import date, timedelta

from .db import get_db, maintenant
from .modele import PARAMETRES_DEFAUT


def lire(cle):
    ligne = get_db().execute("SELECT valeur FROM parametres WHERE cle = ?", (cle,)).fetchone()
    if ligne:
        return json.loads(ligne[0])
    return PARAMETRES_DEFAUT.get(cle)


def ecrire(cle, valeur):
    get_db().execute(
        "INSERT INTO parametres (cle, valeur) VALUES (?, ?) "
        "ON CONFLICT(cle) DO UPDATE SET valeur = excluded.valeur",
        (cle, json.dumps(valeur, ensure_ascii=False)))


def tous():
    return {cle: lire(cle) for cle in PARAMETRES_DEFAUT}


# ── Referentiel OPE ──────────────────────────────────────────────────────
# Pousse par OPE (benevoles, vehicules, postes a venir). MainCourante ne lit
# jamais la base d'OPE directement.

def referentiel():
    return lire("referentiel") or {"benevoles": [], "vehicules": [], "postes": [], "maj_le": None}


def enregistrer_referentiel(ref):
    ref = dict(ref)
    ref["maj_le"] = maintenant()
    ecrire("referentiel", ref)


def benevoles():
    """Noms proposes au choix « Qui êtes-vous ? » : benevoles actifs d'OPE."""
    return sorted(
        ({"id": b["id"], "nom": b["nom"], "prenom": b.get("prenom", ""),
          "qualification": b.get("diplome", "")}
         for b in referentiel()["benevoles"] if b.get("actif", True)),
        key=lambda b: (b["nom"].upper(), b["prenom"].upper()))


def vehicules():
    return referentiel()["vehicules"]


def postes_proches(jour=None):
    """Postes OPE de la veille au lendemain, pour preremplir une creation."""
    jour = jour or date.today()
    bornes = {(jour + timedelta(days=d)).isoformat() for d in (-1, 0, 1)}
    return [p for p in referentiel()["postes"] if p.get("date") in bornes]


def poste_ope(ope_id):
    for p in referentiel()["postes"]:
        if p.get("id") == ope_id:
            return p
    return None
