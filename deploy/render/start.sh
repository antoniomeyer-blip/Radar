#!/bin/sh
# Sobe os dois workers; se qualquer um cair, o container sai e a Render reinicia.
set -eu
OE_WORKER_ID="${OE_DISPATCHER_ID:-dispatcher-1}" node /app/dispatcher/index.js &
DISPATCHER=$!
OE_WORKER_ID="${OE_SCRAPER_ID:-scraper-1}" uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-10000}" --workers 1 &
SCRAPER=$!
trap 'kill -TERM $DISPATCHER $SCRAPER 2>/dev/null' TERM INT
# sai quando o primeiro terminar (POSIX sh não tem wait -n)
while kill -0 $DISPATCHER 2>/dev/null && kill -0 $SCRAPER 2>/dev/null; do sleep 5; done
kill -TERM $DISPATCHER $SCRAPER 2>/dev/null || true
wait || true
exit 1
