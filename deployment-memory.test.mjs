import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
const require = createRequire(import.meta.url);
const yaml = require('js-yaml');
function config(sha = '') {
  return spawnSync(process.execPath, ['-e', 'console.log(JSON.stringify(require("./next.config.js")))'], {
    cwd: new URL('.', import.meta.url),
    env: { ...process.env, NEXT_DEPLOY_VALIDATED_SHA: sha }, encoding: 'utf8',
  });
}
test('normal builds enforce types; resource-constrained deployment requires an exact source SHA', () => {
  const normal = config();
  assert.equal(normal.status, 0);
  assert.equal(JSON.parse(normal.stdout).typescript.ignoreBuildErrors, false);
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const deployment = config(sha);
  assert.equal(deployment.status, 0);
  assert.equal(JSON.parse(deployment.stdout).typescript.ignoreBuildErrors, true);
  assert.equal(JSON.parse(deployment.stdout).experimental.cpus, 1);
  const mismatch = config('0'.repeat(40));
  assert.notEqual(mismatch.status, 0);
  assert.match(mismatch.stderr, /validation SHA does not match/);
});
test('CI publishes a validated main commit and VPS polls outbound without automatic rollout by default', () => {
  const deploy = yaml.load(readFileSync(new URL('./.github/workflows/deploy.yml', import.meta.url), 'utf8'));
  const validate = yaml.load(readFileSync(new URL('./.github/workflows/validate.yml', import.meta.url), 'utf8'));
  const publisher = yaml.load(readFileSync(new URL('./.github/workflows/publish-vps-release.yml', import.meta.url), 'utf8'));
  assert.equal(deploy.jobs.validate.uses, './.github/workflows/validate.yml');
  assert.equal(deploy.jobs['request-publish'].needs, 'validate');
  assert.deepEqual(deploy.jobs['request-publish'].permissions, { actions: 'write' });
  assert.match(deploy.jobs['request-publish'].steps[0].run, /--ref vps-publisher-control/);
  assert.equal(publisher.jobs.verify.if, "github.ref == 'refs/heads/vps-publisher-control'");
  assert.equal(publisher.jobs.publish.needs, 'verify');
  assert.equal(publisher.jobs.publish.environment, 'vps-release-publisher');
  assert.deepEqual(publisher.permissions, {});
  assert.equal(publisher.jobs.publish.steps[0].with['permission-contents'], 'write');
  assert.ok('workflow_call' in validate.on);
  for (const command of ['npm test', 'npx tsc --noEmit', 'npm run build']) {
    assert.ok(validate.jobs.validate.steps.some(step => step.run === command));
  }
  const publish = publisher.jobs.publish.steps.map(step => step.run || '').join('\n');
  assert.match(publish, /refs\/heads\/vps-release/);
  assert.match(publish, /VALIDATED_SHA/);
  assert.doesNotMatch(publish, /ssh -o BatchMode/);
  assert.equal(deploy.jobs.validate.if, "github.ref == 'refs/heads/main'");
  assert.deepEqual(deploy.on.push.branches, ['main']);
  assert.equal(publisher.jobs.publish.concurrency['cancel-in-progress'], false);
  const poll = readFileSync(new URL('./scripts/poll-vps-release.sh', import.meta.url), 'utf8');
  const release = readFileSync(new URL('./scripts/deploy-vps.sh', import.meta.url), 'utf8');
  const backup = readFileSync(new URL('./scripts/backup-vps.sh', import.meta.url), 'utf8');
  assert.match(poll, /HostName=ssh.github.com -p 443/);
  assert.match(poll, /enable-auto-deploy/);
  assert.match(poll, /deployer="\$SHA"/);
  assert.match(poll, /git show "\$deployer:scripts\/deploy-vps\.sh"/);
  assert.match(release, /git worktree add --detach/);
  assert.match(release, /refs\/remotes\/origin\/vps-release/);
  assert.match(release, /NEXT_DEPLOY_VALIDATED_SHA="\$SHA" npm run build/);
  assert.match(release, /git show "\$SHA:scripts\/backup-vps\.sh"/);
  assert.match(release, /restart_at "\$OLD"/);
  assert.ok(release.indexOf('predeploy') < release.indexOf('npm ci --no-audit --no-fund'));
  assert.match(backup, /mongorestore --config/);
  assert.match(backup, /--dryRun/);
  assert.doesNotMatch(backup, /gzip -t/);
});

test('publisher rejects an untrusted workflow, altered definitions, and failed validation', {
  skip: process.platform === 'win32' || spawnSync('jq', ['--version']).status !== 0,
}, (t) => {
  const bin = mkdtempSync(join(tmpdir(), 'kerman-publisher-check-'));
  t.after(() => rmSync(bin, { recursive: true, force: true }));
  writeFileSync(join(bin, 'gh'), `#!/usr/bin/env node
const endpoint = process.argv[3];
const scenario = process.env.SCENARIO;
const candidate = 'a'.repeat(40);
const repo = process.env.GITHUB_REPOSITORY;
if (endpoint.endsWith('/deploy.yml')) console.log(81);
else if (endpoint.endsWith('/attempts/1/jobs?per_page=100')) console.log(JSON.stringify({ jobs: [{
  name: 'validate / validate', head_sha: candidate, status: 'completed',
  conclusion: scenario === 'failed' ? 'failure' : 'success',
}] }));
else if (endpoint.endsWith('/attempts/1')) console.log(JSON.stringify({
  workflow_id: scenario === 'wrong-workflow' ? 82 : 81,
  path: '.github/workflows/deploy.yml', event: 'push',
  head_branch: scenario === 'feature' ? 'feature' : 'main',
  head_repository: { full_name: repo }, head_sha: candidate,
}));
else if (endpoint.endsWith('/ref/heads/main')) console.log(scenario === 'stale' ? 'c'.repeat(40) : candidate);
else if (endpoint.includes('/contents/.github/workflows?ref=')) console.log(JSON.stringify(
  ['deploy.yml', 'validate.yml', 'publish-vps-release.yml'].map(name => ({
    name, sha: scenario === 'modified' && name === 'validate.yml' && endpoint.endsWith(candidate) ? 'changed' : name,
  })),
));
else process.exit(2);
`, { mode: 0o755 });
  const verify = (scenario) => spawnSync('bash', ['scripts/check-vps-publisher-run.sh'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, SCENARIO: scenario,
      VALIDATION_RUN_ID: '99', VALIDATION_ATTEMPT: '1', GITHUB_REPOSITORY: 'owner/store', GITHUB_SHA: 'b'.repeat(40) },
  });
  const valid = verify('valid');
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(valid.stdout.trim(), 'a'.repeat(40));
  const stale = verify('stale');
  assert.equal(stale.status, 0, stale.stderr);
  assert.equal(stale.stdout, '');
  for (const scenario of ['wrong-workflow', 'feature', 'modified', 'failed']) {
    const invalid = verify(scenario);
    assert.notEqual(invalid.status, 0, scenario);
    assert.equal(invalid.stdout, '');
  }
});
