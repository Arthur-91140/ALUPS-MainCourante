# ALUPS-MainCourante

Main courante numérique des dispositifs prévisionnels de secours (DPS) de
l'ALUPS (Fédération des Secouristes Français Croix Blanche, CD 91). Elle
reprend les documents fédéraux A4 : *Données et synthèse de poste*, *Feuille
de présence des intervenants* et *Main courante*.

## Fonctionnement

- **Lien unique** : `https://arthur.pruvost-rivière.fr/ALUPS-MainCourante/`
- **Créer une main courante** sur place ou jusqu'à 2 mois à l'avance (préremplie
  si le poste existe dans ALUPS-OPE) : l'application donne un **code d'accès**
  `XXXX-XXXX` et un QR code.
- **Rejoindre** avec le code (ou en scannant le QR), choisir *Chef de poste* ou
  *Équipier*, puis son nom dans la liste des bénévoles.
- **Interventions** : identité (âge calculé, représentant légal si mineur,
  France/étranger, recherche par dossard), motifs et gestes en boutons rapides,
  fiche bilan (« Voir fiche bilan »), photos (jamais imprimées), départ
  LSP/EVAC/autre. Heures d'arrivée, de départ, mode de départ et détail sont
  exigés ; l'identité incomplète déclenche une alerte sans bloquer.
- **Bilans personnalisés** : le chef compose les formulaires d'intervention de
  ses équipiers avec des blocs (titres de section, listes de boutons à choix
  unique, multiple ou avec quantités, nombres avec unité, textes, oui/non,
  heures), valeurs présélectionnées et champs « à recueillir ». À chaque
  intervention, on choisit un bilan ou l'intervention vierge, et on peut en
  changer. L'identité et la recherche par dossard restent communes. Les valeurs
  sont imprimées sous l'intervention. Une **bibliothèque commune** garde les
  bilans à réutiliser (copie seulement ; les ROOT en retirent).
- **Événements** horodatés en un toucher, maraudes (départ, retour, deux
  secouristes), autres événements libres.
- **Hors ligne** : tout se saisit sans réseau et part dès son retour.
- **Validation** par le chef : vérifications, heures réelles de fin du DPS et
  de retour au local (obligatoires), feuille de présence (si signature sur
  écran), signature du chef, signature de l'organisateur qui ne voit que la
  synthèse. La main courante est alors **verrouillée définitivement** et
  effacée des téléphones.
- **Administration** (ROOT d'ALUPS-OPE uniquement) : liste, consultation,
  préparation d'un poste avec code donné à l'avance, import des participants,
  impression A4, bibliothèque des bilans, paramètres (motifs, gestes,
  événements).
- **Purge** : suppression définitive 30 jours après l'impression ; une main
  courante créée par un chef et restée sans intervention ni événement est
  supprimée 24 h après sa création, une fois la date du poste passée.

## Sécurité

- Accès par poste : code de 8 caractères (≈ 10¹²), 10 essais faux par IP et
  par quart d'heure, disjoncteur global ; 5 créations de poste par IP et par heure.
- Jeton d'appareil aléatoire en cookie `HttpOnly`, `Secure`, `SameSite=Strict`,
  limité au chemin `/ALUPS-MainCourante/`, stocké haché ; jeton CSRF en
  en-tête et contrôle de l'origine sur toute écriture.
- Aucune donnée libre : chaque champ est validé (type, longueur, format) par le
  serveur. Signatures stockées en vecteurs bornés.
- Photos ouvertes et ré-encodées par Pillow (métadonnées GPS supprimées), hors
  de la racine web, droits 600.
- En-têtes : CSP stricte sans script en ligne, `X-Frame-Options: DENY`,
  `Referrer-Policy: same-origin`, HSTS (nginx).
- Historique de toutes les modifications (qui, quand, avant/après).
- Administration : lien à usage unique signé par OPE (HMAC-SHA256, 2 min,
  anti-rejeu), session courte (1 h, 20 min d'inactivité).
- Service systemd dédié (`alups-mc`), système de fichiers en lecture seule,
  mémoire plafonnée.

## Développement

```bash
python3 -m venv venv
./venv/bin/pip install -r requirements.txt pytest
APP_DEBUG=1 MC_DATA_DIR=./data ./venv/bin/python wsgi.py   # http://127.0.0.1:5153/ALUPS-MainCourante/
./venv/bin/python -m pytest
```

Commandes utiles (`APP_DEBUG=1 MC_DATA_DIR=./data ./venv/bin/flask --app wsgi …`) :

| Commande | Rôle |
|----------|------|
| `creer-cle` | crée la clé partagée avec ALUPS-OPE |
| `lien-admin --utilisateur NOM --base URL` | lien de connexion ROOT de secours (2 min) |
| `charger-referentiel fichier.json` | charge bénévoles/véhicules/postes sans OPE |
| `purger` | suppression des données échues (lancée chaque heure en production) |

## Déploiement

```bash
scripts/deployer.sh --installer   # première fois
scripts/deployer.sh               # mises à jour
```

Le code va dans `/opt/alups-maincourante/versions/<date>` (lecture seule,
5 versions gardées, retour arrière automatique si le contrôle de santé
échoue), les données dans `/var/lib/alups-maincourante`, la configuration dans
`/etc/alups-maincourante`. nginx inclut `deploy/nginx-alups-maincourante.conf`
dans le site principal.

## Import des participants (courses)

Fichier CSV UTF-8, séparateur `;` (ou `,`), avec une ligne d'en-tête.
Modèle téléchargeable depuis la fiche d'un poste.

| Colonne | Obligatoire | Format |
|---------|-------------|--------|
| `dossard` | oui | texte (20 caractères) |
| `nom` | oui | |
| `prenom` | | |
| `naissance` | | `JJ/MM/AAAA` ou `AAAA-MM-JJ` |
| `telephone` | | |
| `adresse` | | numéro et rue |
| `code_postal`, `ville` | | si en France |
| `pays` | | si hors de France (vide ou « France » sinon) |

## Liaison avec ALUPS-OPE

MainCourante ne lit jamais la base d'OPE. OPE lui parle sur `127.0.0.1:5053`
(jamais via nginx) avec la clé partagée `/etc/alups-maincourante/cle_ope`.

**Requêtes signées** : en-tête `X-MC-Signature: t=<horodatage>,s=<hex>` où
`s = HMAC-SHA256(clé, "<t>\n<MÉTHODE>\n<chemin>\n<sha256 hex du corps>")`,
valable 60 s.

- `PUT /api/interne/referentiel` — corps JSON :
  `{"benevoles": [{"id", "nom", "prenom", "diplome", "actif"}],
    "vehicules": [{"id", "immatriculation", "nom"}],
    "postes": [{"id", "nom", "lieu", "adresse", "date", "h_debut", "h_fin",
                "h_depart_local", "h_retour_local", "nature_dps",
                "equipe": [{"benevole_id", "role"}], "vehicules": [id]}]}`
- `GET /api/interne/resume?ope_poste_id=N` — mains courantes liées à un poste.

**Connexion des ROOT** : OPE ouvre
`/ALUPS-MainCourante/admin/connexion#jeton=<charge>.<signature>` où `charge`
est le JSON `{"u": utilisateur, "r": true, "c": "/admin/…", "e": expiration,
"n": nonce}` encodé en base64url et `signature = HMAC-SHA256(clé, charge)` en
hexadécimal (voir `securite.fabriquer_jeton_sso`).

## Licence

GNU AGPL v3.
