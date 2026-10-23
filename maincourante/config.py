"""Configuration lue dans l'environnement (rien de secret dans le code)."""

import os

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _env(nom, defaut=""):
    return os.environ.get(nom, defaut).strip()


class Config:
    DEBUG = _env("APP_DEBUG") == "1"
    PREFIX = _env("APP_PREFIX", "/ALUPS-MainCourante").rstrip("/")
    DATA_DIR = _env("MC_DATA_DIR", os.path.join(BASE_DIR, "data"))
    # Origine publique attendue sur les requetes qui modifient des donnees
    # (controle de l'en-tete Origin en plus des jetons CSRF).
    ORIGINE = _env("MC_ORIGINE", "https://arthur.xn--pruvost-rivire-6jb.fr")
    # Cle partagee avec ALUPS-OPE (connexion des ROOT, referentiel).
    CLE_OPE_FICHIER = _env("MC_CLE_OPE_FICHIER", "")

    # Duree de vie des acces
    APPAREIL_INACTIF_JOURS = 4        # un telephone sans activite perd son acces
    ADMIN_SESSION_MIN = 60            # session ROOT, duree absolue
    ADMIN_INACTIF_MIN = 20            # session ROOT, inactivite
    JETON_SSO_MAX_S = 120             # lien de connexion signe par OPE

    # Retention (demandes d'Arthur)
    PURGE_APRES_IMPRESSION_JOURS = 30
    POSTE_VIDE_HEURES = 24            # poste cree sur place reste vide
    PREPARATION_MAX_JOURS = 60        # un chef prepare sa main courante au plus 2 mois avant

    # Limites anti-abus
    CODE_ESSAIS_MAX = 10              # codes faux par IP et par fenetre
    CODE_FENETRE_S = 15 * 60
    CODE_ECHECS_GLOBAL_MAX = 300      # disjoncteur toutes IP confondues / heure
    CREATIONS_MAX = 5                 # postes crees par IP et par heure
    BIBLIOTHEQUE_AJOUTS_MAX = 10      # bilans enregistres par IP et par heure
    BIBLIOTHEQUE_MAX = 300            # bilans dans la bibliotheque commune
    PHOTO_MAX_OCTETS = 15 * 1024 * 1024
    PHOTO_MAX_PIXELS = 40_000_000
    PHOTO_COTE_MAX = 2000
    IMPORT_MAX_OCTETS = 5 * 1024 * 1024
    MAX_CONTENT_LENGTH = 16 * 1024 * 1024

    @classmethod
    def depuis_env(cls, **surcharges):
        conf = {k: getattr(cls, k) for k in dir(cls) if k.isupper()}
        conf.update(surcharges)
        if not conf["CLE_OPE_FICHIER"]:
            conf["CLE_OPE_FICHIER"] = os.path.join(conf["DATA_DIR"], "cle_ope")
        return conf
