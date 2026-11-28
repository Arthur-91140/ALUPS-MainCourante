"""Champs autorises pour chaque type de donnee, validation et synthese.

Tout ce qui arrive des telephones passe par `valider_champs` : un champ
inconnu, trop long ou mal forme est refuse, on ne stocke jamais de JSON libre.
"""

import re
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

PARIS = ZoneInfo("Europe/Paris")  # les horodatages sont stockes en UTC


class ChampInvalide(ValueError):
    pass


# ── Validateurs ──────────────────────────────────────────────────────────

def texte(maxi, lignes=None):
    def v(x):
        if x is None:
            return ""
        if not isinstance(x, str):
            raise ChampInvalide("texte attendu")
        x = x.replace("\r\n", "\n").replace("\r", "\n")
        x = "".join(c for c in x if c == "\n" or c == "\t" or ord(c) >= 32)
        if lignes is None:
            x = x.replace("\n", " ")
        elif x.count("\n") >= lignes:
            x = "\n".join(x.split("\n")[:lignes])
        x = x.strip()
        if len(x) > maxi:
            raise ChampInvalide(f"{maxi} caractères maximum")
        return x
    return v


def choix(*valeurs, vide=True):
    def v(x):
        if x in (None, "") and vide:
            return ""
        if x not in valeurs:
            raise ChampInvalide("valeur non autorisée")
        return x
    return v


def booleen(x):
    if not isinstance(x, bool):
        raise ChampInvalide("vrai/faux attendu")
    return x


def entier(mini, maxi):
    def v(x):
        if x in (None, ""):
            return None
        if isinstance(x, bool) or not isinstance(x, int) or not mini <= x <= maxi:
            raise ChampInvalide(f"nombre entre {mini} et {maxi} attendu")
        return x
    return v


RE_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
RE_HEURE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
RE_DATE_HEURE = re.compile(r"^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$")


def date_iso(x):
    if x in (None, ""):
        return ""
    if not isinstance(x, str) or not RE_DATE.match(x):
        raise ChampInvalide("date AAAA-MM-JJ attendue")
    try:
        d = date.fromisoformat(x)
    except ValueError:
        raise ChampInvalide("date impossible")
    if not 1900 <= d.year <= 2100:
        raise ChampInvalide("date hors limites")
    return x


def heure(x):
    if x in (None, ""):
        return ""
    if not isinstance(x, str) or not RE_HEURE.match(x):
        raise ChampInvalide("heure HH:MM attendue")
    return x


def date_heure(x):
    if x in (None, ""):
        return ""
    if not isinstance(x, str) or not RE_DATE_HEURE.match(x):
        raise ChampInvalide("date et heure attendues")
    date_iso(x[:10])
    return x


def liste(validateur, maxi):
    def v(x):
        if x in (None, ""):
            return []
        if not isinstance(x, list) or len(x) > maxi:
            raise ChampInvalide(f"liste de {maxi} éléments maximum")
        return [validateur(e) for e in x]
    return v


def objet(**champs):
    def v(x):
        if not isinstance(x, dict) or set(x) - set(champs):
            raise ChampInvalide("objet invalide")
        return {k: f(x.get(k)) for k, f in champs.items()}
    return v


def signature(x):
    """Trace au doigt : {"l": largeur, "h": hauteur, "t": [[x, y, x, y, ...], ...]}
    en coordonnees entieres. Bornee pour rester legere."""
    if x in (None, ""):
        return None
    if not isinstance(x, dict) or set(x) != {"l", "h", "t"}:
        raise ChampInvalide("signature invalide")
    l, h, traits = x["l"], x["h"], x["t"]
    if not all(isinstance(n, int) and 50 <= n <= 4000 for n in (l, h)):
        raise ChampInvalide("signature invalide")
    if not isinstance(traits, list) or not 1 <= len(traits) <= 300:
        raise ChampInvalide("signature vide ou trop complexe")
    total = 0
    for t in traits:
        if not isinstance(t, list) or len(t) % 2 or not 2 <= len(t) <= 4000:
            raise ChampInvalide("signature invalide")
        for i, n in enumerate(t):
            if isinstance(n, bool) or not isinstance(n, int) or not 0 <= n <= (l if i % 2 == 0 else h):
                raise ChampInvalide("signature invalide")
        total += len(t)
    if total > 12000:
        raise ChampInvalide("signature trop complexe")
    return {"l": l, "h": h, "t": traits}


RE_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


def identifiant(x):
    if x in (None, ""):
        return ""
    if not isinstance(x, str) or not RE_UUID.match(x):
        raise ChampInvalide("identifiant invalide")
    return x


# ── Bilans personnalises ─────────────────────────────────────────────────
# Le chef de poste compose ses bilans avec des blocs. Leur definition est
# bornee comme le reste : types connus, tailles maximales, cles imposees.

TYPES_BLOCS = ("titre", "choix", "nombre", "texte", "ouinon", "heure")
ROLES_BLOCS = ("", "motifs", "gestes")    # listes reprises dans les champs standard
RE_ID_BLOC = re.compile(r"^[a-z0-9]{1,16}$")
RE_NOMBRE = re.compile(r"^-?\d{1,6}([.,]\d{1,3})?$")
BLOCS_MAX = 40
OPTIONS_MAX = 40
OPTIONS_TOTAL_MAX = 300
option = texte(60)


def id_bloc(x):
    if not isinstance(x, str) or not RE_ID_BLOC.match(x):
        raise ChampInvalide("identifiant de bloc invalide")
    return x


def nombre(x):
    if x in (None, ""):
        return ""
    if not isinstance(x, str) or not RE_NOMBRE.match(x.strip()):
        raise ChampInvalide("nombre attendu")
    return x.strip()


def _options(x):
    opts = [o for o in liste(option, OPTIONS_MAX)(x) if o]
    if not opts:
        raise ChampInvalide("au moins une option")
    if len(set(opts)) != len(opts):
        raise ChampInvalide("option en double")
    return opts


# Cles autorisees en plus de id, type et libelle
CLES_BLOCS = {
    "titre": set(),
    "choix": {"aide", "recueillir", "role", "multiple", "quantites", "options", "defaut"},
    "nombre": {"aide", "recueillir", "unite", "defaut"},
    "texte": {"aide", "recueillir", "long", "defaut"},
    "ouinon": {"aide", "recueillir", "defaut"},
    "heure": {"aide", "recueillir"},
}


def bloc(x):
    if not isinstance(x, dict) or x.get("type") not in TYPES_BLOCS:
        raise ChampInvalide("type de bloc inconnu")
    t = x["type"]
    if set(x) - {"id", "type", "libelle"} - CLES_BLOCS[t]:
        raise ChampInvalide("bloc invalide")
    b = {"id": id_bloc(x.get("id")), "type": t, "libelle": texte(80)(x.get("libelle"))}
    if not b["libelle"]:
        raise ChampInvalide("libellé de bloc obligatoire")
    if t == "titre":
        return b
    b["aide"] = texte(200)(x.get("aide"))
    b["recueillir"] = booleen(x.get("recueillir", False))
    if t == "choix":
        b["role"] = choix(*ROLES_BLOCS)(x.get("role", ""))
        b["multiple"] = booleen(x.get("multiple", False))
        b["quantites"] = booleen(x.get("quantites", False))
        b["options"] = _options(x.get("options"))
        if b["role"] and (not b["multiple"] or b["quantites"]):
            raise ChampInvalide("les motifs et les gestes sont des listes à choix multiple, sans quantités")
        if b["quantites"] and not b["multiple"]:
            raise ChampInvalide("quantités possibles seulement en choix multiple")
        defaut = x.get("defaut")
        if b["multiple"]:
            defaut = liste(option, OPTIONS_MAX)(defaut)
            if set(defaut) - set(b["options"]):
                raise ChampInvalide("valeur par défaut hors des options")
        else:
            defaut = option(defaut)
            if defaut and defaut not in b["options"]:
                raise ChampInvalide("valeur par défaut hors des options")
        b["defaut"] = defaut
    elif t == "nombre":
        b["unite"] = texte(15)(x.get("unite"))
        b["defaut"] = nombre(x.get("defaut"))
    elif t == "texte":
        b["long"] = booleen(x.get("long", False))
        b["defaut"] = texte(500, lignes=10 if b["long"] else None)(x.get("defaut"))
    elif t == "ouinon":
        b["defaut"] = choix("Oui", "Non")(x.get("defaut"))
    return b


def blocs_bilan(x):
    blocs = liste(bloc, BLOCS_MAX)(x)
    ids = [b["id"] for b in blocs]
    if len(set(ids)) != len(ids):
        raise ChampInvalide("identifiant de bloc en double")
    for role in ("motifs", "gestes"):
        if sum(1 for b in blocs if b.get("role") == role) > 1:
            raise ChampInvalide(f"un seul bloc de {role} par bilan")
    if sum(len(b.get("options", [])) for b in blocs) > OPTIONS_TOTAL_MAX:
        raise ChampInvalide(f"{OPTIONS_TOTAL_MAX} options au total maximum")
    return blocs


def valeur_bloc(x):
    """Texte (nombre, heure, oui/non compris), liste d'options, ou liste de
    paires [option, quantite]."""
    if isinstance(x, str):
        return texte(1000, lignes=20)(x)
    if not isinstance(x, list) or len(x) > OPTIONS_MAX:
        raise ChampInvalide("valeur invalide")
    if all(isinstance(e, str) for e in x):
        return [option(e) for e in x]
    paires = []
    for e in x:
        if not (isinstance(e, list) and len(e) == 2 and isinstance(e[0], str)):
            raise ChampInvalide("valeur invalide")
        q = entier(1, 999)(e[1])
        if q is None:
            raise ChampInvalide("quantité invalide")
        paires.append([option(e[0]), q])
    return paires


# Valeur saisie dans une intervention : le libelle et l'unite sont copies au
# moment de la saisie, l'impression ne depend donc plus du bilan.
VALEUR = objet(b=id_bloc, l=texte(80), u=texte(15), v=valeur_bloc)


# ── Champs par type ──────────────────────────────────────────────────────

VEHICULE = objet(immat=texte(20), role=texte(40), chauffeur=texte(120))

CHAMPS = {
    "poste": {
        "manif_nature": texte(200),
        "manif_lieu": texte(200),
        "adresse": texte(300, lignes=3),
        "numero_poste": texte(40),
        "date": date_iso,
        "h_debut": heure,
        "h_fin": heure,
        "h_depart_local": heure,
        "h_retour_local": heure,
        "nature": choix("PAPS", "DPS"),
        "chef_poste": texte(120),
        "presence": choix("papier", "numerique"),
        "vehicules": liste(VEHICULE, 2),
        "lots_a": entier(0, 99),
        "lots_b": entier(0, 99),
        "lots_c": entier(0, 99),
        "materiel_autres": texte(300),
        "synth_soins": entier(0, 9999),
        "synth_evac": entier(0, 9999),
        "synth_personnes": entier(0, 999),
        "synth_dae": choix("oui", "non"),
        "synth_duree": texte(20),
        "synth_cumul": texte(20),
        "observations": texte(4000, lignes=60),
    },
    "membre": {
        "nom": texte(60),
        "prenom": texte(60),
        "qualification": texte(30),
        "fonction": choix("chef", "equipier", "secouriste", "stagiaire", "lat", "medecin"),
        "equipe": choix("1", "2"),
        "benevole_id": entier(1, 10**9),
        "signature": signature,
    },
    "intervention": {
        "statut": choix("en_cours", "terminee", vide=False),
        "h_arrivee": date_heure,
        "h_depart": date_heure,
        "dossard": texte(20),
        "nom": texte(60),
        "prenom": texte(60),
        "naissance": date_iso,
        "adresse": texte(200),
        "etranger": booleen,
        "cp": texte(10),
        "ville": texte(80),
        "pays": texte(60),
        "telephone": texte(30),
        "remarque": texte(500, lignes=10),
        "rl_nom": texte(60),
        "rl_prenom": texte(60),
        "rl_tel": texte(30),
        "rl_qualite": choix("Père", "Mère", "Tuteur légal", "Autre"),
        "rl_qualite_autre": texte(40),
        "fiche_bilan": booleen,
        "motifs": liste(texte(80), 20),
        "gestes": liste(texte(80), 20),
        "detail": texte(2000, lignes=40),
        "depart_mode": choix("LSP", "EVAC", "AUTRE"),
        "depart_lsp": choix("retour", "propres_moyens", "proche"),
        "evac_vecteur": choix("VPSP Croix Blanche", "VSAV", "Ambulance privée", "SMUR", "Autre"),
        "evac_vecteur_autre": texte(60),
        "evac_destination": texte(120),
        "depart_autre": texte(200),
        "bilan_id": identifiant,
        "bilan_nom": texte(60),
        "valeurs": liste(VALEUR, BLOCS_MAX),
    },
    "bilan": {
        "nom": texte(60),
        "ordre": entier(0, 999),
        "blocs": blocs_bilan,
    },
    "evenement": {
        "categorie": choix("horodatage", "maraude", "autre", vide=False),
        "libelle": texte(200),
        "h_debut": date_heure,
        "h_fin": date_heure,
        "secouristes": liste(texte(120), 2),
        "texte": texte(2000, lignes=40),
    },
}

# Champs que seul le flux de validation peut ecrire
CHAMPS_VALIDATION = {
    "signature_chef": signature,
    "organisateur_nom": texte(60),
    "organisateur_prenom": texte(60),
    "signature_organisateur": signature,
}

# Heures demandees au chef a la validation (fin reelle du DPS, retour au
# local) ; la fiche du poste peut aussi les remplir avant
HEURES_VALIDATION = {
    "h_fin": heure,
    "h_retour_local": heure,
}

TYPES_ELEMENTS = ("intervention", "evenement", "membre", "bilan")
CHAMPS_SIGNATURE = {"signature", "signature_chef", "signature_organisateur"}


def valider_champs(type_, champs, table=None):
    table = table or CHAMPS.get(type_)
    if table is None or not isinstance(champs, dict):
        raise ChampInvalide("type inconnu")
    propres = {}
    for cle, valeur in champs.items():
        if cle not in table:
            raise ChampInvalide(f"champ inconnu : {cle}")
        try:
            propres[cle] = table[cle](valeur)
        except ChampInvalide as e:
            raise ChampInvalide(f"{cle} : {e}")
    return propres


# ── Listes modifiables par les ROOT (valeurs par defaut) ─────────────────

MOTIFS_DEFAUT = [
    "Plaie", "Dermabrasion", "Brûlure", "Ampoule", "Entorse", "Douleur articulaire",
    "Chute de sa hauteur", "Contusion", "Crampe", "Malaise", "Céphalée",
    "Douleur abdominale", "Douleur thoracique", "Hypoglycémie", "Crise d'asthme",
    "Piqûre / morsure", "Saignement de nez", "Corps étranger dans l'œil",
    "Coup de chaleur", "Hypothermie", "Alcoolisation", "Détresse psychologique",
    "Perte de connaissance", "Arrêt cardiaque", "Demande de matériel",
]

GESTES_DEFAUT = [
    "Désinfection", "Pansement", "Pansement compressif", "Application de froid",
    "Strapping", "Immobilisation", "Écharpe", "Mise au repos", "Resucrage",
    "Lavage oculaire", "Couverture de survie", "Position latérale de sécurité",
    "Oxygène", "Compression manuelle", "Garrot", "RCP", "DAE", "Surveillance",
    "Prise de constantes", "Conseils",
]

EVENEMENTS_DEFAUT = [
    "Arrivée sur poste",
    "Prise de contact avec l'organisateur et reconnaissance du site",
    "Installation du poste de secours",
    "Ouverture du poste au SAMU",
    "Briefing de l'équipe",
    "Débriefing de l'équipe",
    "Fermeture du poste au SAMU",
    "Départ du poste",
]

PARAMETRES_DEFAUT = {
    "cd": "91",
    "association": "ALUPS",
    "motifs": MOTIFS_DEFAUT,
    "gestes": GESTES_DEFAUT,
    "evenements": EVENEMENTS_DEFAUT,
}

LIBELLES_FONCTION = {
    "chef": "Chef", "equipier": "Équipier secouriste", "secouriste": "Secouriste",
    "stagiaire": "Stagiaire", "lat": "L.A.T.", "medecin": "Médecin",
}


# ── Calculs ──────────────────────────────────────────────────────────────

def minutes(hhmm):
    if not hhmm or not RE_HEURE.match(hhmm):
        return None
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def format_duree(total_min):
    if total_min is None:
        return ""
    h, m = divmod(total_min, 60)
    return f"{h}h{m:02d}" if m else f"{h}h"


def duree_poste_min(poste):
    debut, fin = minutes(poste.get("h_debut")), minutes(poste.get("h_fin"))
    if debut is None or fin is None:
        return None
    return (fin - debut) % (24 * 60) or 24 * 60


def synthese(poste, elements):
    """Synthese calculee ; les valeurs saisies par le chef l'emportent."""
    inters = [e for e in elements if e["type"] == "intervention" and not e["supprime"]]
    membres = [e for e in elements if e["type"] == "membre" and not e["supprime"]]
    duree = duree_poste_min(poste)
    personnes = len(membres)
    auto = {
        "soins": len(inters),
        "evac": sum(1 for e in inters if e["donnees"].get("depart_mode") == "EVAC"),
        "dae": "oui" if any(
            any("DAE" in g.upper() for g in e["donnees"].get("gestes", [])) for e in inters
        ) else "non",
        "duree": format_duree(duree),
        "personnes": personnes,
        "cumul": format_duree(duree * personnes) if duree is not None and personnes else "",
    }
    finale = {}
    for cle, valeur in auto.items():
        saisie = poste.get(f"synth_{cle}")
        finale[cle] = valeur if saisie in (None, "") else saisie
    return finale, auto


def age(naissance, le_jour):
    """Age revolu a une date (chaines ISO)."""
    try:
        n = date.fromisoformat(naissance)
        j = date.fromisoformat(le_jour[:10]) if le_jour else date.today()
    except (TypeError, ValueError):
        return None
    a = j.year - n.year - ((j.month, j.day) < (n.month, n.day))
    return a if 0 <= a < 130 else None


def heure_courte(dh):
    """'2026-10-23T08:05' -> '8h05'"""
    if not dh:
        return ""
    try:
        t = datetime.fromisoformat(dh)
    except ValueError:
        return ""
    return f"{t.hour}h{t.minute:02d}"


def aujourdhui_paris():
    return datetime.now(PARIS).date()


def date_trop_lointaine(iso, jours_max):
    """Une main courante se prepare au plus `jours_max` jours a l'avance."""
    try:
        return date.fromisoformat(iso) > aujourdhui_paris() + timedelta(days=jours_max)
    except (TypeError, ValueError):
        return False
