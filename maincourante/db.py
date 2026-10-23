"""Base SQLite : connexion par requete et schema."""

import os
import sqlite3
from datetime import datetime, timezone

from flask import current_app, g

SCHEMA = """
CREATE TABLE IF NOT EXISTS postes (
    id            TEXT PRIMARY KEY,
    code          TEXT NOT NULL UNIQUE,
    statut        TEXT NOT NULL DEFAULT 'en_cours',   -- en_cours | validee
    origine       TEXT NOT NULL DEFAULT 'terrain',    -- terrain | admin
    ope_poste_id  INTEGER,
    donnees       TEXT NOT NULL DEFAULT '{}',
    rev           INTEGER NOT NULL DEFAULT 0,         -- compteur de modifications du poste
    rev_donnees   INTEGER NOT NULL DEFAULT 0,
    cree_le       TEXT NOT NULL,
    cree_par      TEXT NOT NULL DEFAULT '',
    modifie_le    TEXT NOT NULL,
    valide_le     TEXT,
    imprime_le    TEXT,
    purge_le      TEXT
);

-- Interventions, evenements (maraudes, horodatages) et membres de l'equipe
CREATE TABLE IF NOT EXISTS elements (
    id           TEXT PRIMARY KEY,
    poste_id     TEXT NOT NULL REFERENCES postes(id) ON DELETE CASCADE,
    type         TEXT NOT NULL,
    numero       INTEGER,
    donnees      TEXT NOT NULL DEFAULT '{}',
    supprime     INTEGER NOT NULL DEFAULT 0,
    rev          INTEGER NOT NULL,
    cree_le      TEXT NOT NULL,
    cree_par     TEXT NOT NULL,
    modifie_le   TEXT NOT NULL,
    modifie_par  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_elements_poste_rev ON elements(poste_id, rev);

CREATE TABLE IF NOT EXISTS photos (
    id          TEXT PRIMARY KEY,
    poste_id    TEXT NOT NULL REFERENCES postes(id) ON DELETE CASCADE,
    element_id  TEXT NOT NULL,
    largeur     INTEGER NOT NULL,
    hauteur     INTEGER NOT NULL,
    taille      INTEGER NOT NULL,
    supprime    INTEGER NOT NULL DEFAULT 0,
    rev         INTEGER NOT NULL,
    cree_le     TEXT NOT NULL,
    cree_par    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_photos_poste_rev ON photos(poste_id, rev);

CREATE TABLE IF NOT EXISTS participants (
    poste_id   TEXT NOT NULL REFERENCES postes(id) ON DELETE CASCADE,
    dossard    TEXT NOT NULL,
    donnees    TEXT NOT NULL,
    PRIMARY KEY (poste_id, dossard)
);

CREATE TABLE IF NOT EXISTS historique (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    poste_id    TEXT NOT NULL REFERENCES postes(id) ON DELETE CASCADE,
    element_id  TEXT,
    type        TEXT NOT NULL,
    action      TEXT NOT NULL,
    auteur      TEXT NOT NULL,
    horodatage  TEXT NOT NULL,
    champs      TEXT NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS ix_historique_poste ON historique(poste_id, id);

-- Operations deja appliquees (rejeu idempotent apres une coupure reseau)
CREATE TABLE IF NOT EXISTS operations (
    op_id     TEXT PRIMARY KEY,
    poste_id  TEXT NOT NULL REFERENCES postes(id) ON DELETE CASCADE,
    resultat  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS appareils (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    jeton_hash  TEXT NOT NULL UNIQUE,
    csrf        TEXT NOT NULL,
    cree_le     TEXT NOT NULL,
    vu_le       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS acces (
    appareil_id  INTEGER NOT NULL REFERENCES appareils(id) ON DELETE CASCADE,
    poste_id     TEXT NOT NULL REFERENCES postes(id) ON DELETE CASCADE,
    personne     TEXT NOT NULL DEFAULT '',
    role         TEXT NOT NULL DEFAULT '',
    rejoint_le   TEXT NOT NULL,
    vu_le        TEXT NOT NULL,
    PRIMARY KEY (appareil_id, poste_id)
);

CREATE TABLE IF NOT EXISTS admins (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    jeton_hash  TEXT NOT NULL UNIQUE,
    csrf        TEXT NOT NULL,
    utilisateur TEXT NOT NULL,
    cree_le     TEXT NOT NULL,
    vu_le       TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS nonces (
    nonce     TEXT PRIMARY KEY,
    expire    REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS limites (
    cle  TEXT NOT NULL,
    ts   REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_limites ON limites(cle, ts);

CREATE TABLE IF NOT EXISTS parametres (
    cle     TEXT PRIMARY KEY,
    valeur  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS journal_admin (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    horodatage  TEXT NOT NULL,
    utilisateur TEXT NOT NULL,
    action      TEXT NOT NULL,
    cible       TEXT NOT NULL DEFAULT ''
);

-- Bibliotheque commune des bilans personnalises : definitions seulement,
-- aucune donnee de victime. Un bilan enregistre ne change plus (on en fait
-- une copie) ; seuls les ROOT en suppriment.
CREATE TABLE IF NOT EXISTS bilans_modeles (
    id       TEXT PRIMARY KEY,
    nom      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    blocs    TEXT NOT NULL,
    auteur   TEXT NOT NULL DEFAULT '',
    cree_le  TEXT NOT NULL
);
"""


def maintenant():
    """Horodatage UTC ISO, triable."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def connecter(chemin):
    db = sqlite3.connect(chemin, timeout=10, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON")
    db.execute("PRAGMA busy_timeout = 10000")
    db.execute("PRAGMA synchronous = NORMAL")
    return db


def chemin_base(app=None):
    app = app or current_app
    return os.path.join(app.config["DATA_DIR"], "maincourante.db")


def get_db():
    if "db" not in g:
        g.db = connecter(chemin_base())
    return g.db


def fermer_db(_exc=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def initialiser(app):
    os.makedirs(app.config["DATA_DIR"], mode=0o700, exist_ok=True)
    os.makedirs(os.path.join(app.config["DATA_DIR"], "photos"), mode=0o700, exist_ok=True)
    db = connecter(chemin_base(app))
    try:
        db.execute("PRAGMA journal_mode = WAL")
        db.executescript(SCHEMA)
    finally:
        db.close()
    try:
        os.chmod(chemin_base(app), 0o600)
    except OSError:
        pass
    app.teardown_appcontext(fermer_db)


class transaction:
    """BEGIN IMMEDIATE ... COMMIT : une seule ecriture a la fois, sans
    risque de lecture perimee entre le calcul d'un numero et son insertion."""

    def __init__(self, db):
        self.db = db

    def __enter__(self):
        self.db.execute("BEGIN IMMEDIATE")
        return self.db

    def __exit__(self, exc_type, exc, tb):
        self.db.execute("ROLLBACK" if exc_type else "COMMIT")
        return False
