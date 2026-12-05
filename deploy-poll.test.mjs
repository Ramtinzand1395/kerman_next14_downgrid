import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const first = "a".repeat(40);
const second = "b".repeat(40);
const windows = process.platform === "win32";
const bash = windows ? join(process.env.ProgramFiles || "C:/Program Files", "Git", "bin", "bash.exe") : "bash";

test("poll: main ancestry, failed release lockout, and a new SHA", {
  skip: windows && !existsSync(bash),
}, (t) => {
  const base = mkdtempSync(join(tmpdir(), "kermanatari-poll-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const repo = join(base, "repo");
  const root = join(base, "deploy");
  const bin = join(base, "bin");
  mkdirSync(repo);
  mkdirSync(join(root, "state"), { recursive: true });
  mkdirSync(bin);
  const git = join(bin, "git");
  writeFileSync(git, `#!/bin/bash
case " $* " in
  *" fetch "*) exit 0 ;;
  *" merge-base "*) exit "$MOCK_ANCESTRY_EXIT" ;;
  *" rev-parse "*) printf '%s\\n' "$MOCK_SHA"; exit 0 ;;
  *" show "*)
    if [[ -n "$MOCK_POLICY" && "$2" != "$MOCK_POLICY:scripts/deploy-vps.sh" ]]; then exit 13; fi
    printf '#!/bin/bash\\nexit %s\\n' "$MOCK_DEPLOY_EXIT"; exit 0 ;;
esac
echo "unexpected git command: $*" >&2
exit 11
`, { mode: 0o755 });
  const state = join(root, "state");
  const script = join(process.cwd(), "scripts/poll-vps-release.sh");
  writeFileSync(join(bin, "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  const shellPath = (path) => path.replaceAll("\\", "/");
  const run = (sha, exitCode = 42, ancestryExit = 0, policy = "") => spawnSync(bash, [
    "-c", 'export PATH="$(cd -- "$MOCK_BIN" && pwd):$PATH"; exec bash "$1"', "poll-test", shellPath(script),
  ], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      MOCK_BIN: shellPath(bin),
      REPO_DIR: shellPath(repo),
      DEPLOY_ROOT: shellPath(root),
      MOCK_SHA: sha,
      MOCK_DEPLOY_EXIT: String(exitCode),
      MOCK_ANCESTRY_EXIT: String(ancestryExit),
      MOCK_POLICY: policy,
    },
  });

  const disabled = run(first);
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.match(disabled.stdout, /auto-deploy disabled/);

  writeFileSync(join(state, "enable-auto-deploy"), "");
  const foreign = run(first, 0, 1);
  assert.equal(foreign.status, 1, foreign.stderr);
  assert.match(foreign.stderr, /not from main/);
  const failed = run(first);
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /repeat attempts blocked/);
  assert.equal(readFileSync(join(state, `failed-auto-deploy-${first}`), "utf8").trim(), first);

  const blocked = run(first, 0);
  assert.equal(blocked.status, 0);
  assert.match(blocked.stderr, /previously failed release/);

  const busy = run(second, 75);
  assert.equal(busy.status, 0, busy.stderr);
  assert.equal(existsSync(join(state, `failed-auto-deploy-${second}`)), false);

  const newer = run(second, 0);
  assert.equal(newer.status, 0, newer.stderr);
  assert.equal(existsSync(join(state, `failed-auto-deploy-${second}`)), false);
  assert.equal(existsSync(join(state, `failed-auto-deploy-${first}`)), true);

  writeFileSync(join(state, "enable-auto-deploy"), `/private/record\n${first}\n`);
  const compatible = run(second, 0, 0, first);
  assert.equal(compatible.status, 0, compatible.stderr);
  writeFileSync(join(state, "enable-auto-deploy"), "/private/record\ninvalid-policy\n");
  assert.equal(run(second, 0).status, 1);
  assert.equal(existsSync(join(state, `failed-auto-deploy-${second}`)), false);
});
