#!/usr/bin/env bash
# Outbound-only fetch of already-validated release SHA. Does not touch the live build.
set -Eeuo pipefail
umask 077
REPO="${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}"
ROOT="${DEPLOY_ROOT:-$HOME/projects/kermanatari-deploy}"
SSH_GIT='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes'
mkdir -p "$ROOT/state"
[[ ! -L "$ROOT/state/poll.lock" ]] || exit 1
exec 8>"$ROOT/state/poll.lock"
flock -n 8 || exit 0
cd "$REPO"
export GIT_TERMINAL_PROMPT=0
git -c core.sshCommand="$SSH_GIT" fetch --atomic --quiet --no-tags origin \
  refs/heads/main:refs/remotes/origin/main refs/heads/vps-release:refs/remotes/origin/vps-release
SHA="$(git rev-parse 'refs/remotes/origin/vps-release^{commit}')"
[[ "$SHA" =~ ^[a-f0-9]{40}$ ]] || exit 1
OLD="$(cat "$ROOT/state/deployed" 2>/dev/null || true)"
if [[ "$SHA" == "$OLD" ]]; then
  echo "No new validated release"
  exit 0
fi
if [[ ! -f "$ROOT/state/enable-auto-deploy" || -L "$ROOT/state/enable-auto-deploy" ]]; then
  echo "New validated release available: $SHA (auto-deploy disabled)"
  exit 0
fi
# A failed build or unhealthy release must not be retried every five minutes.
# A newer validated SHA is tried normally; retrying the same SHA requires
# explicitly removing the marker after diagnosing the failure.
git merge-base --is-ancestor "$SHA" refs/remotes/origin/main || {
  echo "Published release is not from main" >&2; exit 1;
}
[[ ! -e "$ROOT/state/auto-transition" && ! -L "$ROOT/state/auto-transition" ]] || {
  echo "Interrupted automatic activation requires operator review" >&2; exit 1;
}
FAILED="$ROOT/state/failed-auto-deploy-$SHA"
LEGACY_FAILED="$ROOT/state/failed-auto-deploy"
if [[ -e "$FAILED" || -L "$FAILED" || ( -f "$LEGACY_FAILED" && "$(<"$LEGACY_FAILED")" == "$SHA" ) ]]; then
  echo "Auto-deploy blocked for previously failed release: $SHA (inspect logs, then remove $FAILED to retry)" >&2
  exit 0
fi
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT
mapfile -t handoff < "$ROOT/state/enable-auto-deploy"
# Compatibility handoffs pin the deployer to the owner-reviewed policy commit.
# The deployer checks the published candidate before running its build or scripts.
deployer="$SHA"
if (( ${#handoff[@]} > 1 )); then
  [[ "${#handoff[@]}" == 2 && "${handoff[1]}" =~ ^[a-f0-9]{40}$ ]] || exit 1
  deployer="${handoff[1]}"
fi
git show "$deployer:scripts/deploy-vps.sh" > "$TMP"
# Persist the attempt before running it so an interrupted poll cannot loop.
(set -o noclobber; printf '%s\n' "$SHA" > "$FAILED")
if bash "$TMP" "$SHA" 8>&-; then
  rm -f -- "$FAILED"
else
  result=$?
  if [[ "$result" == 75 ]]; then
    rm -f -- "$FAILED"
    exit 0
  fi
  echo "Auto-deploy failed for $SHA; repeat attempts blocked until reviewed" >&2
  exit 1
fi
