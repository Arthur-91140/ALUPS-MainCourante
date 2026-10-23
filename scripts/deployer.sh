#!/bin/bash
# Deploiement d'ALUPS-MainCourante depuis le poste d'Arthur (seule IP
# autorisee en SSH sur le serveur).
#
#   scripts/deployer.sh            mise a jour
#   scripts/deployer.sh --installer premiere installation (utilisateur,
#                                    dossiers, cle, services, nginx)
#
# Etapes : copie du code dans une version datee, dependances si besoin,
# bascule, redemarrage, controle de sante, retour arriere automatique.

set -euo pipefail

HOTE="${HOTE:-serveurIONOS}"
RACINE="/opt/alups-maincourante"
DEPOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(date +%Y%m%d-%H%M%S)"
COMMIT="$(git -C "$DEPOT" rev-parse --short HEAD 2>/dev/null || echo inconnu)"

if [ -n "$(git -C "$DEPOT" status --porcelain 2>/dev/null)" ]; then
    echo "Attention : modifications non commitées, elles seront déployées quand même." >&2
fi

echo "[1/4] Copie du code ($COMMIT) vers $HOTE..."
ssh "$HOTE" "mkdir -p $RACINE/versions/$VERSION"
rsync -a --delete \
    --exclude '.git' --exclude 'venv' --exclude 'data' --exclude '__pycache__' \
    --exclude '.pytest_cache' --exclude '.claude' --exclude '*.zip' --exclude 'tests' \
    "$DEPOT/" "$HOTE:$RACINE/versions/$VERSION/"

echo "[2/4] Installation sur le serveur..."
ssh "$HOTE" "VERSION=$VERSION COMMIT=$COMMIT INSTALLER=${1:-} bash -s" <<'DISTANT'
set -euo pipefail
RACINE=/opt/alups-maincourante
DONNEES=/var/lib/alups-maincourante
CONF=/etc/alups-maincourante
NOUVELLE="$RACINE/versions/$VERSION"
chown -R root:root "$NOUVELLE"
chmod -R go-w "$NOUVELLE"

if [ "$INSTALLER" = "--installer" ]; then
    id alups-mc >/dev/null 2>&1 || useradd --system --home-dir "$DONNEES" --shell /usr/sbin/nologin alups-mc
    install -d -o alups-mc -g alups-mc -m 700 "$DONNEES"
    install -d -o root -g alups-mc -m 750 "$CONF"
    if [ ! -f "$CONF/cle_ope" ]; then
        (umask 027; head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > "$CONF/cle_ope"; echo >> "$CONF/cle_ope")
        chown root:alups-mc "$CONF/cle_ope"; chmod 640 "$CONF/cle_ope"
    fi
    cat > "$CONF/env" <<EOF
APP_PREFIX=/ALUPS-MainCourante
MC_DATA_DIR=$DONNEES
MC_ORIGINE=https://arthur.xn--pruvost-rivire-6jb.fr
MC_CLE_OPE_FICHIER=$CONF/cle_ope
EOF
    chown root:alups-mc "$CONF/env"; chmod 640 "$CONF/env"
fi

# Environnement Python partage entre versions, mis a jour si les dependances changent
if [ ! -x "$RACINE/venv/bin/python" ]; then
    python3 -m venv "$RACINE/venv"
fi
if ! cmp -s "$NOUVELLE/requirements.txt" "$RACINE/venv/requirements.installees" 2>/dev/null; then
    "$RACINE/venv/bin/pip" install --quiet --upgrade pip
    "$RACINE/venv/bin/pip" install --quiet -r "$NOUVELLE/requirements.txt"
    cp "$NOUVELLE/requirements.txt" "$RACINE/venv/requirements.installees"
fi

# Cle partagee avec ALUPS-OPE : lisible par les deux comptes de service seulement
getent group mc-ope >/dev/null || groupadd --system mc-ope
for compte in alups-mc www-data; do
    id -nG "$compte" | grep -qw mc-ope || usermod -aG mc-ope "$compte"
done
chgrp mc-ope "$CONF/cle_ope" && chmod 640 "$CONF/cle_ope" && chmod 751 "$CONF"

# Unites systemd et extrait nginx : mis a jour s'ils ont change
for u in alups-maincourante.service alups-maincourante-purge.service alups-maincourante-purge.timer; do
    if ! cmp -s "$NOUVELLE/deploy/$u" "/etc/systemd/system/$u"; then
        install -m 644 "$NOUVELLE/deploy/$u" /etc/systemd/system/
        RECHARGER_SYSTEMD=1
    fi
done
[ "${RECHARGER_SYSTEMD:-}" = 1 ] && systemctl daemon-reload
if ! cmp -s "$NOUVELLE/deploy/nginx-alups-maincourante.conf" /etc/nginx/snippets/alups-maincourante.conf; then
    cp -a /etc/nginx/snippets/alups-maincourante.conf /root/alups-maincourante.conf.precedent 2>/dev/null || true
    install -m 644 "$NOUVELLE/deploy/nginx-alups-maincourante.conf" /etc/nginx/snippets/alups-maincourante.conf
    if nginx -t 2>/dev/null; then systemctl reload nginx
    else
        echo "Configuration nginx refusée : extrait précédent remis."
        cp -a /root/alups-maincourante.conf.precedent /etc/nginx/snippets/alups-maincourante.conf 2>/dev/null || true
    fi
fi

echo "[3/4] Bascule et redémarrage..."
PRECEDENTE="$(readlink -f "$RACINE/courante" 2>/dev/null || true)"
ln -sfn "$NOUVELLE" "$RACINE/courante.tmp" && mv -T "$RACINE/courante.tmp" "$RACINE/courante"
systemctl enable --now --quiet alups-maincourante-purge.timer
systemctl enable --quiet alups-maincourante
systemctl restart alups-maincourante

echo "[4/4] Contrôle de santé..."
OK=0
for i in $(seq 1 15); do
    code=$(curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:5053/ || echo 000)
    if [ "$code" = "200" ]; then OK=1; break; fi
    sleep 1
done
if [ "$OK" != 1 ]; then
    echo "ÉCHEC du démarrage :"
    journalctl -u alups-maincourante -n 30 --no-pager
    if [ -n "$PRECEDENTE" ] && [ -d "$PRECEDENTE" ]; then
        echo "Retour à la version précédente : $PRECEDENTE"
        ln -sfn "$PRECEDENTE" "$RACINE/courante"
        systemctl restart alups-maincourante
    fi
    exit 1
fi
echo "$COMMIT" > "$NOUVELLE/VERSION"
# On garde les 5 dernieres versions
ls -1dt "$RACINE"/versions/* | tail -n +6 | xargs -r rm -rf
echo "Déployé : $COMMIT ($VERSION)"
DISTANT
