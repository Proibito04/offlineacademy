#!/bin/sh
set -eu

cd "$(dirname "$0")"
LOCAL_UID=$(id -u)
LOCAL_GID=$(id -g)
export LOCAL_UID LOCAL_GID

if [ "$LOCAL_UID" = 0 ]; then
  echo "Run this script as your normal user, without sudo, so files stay yours." >&2
  exit 1
fi

umask 022
mkdir -p My_Courses prisma_data
if [ ! -f .env ]; then
  cp .env.example .env
fi

# Fail before starting Docker if an older installation owns the database.
if [ ! -w prisma_data ] || { [ -e prisma_data/dev.db ] && [ ! -w prisma_data/dev.db ]; }; then
  echo "The database belongs to another user. See README: Existing installations." >&2
  exit 1
fi

exec docker compose up --build -d "$@"
