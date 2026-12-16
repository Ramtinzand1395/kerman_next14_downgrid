#!/usr/bin/env bash
set -Eeuo pipefail
script="$PWD/scripts/deploy-vps.sh"
base="$(mktemp -d)"
trap 'rm -rf -- "$base"' EXIT
trap 'echo "Release fixture failed at line $LINENO" >&2; [[ ! -f "$HOME/result" ]] || cat "$HOME/result" >&2' ERR
candidate=1111111111111111111111111111111111111111
active=2222222222222222222222222222222222222222
previous=3333333333333333333333333333333333333333
retired=4444444444444444444444444444444444444444

fixture() {
  export HOME="$base/$1"
  export REPO_DIR="$HOME/repo" DEPLOY_ROOT="$HOME/deploy"
  root="$DEPLOY_ROOT"
  old="$root/releases/$active"
  release="$root/releases/$candidate"
  rollback="$root/releases/$previous"
  obsolete="$root/releases/$retired"
  mkdir -p "$HOME/bin" "$HOME/.nvm" "$REPO_DIR" "$root/state" "$root/shared"
  printf 'nvm() { return 0; }\n' > "$HOME/.nvm/nvm.sh"
  printf 'HYBRID_CHECKOUT_ENABLED=true\n' > "$root/shared/.env"
  for dir in "$old" "$release" "$rollback" "$obsolete"; do
    mkdir -p "$dir/.next/static/chunks"
    ln -s "$root/shared/.env" "$dir/.env"
    touch "$dir/.next/static/chunks/webpack-test.js"
    printf 'prepared\n' > "$root/state/prepared-${dir##*/}"
  done
  ln -s "$old" "$root/current"
  ln -s "$rollback" "$root/previous"
  printf '%s\n' "$active" > "$root/state/deployed"
  printf '%s\n' "$old" > "$HOME/running"
  cat > "$HOME/bin/git" <<'GIT'
#!/usr/bin/env bash
case " $* " in
  *" fetch "*|*" merge-base "*) exit 0 ;;
  *" rev-parse refs/remotes/"*) printf '%040d\n' 0 | tr 0 1 ;;
  *" rev-parse --show-toplevel "*) echo "$2" ;;
  *" rev-parse HEAD "*) echo "${2##*/}" ;;
  *" status "*|*" clean "*) exit 0 ;;
  *" worktree remove "*) echo "${@: -1}" >> "$HOME/removed" ;;
  *) exit 99 ;;
esac
GIT
  cat > "$HOME/bin/node" <<'NODE'
#!/usr/bin/env bash
if [[ "$1" == --env-file=* ]]; then
  echo audit >> "$HOME/events"
  test ! -f "$HOME/financial-blocked"
  exit
fi
case "$2" in
  prepared) test -f "$5" && ! test -f "$HOME/bad-${4:0:1}" ;;
  runtime) printf 'true\n' ;;
  classify) if [[ -f "$HOME/financial" ]]; then echo financial; else echo ordinary; fi ;;
  supervision) test -f "$HOME/reviewed" ;;
  fresh-backup) test ! -f "$HOME/no-backup" ;;
  rendered-public-settings)
    test "$(cat)" = '<link rel="canonical" href="https://kermanatari.ir/">' ;;
  pm2) cat >/dev/null
    if [[ "$3" == absent ]]; then test ! -f "$HOME/running"; else test "$(cat "$HOME/running")" = "$3"; fi ;;
  used-releases) cat >/dev/null; cat "$HOME/running" ;;
  *) exit 99 ;;
esac
NODE
  cat > "$HOME/bin/pm2" <<'PM2'
#!/usr/bin/env bash
case "$1" in
  delete) rm -f "$HOME/running"; echo delete >> "$HOME/events" ;;
  start) test "$HYBRID_CHECKOUT_ENABLED" = true || exit 99
    printf '%s\n' "${2%/ecosystem.config.cjs}" > "$HOME/running" ;;
  jlist) echo '[]' ;;
  save) cp "$HOME/running" "$HOME/saved" ;;
  *) exit 99 ;;
esac
PM2
  cat > "$HOME/bin/curl" <<'CURL'
#!/usr/bin/env bash
if [[ "$*" == *"Host: kermanatari.ir"* ]]; then
  if [[ "$(cat "$HOME/running")" == */1111111111111111111111111111111111111111 && -f "$HOME/bad-render" ]]; then
    printf '<html>invalid metadata</html>'
  else
    printf '<link rel="canonical" href="https://kermanatari.ir/">'
  fi
  exit
fi
if [[ "$*" == *https://* && "$(cat "$HOME/running")" == */1111111111111111111111111111111111111111 &&
      -f "$HOME/bad-ingress" ]]; then printf 503; else printf 200; fi
CURL
  printf '#!/usr/bin/env bash\necho build >> "$HOME/events"\nexit 99\n' > "$HOME/bin/npm"
  printf '#!/usr/bin/env bash\ntest ! -f "$HOME/lock-held"\n' > "$HOME/bin/flock"
  printf '#!/usr/bin/env bash\nif [[ -f "$HOME/no-space" ]]; then echo "fs 0 0 99"; else echo "fs 0 0 9000000"; fi\n' > "$HOME/bin/df"
  chmod +x "$HOME/bin/"*
}
run() { PATH="$HOME/bin:$PATH" bash "$script" "$candidate" "$@" > "$HOME/result" 2>&1; }
failed() { if run "$@"; then echo "Unexpected deployment success" >&2; exit 1; fi; }
state() {
  [[ "$(cat "$HOME/running")" == "$1" && "$(readlink -e "$root/current")" == "$1" ]]
  [[ "$(readlink -e "$root/previous")" == "$2" && "$(<"$root/state/deployed")" == "${1##*/}" ]]
  [[ ! -e "$root/state/manual-transition" ]]
}

fixture ordinary
touch "$HOME/financial-blocked"
run --manual-prepared
state "$release" "$old"
[[ "$(<"$HOME/saved")" == "$release" && "$(<"$HOME/removed")" == "$obsolete" ]]
[[ -d "$old" && -d "$rollback" && ! -e "$root/state/prepared-$retired" ]]
! grep -Eq '^build|^audit' "$HOME/events"

fixture guard
failed
for flag in bad-1 bad-2 lock-held no-space no-backup; do
  touch "$HOME/$flag"
  failed --manual-prepared
  state "$old" "$rollback"
  [[ ! -e "$HOME/events" ]]
  rm -- "$HOME/$flag"
done

fixture financial
touch "$HOME/financial"
failed --manual-prepared
failed --manual-prepared --supervised
touch "$HOME/reviewed" "$HOME/financial-blocked"
failed --manual-prepared --supervised
state "$old" "$rollback"
[[ "$(<"$HOME/events")" == audit ]]

for failure in bad-ingress bad-render; do
  fixture "$failure"
  touch "$HOME/$failure"
  failed --manual-prepared
  state "$old" "$rollback"
  [[ "$(<"$HOME/saved")" == "$old" && ! -e "$HOME/removed" ]]
  grep -q 'Rollback healthy locally' "$HOME/result"
done

echo "Manual prepared release scenarios passed"
