"""Mise en forme des trois documents federaux A4 : donnees et synthese du
poste, feuille de presence, main courante. Les photos ne sont jamais
imprimees."""

import json
from datetime import date, datetime

from markupsafe import Markup, escape

from .modele import LIBELLES_FONCTION, PARIS, age, heure_courte, synthese

LIGNES_PAR_PAGE_MC = 44        # lignes de texte d'une page « Main courante »
CARACTERES_PAR_LIGNE = 92      # largeur utile de la colonne Observations
PRESENCE_PAR_PAGE = 10


def _heure_paris(iso):
    """Horodatage UTC '2026-10-23T22:39:00Z' -> datetime a l'heure de Paris."""
    return datetime.fromisoformat(iso).astimezone(PARIS)


def date_fr(iso):
    """Date '2026-10-24' telle quelle, horodatage UTC converti a l'heure de Paris."""
    try:
        if len(iso) > 10 and iso.endswith("Z"):
            return _heure_paris(iso).strftime("%d/%m/%Y")
        return date.fromisoformat(iso[:10]).strftime("%d/%m/%Y")
    except (TypeError, ValueError):
        return ""


def horodatage_fr(iso):
    """Horodatage UTC -> '24/10/2026 0h39' a l'heure de Paris."""
    try:
        t = _heure_paris(iso)
    except (TypeError, ValueError):
        return ""
    return f"{t:%d/%m/%Y} {t.hour}h{t.minute:02d}"


def heure_fr(hhmm):
    if not hhmm:
        return ""
    h, m = hhmm.split(":")
    return f"{int(h)}h{m}"


def signature_svg(sig, classe="sig"):
    """SVG en ligne depuis le trace stocke (entiers valides a l'ecriture)."""
    if not sig:
        return Markup("")
    chemins = []
    for t in sig["t"]:
        pts = [f"{int(t[i])} {int(t[i + 1])}" for i in range(0, len(t), 2)]
        if len(pts) == 1:
            pts.append(pts[0])
        chemins.append("M" + " L".join(pts))
    return Markup(
        f'<svg class="{escape(classe)}" viewBox="0 0 {int(sig["l"])} {int(sig["h"])}" '
        f'preserveAspectRatio="xMidYMid meet" aria-hidden="true"><path d="{" ".join(chemins)}"/></svg>')


def nom_complet(d):
    return " ".join(x for x in (d.get("prenom", ""), (d.get("nom") or "").upper()) if x)


def _texte_depart(d):
    h = heure_courte(d.get("h_depart"))
    a = f" à {h}" if h else ""
    mode = d.get("depart_mode")
    if mode == "LSP":
        return {"retour": "Retour à la manifestation", "propres_moyens": "Départ par ses propres moyens",
                "proche": "Confié(e) à un proche"}.get(d.get("depart_lsp"), "Laissé sur place") + a
    if mode == "EVAC":
        vecteur = d.get("evac_vecteur_autre") if d.get("evac_vecteur") == "Autre" else d.get("evac_vecteur")
        txt = "Évacuation"
        if vecteur:
            txt += f" par {vecteur}"
        if d.get("evac_destination"):
            txt += f" vers {d['evac_destination']}"
        return txt + a
    if mode == "AUTRE":
        return (d.get("depart_autre") or "Départ") + a
    return "Départ non renseigné"


def valeur_affichee(val):
    """Valeur d'un bilan personnalise : '38,4 °C', 'Compresses ×2, Sucre'."""
    v = val.get("v")
    if isinstance(v, list):
        v = ", ".join(e if isinstance(e, str) else (f"{e[0]} ×{e[1]}" if e[1] > 1 else e[0]) for e in v)
    v = (v or "").strip()
    if v and val.get("u"):
        v = f"{v} {val['u']}"
    return v


def texte_valeur(val):
    v = valeur_affichee(val)
    return f"{val.get('l') or 'Valeur'} : {v}" if v else ""


def lignes_intervention(d, jour):
    """Lignes de la colonne Observations : [(gauche, droite, classe)]."""
    lignes = []
    nom = nom_complet(d)
    naissance = ""
    if d.get("naissance"):
        a = age(d["naissance"], jour)
        naissance = f"Né(e) le {date_fr(d['naissance'])}" + (f" ({a} ans)" if a is not None else "")
    lignes.append((nom or "Identité non recueillie", naissance, "ident"))
    lieu = ", ".join(x for x in (
        d.get("adresse", ""),
        d.get("pays", "") if d.get("etranger") else " ".join(x for x in (d.get("cp", ""), (d.get("ville") or "").upper()) if x),
    ) if x)
    tel = f"Tél. {d['telephone']}" if d.get("telephone") else ""
    if lieu or tel:
        lignes.append((lieu, tel, ""))
    if d.get("dossard"):
        lignes.append((f"Dossard {d['dossard']}", "", ""))
    a = age(d.get("naissance"), jour) if d.get("naissance") else None
    if (a is not None and a < 18) or d.get("rl_nom"):
        qualite = d.get("rl_qualite_autre") if d.get("rl_qualite") == "Autre" else d.get("rl_qualite")
        rl = nom_complet({"nom": d.get("rl_nom"), "prenom": d.get("rl_prenom")}) or "non recueilli"
        lignes.append((f"Représentant légal{f' ({qualite})' if qualite else ''} : {rl}",
                       f"Tél. {d['rl_tel']}" if d.get("rl_tel") else "", ""))
    if d.get("remarque"):
        lignes.append((f"Remarque : {d['remarque']}", "", ""))
    if d.get("fiche_bilan"):
        lignes.append(("• Voir fiche bilan", "", "puce"))
    else:
        motifs = ", ".join(d.get("motifs") or [])
        if motifs:
            lignes.append((f"• Motif de prise en charge : {motifs}", "", "puce"))
        if d.get("detail"):
            for i, para in enumerate(d["detail"].split("\n")):
                if para.strip():
                    lignes.append(((("• " if not motifs and i == 0 else "") + para.strip()), "", "puce"))
        for val in d.get("valeurs") or []:
            for i, para in enumerate(texte_valeur(val).split("\n")):
                if para.strip():
                    lignes.append(((("• " if i == 0 else "") + para.strip()), "", "puce"))
        if d.get("gestes"):
            lignes.append(("→ Gestes effectués : " + " + ".join(g.lower() if i else g for i, g in enumerate(d["gestes"])),
                           "", "geste"))
    lignes.append((_texte_depart(d), "", "depart"))
    return lignes


def _entrees(elements, jour):
    """Entrees chronologiques de la main courante."""
    entrees = []
    membres = {}
    for e in elements:
        if e["supprime"]:
            continue
        d = e["donnees"]
        if e["type"] == "intervention":
            entrees.append((d.get("h_arrivee") or "", 1, heure_courte(d.get("h_arrivee")),
                            str(e["numero"] or ""), lignes_intervention(d, jour)))
        elif e["type"] == "evenement":
            cat = d.get("categorie")
            if cat == "maraude":
                equipe = ", ".join(d.get("secouristes") or [])
                suffixe = f" ({equipe})" if equipe else ""
                entrees.append((d.get("h_debut") or "", 0, heure_courte(d.get("h_debut")), "",
                                [(f"Départ en maraude{suffixe}", "", "")]))
                if d.get("h_fin"):
                    entrees.append((d["h_fin"], 0, heure_courte(d["h_fin"]), "",
                                    [(f"Retour de maraude{suffixe}", "", "")]))
            else:
                texte = d.get("libelle") or ""
                if d.get("texte"):
                    texte = f"{texte} : {d['texte']}" if texte else d["texte"]
                if d.get("h_fin"):
                    texte += f" (jusqu'à {heure_courte(d['h_fin'])})"
                lignes = [(para, "", "") for para in texte.split("\n") if para.strip()] or [("", "", "")]
                entrees.append((d.get("h_debut") or "", 0, heure_courte(d.get("h_debut")), "", lignes))
        elif e["type"] == "membre":
            membres[e["id"]] = d
    entrees.sort(key=lambda x: (x[0], x[1]))
    return entrees


def _hauteur(lignes):
    total = 0
    for gauche, droite, _ in lignes:
        n = len(gauche) + (len(droite) + 4 if droite else 0)
        total += max(1, -(-n // CARACTERES_PAR_LIGNE))
    return total + 1  # interligne entre deux entrees


def paginer_main_courante(entrees):
    pages, page, utilise = [], [], 0
    for heure, numero, lignes in ((h, n, l) for _, _, h, n, l in entrees):
        h = _hauteur(lignes)
        if page and utilise + h > LIGNES_PAR_PAGE_MC:
            pages.append(page)
            page, utilise = [], 0
        page.append({"heure": heure, "numero": numero, "lignes": lignes})
        utilise += h
    if page or not pages:
        pages.append(page)
    return pages


def grille_equipes(membres):
    """Cases du tableau Equipe 1 + Binome 1 / Equipe 2 + Binome 2."""
    places = {"chef": 1, "equipier": 5, "secouriste": 2, "stagiaire": 1, "lat": 1, "medecin": 1}
    grille = {f: {"1": [], "2": []} for f in places}
    for m in membres:
        f = m.get("fonction")
        if f in grille:
            grille[f][m.get("equipe") or "1"].append(nom_complet(m))
    lignes = []
    for f, n in places.items():
        # Au-dela des cases prevues, les noms se partagent la derniere case
        for i in range(n):
            cellules = []
            for eq in ("1", "2"):
                noms = grille[f][eq]
                cellules.append(", ".join(noms[i:]) if i == n - 1 else (noms[i] if i < len(noms) else ""))
            lignes.append({"fonction": f, "libelle": LIBELLES_FONCTION[f], "premier": i == 0,
                           "rang": n, "cellules": cellules})
    return lignes


def cases_vides(lignes):
    """Suites de cases vides consecutives de chaque colonne d'equipe, barrees
    d'un trait en travers : [{"colonne", "ligne", "nb"}] en rangs de la grille
    imprimee (colonne 2 ou 3, ligne 2 pour la premiere sous l'en-tete)."""
    suites = []
    for c in (0, 1):
        debut = None
        for i, ligne in enumerate(lignes + [None]):
            vide = ligne is not None and not ligne["cellules"][c]
            if vide and debut is None:
                debut = i
            elif not vide and debut is not None:
                suites.append({"colonne": c + 2, "ligne": debut + 2, "nb": i - debut})
                debut = None
    return suites


def preparer(poste, elements, parametres):
    """Tout ce dont le gabarit d'impression a besoin."""
    p = json.loads(poste["donnees"]) if isinstance(poste["donnees"], str) else poste["donnees"]
    jour = p.get("date") or (poste["cree_le"] or "")[:10]
    membres = [e["donnees"] for e in elements if e["type"] == "membre" and not e["supprime"]]
    equipes = grille_equipes(membres)
    synth, _ = synthese(p, elements)
    adresse = (p.get("adresse") or "").split("\n") + ["", "", ""]
    vehicules = (p.get("vehicules") or []) + [{}, {}]
    presence = [{"nom": nom_complet(m), "signature": m.get("signature")} for m in membres]
    pages_presence = [presence[i:i + PRESENCE_PAR_PAGE] for i in range(0, max(len(presence), 1), PRESENCE_PAR_PAGE)]
    for page in pages_presence:
        page += [{"nom": "", "signature": None}] * (PRESENCE_PAR_PAGE - len(page))
    # Lignes vides finales retirees : le gabarit barre d'un trait celles qui restent
    observations = (p.get("observations") or "").rstrip()
    return {
        "p": p, "cd": parametres["cd"], "association": parametres["association"],
        "date": date_fr(jour), "adresse": adresse[:3],
        "heures": {k: heure_fr(p.get(k)) for k in ("h_debut", "h_fin", "h_depart_local", "h_retour_local")},
        "equipes": equipes, "biffures_equipes": cases_vides(equipes), "vehicules": vehicules[:2],
        "synthese": synth,
        "presence_numerique": p.get("presence") == "numerique", "pages_presence": pages_presence,
        "pages_mc": paginer_main_courante(_entrees(elements, jour)),
        "observations": observations.split("\n") if observations else [],
        "signature_chef": p.get("signature_chef"),
        "signature_organisateur": p.get("signature_organisateur"),
        "organisateur": " ".join(x for x in (p.get("organisateur_prenom", ""),
                                             (p.get("organisateur_nom") or "").upper()) if x),
    }
