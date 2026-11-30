#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
exec 9>"${RUNTIME_DIRECTORY:?}/cleanup.lock"
if ! /usr/bin/flock -n 9; then
  echo "payment cleanup skipped: local lock held"
  exit 0
fi

token=$(<"${CREDENTIALS_DIRECTORY:?}/cron-token")
if [[ ! "$token" =~ ^[a-fA-F0-9]{64}$ ]]; then
  echo "payment cleanup credential is missing or invalid" >&2
  exit 1
fi

# The header travels over stdin. Never send it through argv or follow redirects.
if ! status=$(printf 'Authorization: Bearer %s\n' "$token" | /usr/bin/curl --silent \
  --noproxy '*' --proto '=http' --connect-timeout 3 --max-time 50 \
  --request POST --header @- --output /dev/null --write-out '%{http_code}' \
  'http://127.0.0.1:3000/api/payments/cleanup-pending'); then
  echo "payment cleanup transport failed" >&2
  exit 1
fi
case "$status" in
  200) echo "payment cleanup completed (HTTP 200)" ;;
  409) echo "payment cleanup skipped: database lease held" ;;
  *) echo "payment cleanup failed (HTTP $status)" >&2; exit 1 ;;
esac
