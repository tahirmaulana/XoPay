#!/bin/sh
set -eu

cert_path="${DATABASE_CA_CERT_PATH:-certs/ca.pem}"
cert_dir="$(dirname "$cert_path")"
temp_path="${cert_path}.tmp"

write_pem() {
  mkdir -p "$cert_dir"
  (
    umask 077
    printf '%s\n' "$1" > "$temp_path"
  )
  mv "$temp_path" "$cert_path"
}

if [ -n "${DATABASE_CA_CERT_PEM:-}" ]; then
  write_pem "$DATABASE_CA_CERT_PEM"
elif [ -n "${DATABASE_CA_CERT_BASE64:-}" ]; then
  case "$DATABASE_CA_CERT_BASE64" in
    *"-----BEGIN CERTIFICATE-----"*)
      write_pem "$DATABASE_CA_CERT_BASE64"
      ;;
    *)
      if [ -r "$DATABASE_CA_CERT_BASE64" ]; then
        cert_path="$DATABASE_CA_CERT_BASE64"
      else
        mkdir -p "$cert_dir"
        if ! (
          umask 077
          printf '%s' "$DATABASE_CA_CERT_BASE64" \
            | base64 -d > "$temp_path"
        ); then
          rm -f "$temp_path"
          echo "DATABASE_CA_CERT_BASE64 bukan base64 yang valid." >&2
          exit 1
        fi
        mv "$temp_path" "$cert_path"
      fi
      ;;
  esac
elif [ ! -r "$cert_path" ]; then
  echo "CA PEM tidak ditemukan pada DATABASE_CA_CERT_PATH." >&2
  exit 1
fi

if [ ! -s "$cert_path" ]; then
  echo "File CA certificate kosong atau tidak dapat dibaca." >&2
  exit 1
fi

export DATABASE_CA_CERT_PATH="$cert_path"

exec node dist/index.js
