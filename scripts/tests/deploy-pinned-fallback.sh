#!/usr/bin/env bash
set -Eeuo pipefail
script="$PWD/scripts/deploy-vps.sh"
base=$(mktemp -d)
trap 'rm -rf -- "$base"' EXIT
trap 'echo "Deployment fixture failed at line $LINENO" >&2; [[ ! -f "$HOME/result" ]] || cat "$HOME/result" >&2' ERR
candidate=1111111111111111111111111111111111111111
rollback=abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54
original=2222222222222222222222222222222222222222

fixture() {
  export HOME="$base/$1"
  export REPO_DIR="$HOME/repo" DEPLOY_ROOT="$HOME/deploy"
  root="$DEPLOY_ROOT"
  artifact="$root/rollback-artifacts/$rollback"
  release="$root/releases/$candidate"
  mkdir -p "$HOME/bin" "$HOME/.nvm" "$HOME/.config/kermanatari" "$REPO_DIR" "$root/state" "$artifact"
  printf 'nvm() { return 0; }\n' > "$HOME/.nvm/nvm.sh"
  printf 'stub' > "$REPO_DIR/.env"
  printf 'stub' > "$HOME/.config/kermanatari/pinned-fallback.json"
  printf '%s\n' "$REPO_DIR" > "$HOME/running"
  ln -s "$REPO_DIR" "$root/current"
  printf '%s\n' "$original" > "$root/state/deployed"
  for app in "$REPO_DIR" "$artifact"; do
    mkdir -p "$app/.next/static/chunks" "$app/node_modules/next/dist/bin"
    printf 'build' > "$app/.next/BUILD_ID"
    touch "$app/ecosystem.config.cjs" "$app/node_modules/next/dist/bin/next" "$app/.next/static/chunks/webpack-test.js"
  done
  cat > "$HOME/bin/git" <<'GIT'
#!/usr/bin/env bash
case " $* " in
  *" fetch "*|*" merge-base "*) exit 0 ;;
  *" diff "*) test ! -f "$HOME/protected-change" ;;
  *" status "*) exit 0 ;;
  *" cat-file "*) echo commit ;;
  *" rev-parse refs/remotes/"*) printf '%040d\n' 0 | tr 0 1 ;;
  *" rev-parse HEAD "*) case "$2" in
    */repo|*/2222222222222222222222222222222222222222) printf '%040d\n' 0 | tr 0 2 ;;
    *) printf '%040d\n' 0 | tr 0 1 ;;
  esac ;;
  *" show "*verify-pinned-fallback.mjs*) echo '# mock verifier' ;;
  *" show "*historical-payment-review.mjs*) echo '# mock review helper' ;;
  *" show "*backup-vps.sh*) printf 'echo backup >> "$HOME/events"\ntest ! -f "$HOME/backup-error"\n' ;;
  *" worktree add "*) mkdir -p "$4" ;;
  *) exit 99 ;;
esac
GIT
  cat > "$HOME/bin/npm" <<'NPM'
#!/usr/bin/env bash
case "$1" in
  ci) mkdir -p node_modules/next/dist/bin; touch node_modules/next/dist/bin/next ;;
  run) echo build >> "$HOME/events"
    test ! -f "$HOME/build-error" || exit 1
    mkdir -p .next/server/pages .next/static/chunks
    printf build > .next/BUILD_ID
    printf error > .next/server/pages/_error.js
    touch ecosystem.config.cjs .next/static/chunks/webpack-test.js ;;
esac
NPM
  cat > "$HOME/bin/node" <<'NODE'
#!/usr/bin/env bash
if [[ "$1" == -e ]]; then
  case "$2" in
    *approval.backupArchive*) echo 'mongo-20261201T000000Z.archive.gz'; exit 0 ;;
    *pm_cwd*) cat >/dev/null; cat "$HOME/running"; exit 0 ;;
  esac
  cat >/dev/null
  if [[ "$3" == absent ]]; then test ! -f "$HOME/running"; else test "$(cat "$HOME/running")" = "$3"; fi
  exit
fi
case "$2" in
  auto-runtime) test ! -f "$HOME/runtime-error" ;;
  release-digest)
    sha256sum "$3/.next/BUILD_ID" | cut -d ' ' -f 1 ;;
  backup)
    test ! -f "$HOME/backup-error" || exit 1 ;;
  verify)
    test -f "$5" || { echo 'Mock approval missing' >&2; exit 1; }
    test -d "$3/rollback-artifacts/abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54" || { echo 'Mock artifact missing' >&2; exit 1; }
    test ! -L "$3/rollback-artifacts/abd93c22f3ec5ddab6c7683e6cdc9fd07243dd54" || { echo 'Mock invalid artifact path' >&2; exit 1; }
    if [[ -f "$HOME/verify-error" ]]; then cat "$HOME/verify-error" >&2; exit 1; fi ;;
  candidate)
    if [[ -f "$HOME/candidate-error" ]]; then echo 'Mock candidate config mismatch' >&2; exit 1; fi ;;
  *) exit 99 ;;
esac
NODE
  cat > "$HOME/bin/pm2" <<'PM2'
#!/usr/bin/env bash
case "$1" in
  delete) rm -f "$HOME/running"; echo delete >> "$HOME/events" ;;
  start)
    if [[ -f "$HOME/auto-fixture" ]]; then
      test "${HYBRID_CHECKOUT_ENABLED:-}" = true || exit 99
    else
      test "${HYBRID_CHECKOUT_ENABLED:-}" = false || exit 99
    fi
    printf '%s\n' "${2%/ecosystem.config.cjs}" > "$HOME/running"
    printf 'start %s\n' "${2%/ecosystem.config.cjs}" >> "$HOME/events" ;;
  jlist) echo '[]' ;;
  save) echo save >> "$HOME/events"
    test ! -f "$HOME/save-error" || exit 1
    if [[ -f "$HOME/running" ]]; then cp "$HOME/running" "$HOME/saved"; else rm -f "$HOME/saved"; fi ;;
  *) exit 99 ;;
esac
PM2
  cat > "$HOME/bin/curl" <<'CURL'
#!/usr/bin/env bash
running=$(cat "$HOME/running")
case "$running" in
  */rollback-artifacts/*) test ! -f "$HOME/bad-fallback" || { printf 503; exit 0; } ;;
  */releases/1111111111111111111111111111111111111111)
    test ! -f "$HOME/bad-candidate" || { printf 503; exit 0; }
    if [[ "$*" == *https://* && -f "$HOME/bad-ingress" ]]; then printf 503; exit 0; fi ;;
esac
printf 200
CURL
  printf '#!/usr/bin/env bash\nexit 0\n' > "$HOME/bin/sleep"
  printf '#!/usr/bin/env bash\nprintf "filesystem 0 0 9000000 0 /\\n"\n' > "$HOME/bin/df"
  if ! command -v flock >/dev/null; then
    printf '#!/usr/bin/env bash\ntest ! -f "$HOME/lock-held"\n' > "$HOME/bin/flock"
  fi
  chmod +x "$HOME/bin/"*
}

run() { PATH="$HOME/bin:$PATH" bash "$script" "$candidate" "$@" > "$HOME/result" 2>&1; }
failed() { if run "$@"; then echo "Unexpected deployment success" >&2; exit 1; fi; }
has() { grep -Fq -- "$1" "$HOME/result"; }
unchanged() {
  [[ "$(cat "$HOME/running")" == "$REPO_DIR" && "$(readlink -e "$root/current")" == "$REPO_DIR" ]]
  [[ "$(cat "$root/state/deployed")" == "$original" ]]
  [[ ! -f "$HOME/events" ]] || ! grep -Eq '^delete|^start' "$HOME/events"
}
state() {
  [[ "$(cat "$HOME/running")" == "$1" && "$(cat "$HOME/saved")" == "$1" ]]
  [[ "$(readlink -e "$root/current")" == "$1" && "$(readlink -e "$root/previous")" == "$2" ]]
  [[ "$(cat "$root/state/deployed")" == "$3" && ! -e "$root/state/pinned-transition" ]]
}

fixture candidate
run --pinned-fallback || { cat "$HOME/result"; exit 1; }
state "$release" "$artifact" "$candidate"

fixture prepared
run --prepare || { cat "$HOME/result"; exit 1; }
unchanged
run --prepare || { cat "$HOME/result"; exit 1; }
[[ "$(grep -c '^build$' "$HOME/events")" == 1 ]]
printf changed > "$release/.next/BUILD_ID"
failed --pinned-fallback --prepared
unchanged
printf build > "$release/.next/BUILD_ID"
run --pinned-fallback --prepared || { cat "$HOME/result"; exit 1; }
state "$release" "$artifact" "$candidate"
[[ "$(grep -c '^build$' "$HOME/events")" == 1 ]]

fixture fallback
touch "$HOME/bad-candidate"
failed --pinned-fallback
has "Pinned fallback healthy"
state "$artifact" "$REPO_DIR" "$rollback"

fixture outage
touch "$HOME/bad-candidate" "$HOME/bad-fallback"
failed --pinned-fallback
has "Candidate and pinned fallback failed"
[[ ! -f "$HOME/running" && ! -f "$HOME/saved" && ! -e "$root/current" && ! -L "$root/current" ]]
[[ ! -e "$root/state/deployed" && -f "$root/state/pinned-transition" ]]
[[ "$(readlink -e "$root/previous")" == "$REPO_DIR" ]]
failed --pinned-fallback
has "Interrupted pinned deployment"

fixture no_artifact
mv "$artifact" "$HOME/moved-artifact"
failed --pinned-fallback
has "Mock artifact missing"
unchanged
fixture path_escape
mv "$artifact" "$HOME/moved-artifact"
ln -s "$HOME/moved-artifact" "$artifact"
failed --pinned-fallback
has "Mock invalid artifact path"
unchanged
for fault in 'SHA mismatch' 'dirty worktree' 'configuration mismatch' 'integrity mismatch' 'payments unresolved'; do
  fixture "${fault// /-}"
  printf '%s\n' "$fault" > "$HOME/verify-error"
  failed --pinned-fallback
  has "$fault"
  unchanged
done
fixture candidate_config
touch "$HOME/candidate-error"
failed --pinned-fallback
has "Mock candidate config mismatch"
unchanged

fixture backup
touch "$HOME/backup-error"
failed --pinned-fallback
unchanged

fixture explicit_approval
failed
has "requires explicit manual deployment"
rm "$HOME/.config/kermanatari/pinned-fallback.json"
touch "$root/state/require-pinned-fallback"
failed
has "requires explicit manual deployment"
failed --pinned-fallback
has "Mock approval missing"
unchanged
fixture automatic_enabled
touch "$root/state/enable-auto-deploy"
failed --pinned-fallback
has "Disable automatic deployment"
unchanged

fixture save_failure
touch "$HOME/save-error"
failed --pinned-fallback
has "release state persistence failed"
[[ -f "$root/state/pinned-transition" && "$(cat "$HOME/running")" == "$release" ]]
[[ "$(readlink -e "$root/current")" == "$release" && "$(cat "$root/state/deployed")" == "$candidate" ]]
failed
has "Interrupted pinned deployment"

fixture lock
if command -v flock >/dev/null; then
  exec 8>"$root/state/deploy.lock"
  flock -n 8
else
  touch "$HOME/lock-held"
fi
failed --pinned-fallback
has "Another deployment is running"
unchanged

fixture legacy
rm "$HOME/.config/kermanatari/pinned-fallback.json"
failed
has "approved acceptance handoff"
unchanged

automatic_fixture() {
  fixture "$1"
  accepted="$root/releases/$original"
  record="$HOME/.config/kermanatari/profile-release.fixture"
  mkdir -p "$accepted" "$record"
  chmod 700 "$record"
  mv "$REPO_DIR/.next" "$REPO_DIR/node_modules" "$REPO_DIR/ecosystem.config.cjs" "$accepted/"
  mv "$HOME/.config/kermanatari/pinned-fallback.json" "$record/"
  printf 'acceptance/case-1\n' > "$record/acceptance-ref"
  printf '%s\n' "$original" > "$record/deployed"
  printf '%s\n' "$record" > "$root/state/enable-auto-deploy"
  chmod 600 "$root/state/enable-auto-deploy"
  ln -sfn "$accepted" "$root/current"
  ln -s "$artifact" "$root/previous"
  printf '%s\n' "$accepted" > "$HOME/running"
  touch "$HOME/auto-fixture"
}
automatic_fixture auto_success
run || { cat "$HOME/result"; exit 1; }
state "$release" "$accepted" "$candidate"
[[ "$(head -n2 "$HOME/events")" == $'backup\nbuild' ]]
[[ ! -e "$root/state/auto-transition" ]]

for fault in backup-error build-error protected-change runtime-error; do
  automatic_fixture "auto-$fault"
  touch "$HOME/$fault"
  failed
  [[ "$(cat "$HOME/running")" == "$accepted" && "$(cat "$root/state/deployed")" == "$original" ]]
  [[ ! -f "$HOME/events" ]] || ! grep -Eq '^delete|^start' "$HOME/events"
done

for fault in bad-candidate bad-ingress; do
  automatic_fixture "auto-$fault"
  touch "$HOME/$fault"
  failed
  has "Rollback healthy locally"
  state "$accepted" "$artifact" "$original"
  [[ ! -e "$root/state/auto-transition" ]]
done

automatic_fixture auto_state_failure
touch "$HOME/save-error"
failed
has "Rollback or state recovery failed"
[[ -f "$root/state/auto-transition" ]]
failed
has "Interrupted automatic activation"

fixture backup_retention
backup_script="$PWD/scripts/backup-vps.sh"
archives="$root/backups/predeploy"
mkdir -p "$archives"
for day in 01 02 03 04 05 06 07; do
  archive="$archives/mongo-200001${day}T000000Z.archive.gz"
  printf data > "$archive"
  sha256sum -- "$archive" > "$archive.sha256"
done
printf 'MONGODB_URI=mongodb://private-fixture\n' > "$REPO_DIR/.env"
cat > "$HOME/bin/mongodump" <<'DUMP'
#!/usr/bin/env bash
test "${1%%=*}" = --config && printf fixture > "${2#--archive=}"
DUMP
cat > "$HOME/bin/mongorestore" <<'RESTORE'
#!/usr/bin/env bash
[[ "$*" == *--dryRun* && ! -f "$HOME/bad-archive" ]]
RESTORE
cat > "$HOME/bin/node" <<'NODE'
#!/usr/bin/env bash
printf 'uri: "mongodb://private-fixture"\n' > "${@: -1}"
NODE
chmod +x "$HOME/bin/"*
if [[ "$(uname -s)" == MINGW* || "$(uname -s)" == MSYS* ]]; then
  # Git Bash does not support setting RLIMIT_FSIZE.
  printf 'ulimit() { [[ "$1" == -f ]]; }\n' > "$HOME/bash-env"
  export BASH_ENV="$HOME/bash-env"
fi
run_backup() {
  PROTECTED_BACKUP_ARCHIVE=mongo-20000101T000000Z.archive.gz PATH="$HOME/bin:$PATH" \
    bash "$backup_script" predeploy > "$HOME/result" 2>&1
}
touch "$HOME/bad-archive"
if run_backup; then echo "Unverified backup reported success" >&2; exit 1; fi
[[ -z "$(find "$archives" -type f -name '.mongo-*')" ]]
rm "$HOME/bad-archive"
run_backup
has "Backup archive verified"
[[ -f "$archives/mongo-20000101T000000Z.archive.gz" ]]
[[ ! -e "$archives/mongo-20000102T000000Z.archive.gz" ]]
[[ "$(find "$archives" -name '*.archive.gz' | wc -l)" -eq 6 ]]
printf 'Pinned and automatic deployment and backup scenarios passed\n'
