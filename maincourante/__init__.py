"""ALUPS-MainCourante : main courante numerique des DPS."""

import hashlib
import os

from flask import Flask, g, jsonify, make_response, render_template, request, send_from_directory
from werkzeug.exceptions import HTTPException
from werkzeug.middleware.proxy_fix import ProxyFix

from . import db as base
from .config import Config
from .securite import COOKIE_APPAREIL, appareil_courant, entetes, poser_cookie


class PrefixMiddleware:
    """nginx retire /ALUPS-MainCourante : on le remet dans SCRIPT_NAME pour
    que url_for produise les bonnes adresses."""

    def __init__(self, wsgi_app, prefix):
        self.app = wsgi_app
        self.prefix = prefix

    def __call__(self, environ, start_response):
        environ["SCRIPT_NAME"] = self.prefix
        chemin = environ.get("PATH_INFO", "")
        if chemin.startswith(self.prefix + "/") or chemin == self.prefix:
            environ["PATH_INFO"] = chemin[len(self.prefix):] or "/"
        return self.app(environ, start_response)


def _empreintes_statiques(dossier):
    """Empreinte courte de chaque fichier statique : sert de version dans les
    URL (cache navigateur d'un an) et au service worker."""
    empreintes = {}
    for racine, _, fichiers in os.walk(dossier):
        for nom in fichiers:
            chemin = os.path.join(racine, nom)
            rel = os.path.relpath(chemin, dossier).replace(os.sep, "/")
            with open(chemin, "rb") as f:
                empreintes[rel] = hashlib.sha256(f.read()).hexdigest()[:10]
    return empreintes


def _cle_locale(chemin):
    try:
        with open(chemin, "rb") as f:
            return f.read()
    except FileNotFoundError:
        cle = os.urandom(32)
        fd = os.open(chemin, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(cle)
        return cle


def create_app(**surcharges):
    app = Flask(__name__)
    app.config.update(Config.depuis_env(**surcharges))
    app.config["SEND_FILE_MAX_AGE_DEFAULT"] = 365 * 86400
    base.initialiser(app)
    # La session Flask ne sert qu'aux messages de l'administration ; elle est
    # cloisonnee sous /ALUPS-MainCourante/ pour ne pas croiser OPE.
    app.secret_key = _cle_locale(os.path.join(app.config["DATA_DIR"], "cle_session"))
    app.config.update(
        SESSION_COOKIE_NAME="mc_messages", SESSION_COOKIE_PATH=app.config["PREFIX"] + "/",
        SESSION_COOKIE_SECURE=not app.config["DEBUG"], SESSION_COOKIE_HTTPONLY=True,
        SESSION_COOKIE_SAMESITE="Strict")

    empreintes = _empreintes_statiques(app.static_folder)
    version = hashlib.sha256("".join(sorted(f"{k}{v}" for k, v in empreintes.items())).encode()).hexdigest()[:12]
    app.config["VERSION_STATIQUE"] = version

    # Cache d'un an pour les URL versionnees (?v=), revalidation sinon (les
    # modules JS s'importent entre eux sans version).
    app.get_send_file_max_age = lambda _nom: (365 * 86400 if request.args.get("v") and not app.config["DEBUG"] else 0)

    @app.template_global()
    def statique(fichier):
        return f"{request.script_root}/static/{fichier}?v={empreintes.get(fichier, version)}"

    from .api import bp as api_bp
    from .admin import bp as admin_bp
    from .interne import bp as interne_bp
    app.register_blueprint(api_bp)
    app.register_blueprint(admin_bp)
    app.register_blueprint(interne_bp)

    from .cli import enregistrer as enregistrer_cli
    enregistrer_cli(app)

    # Fichiers de l'application mis en cache par le service worker
    COQUILLE = ["css/style.css", "js/app.js", "js/idb.js", "js/sync.js", "js/ui.js",
                "js/signature.js", "js/vues.js", "js/intervention.js", "js/validation.js", "js/bilans.js",
                "fonts/inter.css", "fonts/inter-latin.woff2", "fonts/inter-latin-ext.woff2",
                "fonts/bootstrap-icons.min.css", "fonts/bootstrap-icons.woff2",
                "img/banniere.webp", "icons/icon-192.png", "icons/favicon-32.png",
                "data/communes.json"]

    @app.get("/")
    def accueil():
        return render_template("app.html")

    @app.get("/sw.js")
    def service_worker():
        fichiers = [f"{request.script_root}/static/{f}?v={empreintes[f]}" for f in COQUILLE if f in empreintes]
        rep = make_response(render_template("sw.js", version=version, fichiers=fichiers,
                                            racine=request.script_root))
        rep.headers["Content-Type"] = "text/javascript; charset=utf-8"
        rep.headers["Cache-Control"] = "no-cache"
        rep.headers["Service-Worker-Allowed"] = request.script_root + "/"
        return rep

    @app.get("/manifest.webmanifest")
    def manifest():
        r = request.script_root
        rep = jsonify({
            "name": "ALUPS Main courante", "short_name": "Main courante",
            "start_url": f"{r}/", "scope": f"{r}/", "display": "standalone",
            "background_color": "#eef1f5", "theme_color": "#1B3A6B", "lang": "fr",
            "icons": [
                {"src": f"{r}/static/icons/icon-192.png", "sizes": "192x192", "type": "image/png"},
                {"src": f"{r}/static/icons/icon-512.png", "sizes": "512x512", "type": "image/png"},
                {"src": f"{r}/static/icons/icon-maskable-512.png", "sizes": "512x512",
                 "type": "image/png", "purpose": "maskable"},
            ],
        })
        rep.headers["Content-Type"] = "application/manifest+json"
        return rep

    @app.get("/favicon.ico")
    def favicon():
        return send_from_directory(os.path.join(app.static_folder, "icons"), "favicon-32.png")

    @app.after_request
    def _apres(reponse):
        jeton = g.pop("nouveau_jeton_appareil", None)
        if jeton:
            poser_cookie(reponse, COOKIE_APPAREIL, jeton, app.config["APPAREIL_INACTIF_JOURS"] * 86400)
        elif g.pop("rafraichir_cookie", False) and appareil_courant():
            jeton = request.cookies.get(COOKIE_APPAREIL)
            poser_cookie(reponse, COOKIE_APPAREIL, jeton, app.config["APPAREIL_INACTIF_JOURS"] * 86400)
        return entetes(reponse)

    @app.errorhandler(HTTPException)
    def _erreur_http(e):
        if request.path.startswith("/api/"):
            messages = {401: "Accès expiré : saisissez à nouveau le code du poste.",
                        404: "Introuvable.", 413: "Fichier trop lourd.", 405: "Méthode refusée."}
            return jsonify({"erreur": messages.get(e.code, e.description)}), e.code
        # Les descriptions par defaut de Werkzeug sont en anglais
        pages = {400: "La demande est invalide.", 401: "Accès expiré.", 403: "Accès refusé.",
                 404: "Cette page n'existe pas.", 405: "Méthode refusée.",
                 409: "Action impossible dans l'état actuel de la main courante.", 413: "Fichier trop lourd.",
                 429: "Trop de demandes : patientez quelques minutes.", 500: "Erreur du serveur."}
        return render_template("erreur.html", code=e.code, message=pages.get(e.code, e.description)), e.code

    app.wsgi_app = ProxyFix(app.wsgi_app, x_for=1, x_proto=1)
    if app.config["PREFIX"]:
        app.wsgi_app = PrefixMiddleware(app.wsgi_app, app.config["PREFIX"])
    return app
