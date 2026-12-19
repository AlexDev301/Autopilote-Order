#!/bin/sh
# Запуск бэкенда в контейнере: сначала миграции БД (только новые, уже применённые пропускаются), затем сервис.
# RUN_MIGRATIONS=false - не применять миграции при старте (применить вручную: npx prisma migrate deploy).
set -e

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "[entrypoint] применяю миграции БД (prisma migrate deploy)"
  npx prisma migrate deploy
else
  echo "[entrypoint] RUN_MIGRATIONS=false - миграции не применяются"
fi

exec "$@"
