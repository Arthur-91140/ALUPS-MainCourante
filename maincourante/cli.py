"""Commandes d'exploitation : flask --app wsgi <commande>."""

import json
import os
from datetime import datetime, timedelta, timezone

import click

from .db import chemin_base, connecter
from .modele import aujourdhui_paris


def _iso(delta):
    return (datetime.now(timezone.utc) - delta).strftime("%Y-%m-%dT%H:%M:%S")


def purger(app, journal=print):
    """Suppression definitive :
    - mains courantes imprimees depuis 30 jours ;
    - postes crees par un chef restes vides (ni intervention ni evenement)
      24 h apres leur creation et une fois leur date passee : un chef peut
      preparer sa main courante a l'avance ;
    - acces, sessions et traces techniques perimes."""
    conf = app.config
    db = connecter(chemin_base(app))
    from .admin import effacer_poste
    try:
        maintenant_iso = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        a_purger = [r[0] for r in db.execute(
            "SELECT id FROM postes WHERE statut = 'validee' AND imprime_le IS NOT NULL AND purge_le <= ?",
            (maintenant_iso,))]
        aujourdhui = aujourdhui_paris().isoformat()
        vides = [r[0] for r in db.execute(
            "SELECT id, donnees FROM postes p WHERE origine = 'terrain' AND statut != 'validee' AND cree_le < ? "
            "AND NOT EXISTS (SELECT 1 FROM elements e WHERE e.poste_id = p.id "
            "AND e.type IN ('intervention', 'evenement') AND e.supprime = 0)",
            (_iso(timedelta(hours=conf["POSTE_VIDE_HEURES"])),))
            if (json.loads(r[1]).get("date") or "") < aujourdhui]
        for poste_id in a_purger + vides:
            effacer_poste(db, conf["DATA_DIR"], poste_id)
        # Les telephones perdent l'acces aux mains courantes validees
        db.execute("DELETE FROM acces WHERE poste_id IN (SELECT id FROM postes WHERE statut = 'validee' "
                   "AND valide_le < ?)", (_iso(timedelta(hours=24)),))
        db.execute("DELETE FROM appareils WHERE vu_le < ?", (_iso(timedelta(days=conf["APPAREIL_INACTIF_JOURS"])),))
        db.execute("DELETE FROM admins WHERE cree_le < ?", (_iso(timedelta(minutes=conf["ADMIN_SESSION_MIN"])),))
        db.execute("DELETE FROM nonces WHERE expire < strftime('%s', 'now')")
        db.execute("DELETE FROM limites WHERE ts < strftime('%s', 'now') - 86400")
        db.execute("DELETE FROM journal_admin WHERE horodatage < ?", (_iso(timedelta(days=365)),))
        if a_purger or vides:
            db.execute("VACUUM")
        journal(f"Purge : {len(a_purger)} main(s) courante(s) imprimée(s), {len(vides)} poste(s) vide(s).")
    finally:
        db.close()
    return len(a_purger), len(vides)


def enregistrer(app):
    @app.cli.command("purger")
    def purger_cmd():
        """Supprime les donnees arrivees a echeance."""
        purger(app)

    @app.cli.command("creer-cle")
    def creer_cle_cmd():
        """Cree la cle partagee avec ALUPS-OPE."""
        from .securite import creer_cle_ope
        chemin = app.config["CLE_OPE_FICHIER"]
        if os.path.exists(chemin):
            raise click.ClickException(f"La clé existe déjà : {chemin}")
        creer_cle_ope(chemin)
        click.echo(f"Clé créée : {chemin}")

    @app.cli.command("lien-admin")
    @click.option("--utilisateur", required=True)
    @click.option("--base", default="", help="Adresse publique, ex. https://exemple.fr")
    def lien_admin_cmd(utilisateur, base):
        """Lien de connexion ROOT a usage unique (2 minutes), sans passer par OPE."""
        from .securite import fabriquer_jeton_sso
        with app.app_context():
            from .securite import lire_cle_ope
            cle = lire_cle_ope()
        if not cle:
            raise click.ClickException("Clé absente : lancez d'abord « creer-cle ».")
        jeton = fabriquer_jeton_sso(cle, utilisateur, duree_s=120)
        click.echo(f"{base}{app.config['PREFIX']}/admin/connexion#jeton={jeton}")

    @app.cli.command("charger-referentiel")
    @click.argument("fichier", type=click.File("r", encoding="utf-8"))
    def charger_referentiel_cmd(fichier):
        """Charge un referentiel JSON (tests, ou en attendant la liaison OPE)."""
        from . import parametres
        ref = json.load(fichier)
        with app.app_context():
            parametres.enregistrer_referentiel(ref)
        click.echo(f"{len(ref.get('benevoles', []))} bénévoles, {len(ref.get('postes', []))} postes chargés.")
