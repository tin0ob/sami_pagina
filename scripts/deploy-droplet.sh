#!/usr/bin/env bash
# Deploy the portfolio to the shared DigitalOcean droplet.
#
#   SAMI_SSH_PASS='…' ./scripts/deploy-droplet.sh
#
# What it does:
#   1. syncs the production source to /opt/sami-site/app on the droplet;
#   2. builds the Docker image there and starts it on 127.0.0.1:3005 with the
#      named volume sami-site-data (content, uploads and PDFs persist);
#   3. adds a Caddy vhost for sami.c0ns.gripe (if missing), validates it and
#      reloads the shared Caddy.
#
# Re-running is safe: the app env file and data volume are left untouched.
set -euo pipefail

HOST="${SAMI_HOST:-root@206.81.4.149}"
DOMAIN="${SAMI_DOMAIN:-sami.c0ns.gripe}"
DIR="${SAMI_DIR:-/opt/sami-site/app}"
ENV_FILE="${SAMI_ENV_FILE:-/opt/sami-site/app.env}"
APP_PORT="${SAMI_PORT:-3005}"
ADMIN_PASSWORD="${SAMI_ADMIN_PASSWORD:-sami123}"
SSH_PASS="${SAMI_SSH_PASS:-${DROPLET_PASS:-}}"
IMAGE="sami-site:latest"
VOLUME="sami-site-data"
CADDY_DIR="${SAMI_CADDY_DIR:-/opt/caddy}"
CADDYFILE="$CADDY_DIR/Caddyfile"

cd "$(dirname "$0")/.."
APP_DIR="$(pwd)"
if [[ ! -f "$APP_DIR/server.js" || ! -f "$APP_DIR/Dockerfile" || ! -f "$APP_DIR/package-lock.json" ]]; then
  echo "Run this from the app checkout (server.js, Dockerfile and package-lock.json are required)." >&2
  exit 1
fi
if [[ "$DIR" != /opt/sami-site/* ]]; then
  echo "Refusing to sync outside /opt/sami-site (SAMI_DIR=$DIR)." >&2
  exit 1
fi

ASKPASS=""
cleanup() {
  if [[ -n "${CONTROL_PATH:-}" ]]; then
    ssh -F /dev/null -o ControlPath="$CONTROL_PATH" -O exit "$HOST" >/dev/null 2>&1 || true
  fi
  if [[ -n "$ASKPASS" ]]; then rm -f "$ASKPASS"; fi
}
trap cleanup EXIT

if command -v setsid >/dev/null 2>&1; then
  SSH_CMD=(setsid -w ssh)
else
  SSH_CMD=(ssh)
fi
SSH_BASE=("${SSH_CMD[@]}" -F /dev/null -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile="${HOME}/.ssh/known_hosts_sami"
  -o LogLevel=ERROR -o ConnectTimeout=20 -o ServerAliveInterval=15)
if [[ -n "$SSH_PASS" ]]; then
  ASKPASS="$(mktemp)"
  chmod 700 "$ASKPASS"
  printf '#!/bin/sh\nprintf "%%s\\n" "$SAMI_SSH_PASS"\n' > "$ASKPASS"
  export SAMI_SSH_PASS="$SSH_PASS"
  export SSH_ASKPASS="$ASKPASS" SSH_ASKPASS_REQUIRE=force
  SSH_BASE+=(-o PreferredAuthentications=password -o PubkeyAuthentication=no -o NumberOfPasswordPrompts=1)
else
  echo "No SAMI_SSH_PASS set; trying SSH key/agent authentication."
  SSH_BASE+=(-o BatchMode=yes)
fi
CONTROL_PATH="${TMPDIR:-/tmp}/sami-ssh-%C"
SSH_BASE+=(-o ControlMaster=auto -o ControlPath="$CONTROL_PATH" -o ControlPersist=300)

ssh_run() {
  "${SSH_BASE[@]}" "$HOST" "$@"
}

echo "→ checking SSH access to $HOST"
ssh_run "command -v docker >/dev/null && docker info >/dev/null 2>&1"

echo "→ syncing source to $DIR"
ssh_run "mkdir -p '$DIR' && find '$DIR' -mindepth 1 -maxdepth 1 -exec rm -rf {} +"
tar czf - \
  package.json package-lock.json server.js Dockerfile .dockerignore \
  src public seed \
  | ssh_run "tar xzf - -C '$DIR'"

echo "→ building image on the droplet (the old container keeps serving meanwhile)"
ssh_run "cd '$DIR' && docker build -t '$IMAGE' ."

echo "→ app environment"
if ! ssh_run "test -f '$ENV_FILE'"; then
  SESSION_SECRET_VALUE="${SAMI_SESSION_SECRET:-$(openssl rand -hex 32)}"
  printf 'ADMIN_PASSWORD=%s\nSESSION_SECRET=%s\nNODE_ENV=production\nPORT=3000\nDATA_DIR=/app/data\nTZ=Europe/Madrid\n' \
    "$ADMIN_PASSWORD" "$SESSION_SECRET_VALUE" \
    | ssh_run "umask 077; mkdir -p '$(dirname "$ENV_FILE")' && cat > '$ENV_FILE'"
  echo "  created $ENV_FILE (mode 600) with admin password and a random session secret"
else
  echo "  keeping existing $ENV_FILE (secrets untouched)"
fi

echo "→ (re)starting container on 127.0.0.1:$APP_PORT"
ssh_run "docker rm -f sami-site >/dev/null 2>&1 || true
docker run -d --name sami-site --restart unless-stopped \
  -p 127.0.0.1:$APP_PORT:3000 \
  -v '$VOLUME':/app/data \
  --env-file '$ENV_FILE' \
  -e NODE_ENV=production -e PORT=3000 -e DATA_DIR=/app/data -e TZ=Europe/Madrid \
  '$IMAGE' >/dev/null"

echo "→ waiting for the app health check"
ssh_run "for i in \$(seq 1 50); do
  if curl -fsS 'http://127.0.0.1:$APP_PORT/api/health' >/dev/null 2>&1; then exit 0; fi
  sleep 1
done
echo 'The app did not become healthy; recent logs:' >&2
docker logs --tail 80 sami-site >&2
exit 1"

echo "→ Caddy vhost for $DOMAIN"
if ssh_run "test -f '$CADDYFILE'"; then
  if ssh_run "grep -qF '$DOMAIN' '$CADDYFILE'"; then
    echo "  $CADDYFILE already mentions $DOMAIN, leaving it as it is"
  else
    ssh_run "cp '$CADDYFILE' '$CADDYFILE.bak-sami-site'"
    {
      printf '\n%s {\n' "$DOMAIN"
      printf '\tencode zstd gzip\n'
      printf '\treverse_proxy 127.0.0.1:%s\n' "$APP_PORT"
      printf '\theader {\n'
      printf '\t\tStrict-Transport-Security "max-age=31536000; includeSubDomains"\n'
      printf '\t\tX-Content-Type-Options "nosniff"\n'
      printf '\t\tReferrer-Policy "strict-origin-when-cross-origin"\n'
      printf '\t}\n'
      printf '}\n'
    } | ssh_run "cat >> '$CADDYFILE'"
    if ! ssh_run "docker exec caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1"; then
      echo "Caddy validation failed; restoring the previous Caddyfile." >&2
      ssh_run "cp '$CADDYFILE.bak-sami-site' '$CADDYFILE'"
      exit 1
    fi
  fi
  if ssh_run "docker ps --format '{{.Names}}' | grep -qx caddy"; then
    ssh_run "docker exec caddy caddy reload --config /etc/caddy/Caddyfile"
  else
    echo "  WARNING: no container named 'caddy' is running; the vhost will load when Caddy is up." >&2
  fi
else
  echo "  WARNING: $CADDYFILE does not exist. Add the reverse proxy for $DOMAIN → 127.0.0.1:$APP_PORT manually." >&2
fi

echo
echo "✓ app deployed on the droplet at 127.0.0.1:$APP_PORT"
echo "  public site: https://$DOMAIN/  (Caddy issues the certificate once DNS points here)"
echo "  admin:       https://$DOMAIN/admin"
echo "  CV:          https://$DOMAIN/portfolio.pdf"
