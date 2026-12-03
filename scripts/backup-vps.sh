#!/usr/bin/env bash
# MongoDB archive backup. Run as the PM2 owner; never publish archives to GitHub.
set -Eeuo pipefail
umask 077
MODE="${1:-predeploy}"
case "$MODE" in predeploy|monthly) ;; *) echo "Usage: backup-vps.sh [predeploy|monthly]" >&2; exit 2;; esac
ROOT="${DEPLOY_ROOT:-$HOME/projects/kermanatari-deploy}"
ENV_FILE="${PRODUCTION_ENV_FILE:-${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}/.env}"
for program in mongodump mongorestore node sha256sum flock; do
  command -v "$program" >/dev/null || { echo "Missing: $program" >&2; exit 1; }
done
[[ -r "$ENV_FILE" ]] || { echo "Production .env unreadable" >&2; exit 1; }
DIR="$ROOT/backups/$MODE"
[[ ! -L "$ROOT/backups" && ! -L "$DIR" ]] || { echo "Invalid backup directory" >&2; exit 1; }
mkdir -p "$DIR"
chmod 700 "$ROOT/backups" "$DIR"
[[ ! -L "$ROOT/backups/.backup.lock" ]] || exit 1
exec 7>>"$ROOT/backups/.backup.lock"
flock -w 120 7 || { echo "Another database backup is running" >&2; exit 1; }

export LC_ALL=C
KEEP=5
if [[ "$MODE" == monthly ]]; then KEEP=12; fi
prune_backups() {
  local archive count=0 index
  local -a archives=("$DIR"/mongo-*.archive.gz)
  for ((index=${#archives[@]} - 1; index >= 0; index--)); do
    archive=${archives[index]}
    [[ "${archive##*/}" =~ ^mongo-[0-9]{8}T[0-9]{6}Z\.archive\.gz$ &&
       -s "$archive" && ! -L "$archive" && -O "$archive" &&
       -s "$archive.sha256" && ! -L "$archive.sha256" && -O "$archive.sha256" ]] || continue
    [[ "${archive##*/}" != "${PROTECTED_BACKUP_ARCHIVE:-}" ]] || continue
    ((count += 1))
    if ((count > KEEP)); then rm -- "$archive" "$archive.sha256"; fi
  done
}
prune_backups
available=$(df -Pk -- "$DIR" | awk 'END {print $4}')
reserve=1048576
if [[ "$MODE" == predeploy ]]; then reserve=3145728; fi
[[ "$available" =~ ^[0-9]+$ ]] && ((available > reserve)) || {
  echo "Insufficient disk space for database backup" >&2; exit 1;
}
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$DIR/mongo-$STAMP.archive.gz"
[[ ! -e "$OUT" && ! -L "$OUT" && ! -e "$OUT.sha256" && ! -L "$OUT.sha256" ]] || exit 1
# Remove incomplete archives from interrupted jobs while holding the backup lock.
for stale in "$DIR"/.mongo-*.partial.*; do
  [[ -f "$stale" && ! -L "$stale" && -O "$stale" ]] || continue
  rm -- "$stale"
done
TMP_CONFIG="$(mktemp)"
PARTIAL=""
CHECKSUM=""
cleanup() {
  rm -f -- "$TMP_CONFIG"
  [[ -z "${PARTIAL:-}" ]] || rm -f -- "$PARTIAL"
  [[ -z "${CHECKSUM:-}" ]] || rm -f -- "$CHECKSUM"
}
trap cleanup EXIT
PARTIAL=$(mktemp "$DIR/.mongo-$STAMP.partial.XXXXXX")
CHECKSUM=$(mktemp "$DIR/.mongo-$STAMP.partial.XXXXXX")
# Keep credentials out of CLI arguments and stdout.
env -u MONGODB_URI node --env-file="$ENV_FILE" -e '
  const fs = require("node:fs");
  const uri = process.env.MONGODB_URI;
  if (!uri) { console.error("MONGODB_URI missing"); process.exit(1); }
  fs.writeFileSync(process.argv[1], "uri: " + JSON.stringify(uri) + "\n", { mode: 0o600 });
' "$TMP_CONFIG"
(ulimit -f "$((available - reserve))"; exec mongodump --config="$TMP_CONFIG" --archive="$PARTIAL" --gzip --quiet)
[[ -s "$PARTIAL" ]] || { echo "Empty database backup" >&2; exit 1; }
# A mongodump --gzip archive is a MongoDB archive with compressed payloads,
# not necessarily a standalone gzip stream. Validate with MongoDB tools.
mongorestore --config="$TMP_CONFIG" --archive="$PARTIAL" --gzip --dryRun --quiet
digest=$(sha256sum -- "$PARTIAL")
printf '%s  %s\n' "${digest%% *}" "$OUT" > "$CHECKSUM"
mv -- "$CHECKSUM" "$OUT.sha256"
CHECKSUM=""
mv -- "$PARTIAL" "$OUT"
PARTIAL=""
sha256sum --check --status "$OUT.sha256"
prune_backups
echo "Backup archive verified (dry run): $OUT"
