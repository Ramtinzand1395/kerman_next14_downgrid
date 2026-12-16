import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const windows = process.platform === "win32";
const bash = windows ? join(process.env.ProgramFiles || "C:/Program Files", "Git", "bin", "bash.exe") : "bash";

test("poll reports only validated releases, even with a legacy auto-deploy marker", {
  skip: windows && !existsSync(bash),
}, (t) => {
  const base = mkdtempSync(join(tmpdir(), "kermanatari-poll-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const bin = join(base, "bin");
  const state = join(base, "state");
  mkdirSync(bin);
  mkdirSync(state);
  writeFileSync(join(bin, "git"), `#!/bin/bash
case " $* " in
  *" fetch "*) exit 0 ;;
  *" merge-base "*) exit "$MOCK_ANCESTRY_EXIT" ;;
  *" rev-parse "*) printf '%s\\n' "$MOCK_SHA"; exit 0 ;;
  *) exit 11 ;;
esac
`, { mode: 0o755 });
  writeFileSync(join(bin, "flock"), "#!/bin/bash\nexit 0\n", { mode: 0o755 });
  const sha = "a".repeat(40);
  const script = join(process.cwd(), "scripts/poll-vps-release.sh").replaceAll("\\", "/");
  const run = (ancestryExit = 0) => spawnSync(bash, [
    "-c", 'export PATH="$PWD/bin:$PATH"; exec bash "$1"', "poll-test", script,
  ], {
    cwd: base, encoding: "utf8", env: {
      ...process.env, REPO_DIR: ".", DEPLOY_ROOT: ".", MOCK_SHA: sha, MOCK_ANCESTRY_EXIT: String(ancestryExit),
    },
  });
  const available = run();
  assert.equal(available.status, 0, available.stderr);
  assert.match(available.stdout, /auto-deploy disabled/);
  writeFileSync(join(state, "enable-auto-deploy"), "legacy");
  const disabled = run();
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.match(disabled.stdout, /auto-deploy disabled/);
  assert.deepEqual(readdirSync(state), ["enable-auto-deploy", "poll.lock"]);
  assert.equal(run(1).status, 1);
  writeFileSync(join(state, "deployed"), sha);
  assert.match(run().stdout, /No new validated release/);
});
