#!/bin/sh
# Ein-Befehl-Installation: ./install.sh [https://deine-domain.de]
# Legt beim ersten Lauf .env mit zufälligen Secrets an, baut die Images und startet alles.
set -eu
cd "$(dirname "$0")"

rand() { head -c "$1" /dev/urandom | od -An -tx1 | tr -d ' \n'; }

if [ ! -f .env ]; then
    umask 077
    cat > .env <<ENV
PUBLIC_URL=${1:-http://localhost}
JWT_SECRET=$(rand 32)
ADMIN_PASSWORD=$(rand 12)
ENV
    echo "Neue .env angelegt. Erster Login: admin / ADMIN_PASSWORD aus .env"
fi

docker compose up -d --build
. ./.env
echo "Läuft unter $PUBLIC_URL"
