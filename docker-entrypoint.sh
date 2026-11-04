#!/bin/sh
set -e
umask 022

# Ensure bind-mounted runtime folders exist.
mkdir -p /app/My_Courses /app/prisma

# A fresh Docker deployment often bind-mounts an empty SQLite file.
# Initialize/update the Prisma schema before the Next.js server starts.
if [ -n "${DATABASE_URL:-}" ]; then
  echo "Initializing SQLite schema with Prisma..."
  ./node_modules/.bin/prisma db push --schema=/app/prisma/schema.prisma --skip-generate
fi

echo "Booting OfflineAcademy..."
exec "$@"
