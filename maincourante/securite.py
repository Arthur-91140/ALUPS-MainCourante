"""Briques de securite : jetons, codes de poste, limites, en-tetes, HMAC."""

import base64
import hashlib
import hmac
import json
import os
import secrets
import time
from datetime import datetime, timedelta, timezone
from functools import wraps

from flask import abort, current_app, g, jsonify, request

from .db import get_db, maintenant

# Sans 0/O ni 1/I/L : un code se dicte et se recopie sans ambiguite.
ALPHABET_CODE = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

COOKIE_APPAREIL = "mc_appareil"
COOKIE_ADMIN = "mc_admin"


def hacher(jeton):
    return hashlib.sha256(jeton.encode()).hexdigest()


def nouveau_jeton():
    return secrets.token_urlsafe(32)


def generer_code():
    brut = "".join(secrets.choice(ALPHABET_CODE) for _ in range(8))
    return f"{brut[:4]}-{brut[4:]}"


def normaliser_code(saisie):
    s = "".join(c for c in str(saisie or "").upper() if c in ALPHABET_CODE)
    return f"{s[:4]}-{s[4:]}" if len(s) == 8 else None


def ip_client():
    return request.remote_addr or "?"


# ── Limites anti-abus ────────────────────────────────────────────────────

def compte_recent(cle, fenetre_s):
    return get_db().execute(
        "SELECT COUNT(*) FROM limites WHERE cle = ? AND ts > ?",
        (cle, time.time() - fenetre_s)).fetchone()[0]


def noter(cle):
    db = get_db()
    db.execute("INSERT INTO limites (cle, ts) VALUES (?, ?)", (cle, time.time()))
    # Menage opportuniste : la table ne garde que les dernieres 24 h
    if secrets.randbelow(50) == 0:
        db.execute("DELETE FROM limites WHERE ts < ?", (time.time() - 86400,))


# ── En-tetes de reponse ──────────────────────────────────────────────────

CSP = ("default-src 'self'; script-src 'self'; style-src 'self'; "
       "img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; "
       "worker-src 'self'; manifest-src 'self'; object-src 'none'; "
       "base-uri 'none'; form-action 'self'; frame-ancestors 'none'")


def entetes(reponse):
    h = reponse.headers
    h.setdefault("Content-Security-Policy", CSP)
    h["X-Content-Type-Options"] = "nosniff"
    h["X-Frame-Options"] = "DENY"
    # « same-origin » et non « no-referrer » : avec ce dernier, le navigateur
    # envoie « Origin: null » sur les formulaires, qui seraient alors refuses.
    h["Referrer-Policy"] = "same-origin"
    h["Cross-Origin-Opener-Policy"] = "same-origin"
    h["Cross-Origin-Resource-Policy"] = "same-origin"
    h["Permissions-Policy"] = "geolocation=(), microphone=(), camera=(), payment=(), usb=()"
    if not request.path.startswith("/static/") and request.path != "/sw.js":
        h["Cache-Control"] = "no-store"
    return reponse


def origine_valide():
    """Refuse une requete d'ecriture venue d'une autre origine. Les navigateurs
    envoient Origin sur les POST ; son absence (outil en ligne de commande) est
    couverte par les jetons CSRF."""
    origine = request.headers.get("Origin")
    if not origine:
        return True
    attendues = {current_app.config["ORIGINE"]}
    if current_app.config["DEBUG"]:
        attendues.add(request.host_url.rstrip("/"))
    return origine in attendues


# ── Appareils (telephones des equipes) ───────────────────────────────────

def poser_cookie(reponse, nom, valeur, duree_s):
    reponse.set_cookie(
        nom, valeur, max_age=duree_s, path=current_app.config["PREFIX"] + "/",
        secure=not current_app.config["DEBUG"], httponly=True, samesite="Strict")


def appareil_courant():
    """Ligne `appareils` du telephone, ou None."""
    if "appareil" in g:
        return g.appareil
    jeton = request.cookies.get(COOKIE_APPAREIL)
    g.appareil = None
    if jeton and len(jeton) < 100:
        db = get_db()
        app_row = db.execute("SELECT * FROM appareils WHERE jeton_hash = ?",
                             (hacher(jeton),)).fetchone()
        limite = (datetime.now(timezone.utc)
                  - timedelta(days=current_app.config["APPAREIL_INACTIF_JOURS"])).strftime("%Y-%m-%dT%H:%M:%S")
        if app_row and app_row["vu_le"] >= limite:
            g.appareil = app_row
    return g.appareil


def creer_appareil():
    db = get_db()
    jeton, csrf = nouveau_jeton(), nouveau_jeton()
    t = maintenant()
    cur = db.execute(
        "INSERT INTO appareils (jeton_hash, csrf, cree_le, vu_le) VALUES (?, ?, ?, ?)",
        (hacher(jeton), csrf, t, t))
    g.appareil = db.execute("SELECT * FROM appareils WHERE id = ?", (cur.lastrowid,)).fetchone()
    g.nouveau_jeton_appareil = jeton
    return g.appareil


def api_erreur(message, code=400, **extra):
    corps = {"erreur": message}
    corps.update(extra)
    return jsonify(corps), code


def api_protegee(f):
    """API des equipes : appareil connu + jeton CSRF en en-tete + origine."""
    @wraps(f)
    def decore(*args, **kwargs):
        if request.method != "GET":
            if not origine_valide():
                return api_erreur("Origine refusée.", 403)
        appareil = appareil_courant()
        if not appareil:
            return api_erreur("Accès expiré : saisissez à nouveau le code du poste.", 401,
                              raison="session")
        if request.method != "GET":
            fourni = request.headers.get("X-MC-CSRF", "")
            if not hmac.compare_digest(fourni, appareil["csrf"]):
                return api_erreur("Jeton de sécurité invalide.", 403, raison="csrf")
        return f(*args, **kwargs)
    return decore


def acces_poste(poste_id):
    """Ligne `acces` de l'appareil courant pour ce poste, sinon 404 (on ne
    revele pas l'existence d'un poste auquel on n'a pas acces)."""
    appareil = appareil_courant()
    if not appareil:
        abort(401)
    acces = get_db().execute(
        "SELECT * FROM acces WHERE appareil_id = ? AND poste_id = ?",
        (appareil["id"], poste_id)).fetchone()
    if not acces:
        abort(404)
    return acces


# ── Administration (ROOT d'OPE) ──────────────────────────────────────────

def lire_cle_ope():
    chemin = current_app.config["CLE_OPE_FICHIER"]
    try:
        with open(chemin, "rb") as f:
            cle = f.read().strip()
    except OSError:
        return None
    return cle if len(cle) >= 32 else None


def signer(cle, message):
    return hmac.new(cle, message, hashlib.sha256).hexdigest()


def b64url(donnees):
    return base64.urlsafe_b64encode(donnees).rstrip(b"=").decode()


def b64url_dec(texte):
    texte += "=" * (-len(texte) % 4)
    return base64.urlsafe_b64decode(texte.encode())


def fabriquer_jeton_sso(cle, utilisateur, cible="/admin/", duree_s=60):
    """Ce que fait OPE pour ouvrir l'administration (sert aussi aux tests)."""
    charge = b64url(json.dumps({
        "u": utilisateur, "r": True, "c": cible,
        "e": int(time.time()) + duree_s, "n": secrets.token_hex(16),
    }, separators=(",", ":")).encode())
    return f"{charge}.{signer(cle, charge.encode())}"


def verifier_jeton_sso(jeton):
    """Retourne (utilisateur, cible) si le jeton est authentique, frais et
    jamais utilise ; None sinon."""
    cle = lire_cle_ope()
    if not cle or not isinstance(jeton, str) or jeton.count(".") != 1 or len(jeton) > 1000:
        return None
    charge, sig = jeton.split(".")
    if not hmac.compare_digest(sig, signer(cle, charge.encode())):
        return None
    try:
        d = json.loads(b64url_dec(charge))
    except (ValueError, UnicodeDecodeError):
        return None
    maintenant_s = time.time()
    if (not isinstance(d, dict) or d.get("r") is not True
            or not isinstance(d.get("e"), int)
            or not (maintenant_s <= d["e"] <= maintenant_s + current_app.config["JETON_SSO_MAX_S"])):
        return None
    cible = d.get("c") or "/admin/"
    if not isinstance(cible, str) or not cible.startswith("/admin/") or "//" in cible or "\\" in cible:
        cible = "/admin/"
    utilisateur = str(d.get("u") or "")[:60]
    nonce = str(d.get("n") or "")
    if not utilisateur or len(nonce) < 16:
        return None
    db = get_db()
    db.execute("DELETE FROM nonces WHERE expire < ?", (maintenant_s,))
    try:
        db.execute("INSERT INTO nonces (nonce, expire) VALUES (?, ?)", (nonce, d["e"] + 60))
    except Exception:
        return None  # deja utilise
    return utilisateur, cible


def verifier_requete_interne():
    """API interne appelee par OPE : signature HMAC de l'horodatage, de la
    methode, du chemin et du corps. Fenetre de 60 s."""
    cle = lire_cle_ope()
    entete = request.headers.get("X-MC-Signature", "")
    try:
        champs = dict(p.split("=", 1) for p in entete.split(","))
        ts = int(champs["t"])
        sig = champs["s"]
    except (ValueError, KeyError):
        return False
    if not cle or abs(time.time() - ts) > 60:
        return False
    empreinte = hashlib.sha256(request.get_data(cache=True)).hexdigest()
    message = f"{ts}\n{request.method}\n{request.path}\n{empreinte}".encode()
    return hmac.compare_digest(sig, signer(cle, message))


def signer_requete_interne(cle, methode, chemin, corps=b""):
    ts = int(time.time())
    empreinte = hashlib.sha256(corps).hexdigest()
    return f"t={ts},s={signer(cle, f'{ts}\n{methode}\n{chemin}\n{empreinte}'.encode())}"


def creer_cle_ope(chemin):
    """Genere la cle partagee avec OPE (64 caracteres hexadecimaux)."""
    os.makedirs(os.path.dirname(chemin), exist_ok=True)
    fd = os.open(chemin, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o640)
    with os.fdopen(fd, "w") as f:
        f.write(secrets.token_hex(32) + "\n")
