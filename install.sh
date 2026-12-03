#!/bin/sh
# Ein-Befehl-Installation: [ADMIN_PASSWORD=dein-passwort] ./install.sh [https://deine-domain.de]
# Legt beim ersten Lauf .env an (JWT_SECRET zufällig, ADMIN_PASSWORD vorgegeben oder zufällig),
# baut die Images und startet alles. Eine vorhandene .env bleibt unverändert.
set -eu
cd "$(dirname "$0")"

rand() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

if [ ! -f .env ]; then
    case "${ADMIN_PASSWORD:-}" in *"'"*) echo "ADMIN_PASSWORD darf kein ' enthalten" >&2; exit 1 ;; esac
    umask 077
    cat > .env <<ENV
PUBLIC_URL=${1:-http://localhost}
JWT_SECRET=$(rand 32)
ADMIN_PASSWORD='${ADMIN_PASSWORD:-$(rand 12)}'
ENV
    echo "Neue .env angelegt. Erster Login: admin / ADMIN_PASSWORD aus .env"
fi

docker compose up -d --build
. ./.env
echo "Läuft unter $PUBLIC_URL"
