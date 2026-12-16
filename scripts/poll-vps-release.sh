#!/usr/bin/env bash
# Fetch and report the CI-validated release. Activation is manual.
set -Eeuo pipefail
umask 077
REPO="${REPO_DIR:-$HOME/projects/kerman_next14_downgrid}"
ROOT="${DEPLOY_ROOT:-$HOME/projects/kermanatari-deploy}"
SSH_GIT='ssh -o HostName=ssh.github.com -p 443 -o BatchMode=yes -o ConnectTimeout=15 -o StrictHostKeyChecking=yes'
mkdir -p "$ROOT/state"
[[ ! -L "$ROOT/state/poll.lock" ]] || exit 1
exec 8>>"$ROOT/state/poll.lock"
flock -n 8 || exit 0
cd -- "$REPO"
export GIT_TERMINAL_PROMPT=0
git -c core.sshCommand="$SSH_GIT" fetch --atomic --quiet --no-tags origin \
  refs/heads/main:refs/remotes/origin/main refs/heads/vps-release:refs/remotes/origin/vps-release
SHA="$(git rev-parse 'refs/remotes/origin/vps-release^{commit}')"
[[ "$SHA" =~ ^[a-f0-9]{40}$ ]] || exit 1
git merge-base --is-ancestor "$SHA" refs/remotes/origin/main
OLD="$(cat "$ROOT/state/deployed" 2>/dev/null || true)"
if [[ "$SHA" == "$OLD" ]]; then
  echo "No new validated release"
else
  echo "New validated release available: $SHA (auto-deploy disabled)"
fi
