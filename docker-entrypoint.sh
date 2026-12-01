#!/bin/sh
set -eu

if [ -z "${DATABASE_CA_CERT_BASE64:-}" ]; then
  echo "DATABASE_CA_CERT_BASE64 belum dikonfigurasi." >&2
  exit 1
fi

mkdir -p /app/certs

printf '%s' "$DATABASE_CA_CERT_BASE64" \
  | base64 -d \
  > /app/certs/ca.pem

chmod 600 /app/certs/ca.pem

exec node dist/index.js
