#!/bin/sh
# Production entrypoint: two processes, no npm/concurrently wrappers (saves ~150 MB on small hosts).
# The heap cap makes V8 collect garbage before a 512 MB container is killed.
set -e
node --max-old-space-size=${API_HEAP_MB:-256} --import tsx apps/api/src/index.ts &
exec node --max-old-space-size=${WEB_HEAP_MB:-128} node_modules/next/dist/bin/next start apps/web -p "${PORT:-3000}"
