/** @jest-environment node */
// Runs scripts/release.mjs end to end against throwaway git repositories, with a stand-in for eas-cli
// (DURAR_RELEASE_EAS_CLI), so every guard and the publish path are exercised without Expo. The script runs from a
// tools folder outside the repository, the way an ios/* checkout runs main's copy.
const {execFileSync, spawnSync} = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

jest.setTimeout(180000);

const SCRIPTS = path.join(__dirname, '..', 'scripts');
const DEFAULT_METRO = "const {getDefaultConfig} = require('expo/metro-config');\n\nmodule.exports = getDefaultConfig(__dirname);\n";
const GROUP_NEW = '11111111-2222-4333-8444-555555555555';

// The stand-in eas-cli: answers update:list/update:view from a state file, logs every call, and "publishes"
// by printing what eas update --json prints (and leaving a dist/ folder, as the real one does).
const FAKE_EAS = `
const fs = require('fs');
const {execFileSync} = require('child_process');
const state = JSON.parse(fs.readFileSync(process.env.FAKE_EAS_STATE, 'utf8'));
const args = process.argv.slice(2);
const metro = fs.existsSync('metro.config.js') ? fs.readFileSync('metro.config.js', 'utf8') : null;
fs.appendFileSync(process.env.FAKE_EAS_LOG, JSON.stringify({
  args,
  metro,
  env: {
    EAS_SKIP_AUTO_FINGERPRINT: process.env.EAS_SKIP_AUTO_FINGERPRINT,
    DURAR_METRO_MAX_WORKERS: process.env.DURAR_METRO_MAX_WORKERS,
  },
}) + '\\n');
const print = (value) => process.stdout.write(JSON.stringify(value, null, 2) + '\\n');
if (args[0] === 'update:list') print({name: 'production', currentPage: state.list});
else if (args[0] === 'update:view') print(state.views[args[1]] || []);
else if (args[0] === 'update') {
  if (state.publishFails) { process.stderr.write('upload failed\\n'); process.exit(1); }
  fs.mkdirSync('dist', {recursive: true});
  fs.writeFileSync('dist/bundle.js', 'x');
  // Another session changing the checkout while eas-cli bundles.
  if (state.intrudeDuringPublish) fs.writeFileSync('intruder.txt', 'x');
  const platform = args[args.indexOf('--platform') + 1];
  const message = args[args.indexOf('--message') + 1];
  const head = execFileSync('git', ['rev-parse', 'HEAD']).toString().trim();
  print([{id: 'update-1', group: '${GROUP_NEW}', platform, gitCommitHash: head, message, runtimeVersion: '2'}]);
} else { process.stderr.write('unexpected ' + args.join(' ')); process.exit(3); }
`;

let tmp;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'durar-release-'));
});
afterEach(() => {
  fs.rmSync(tmp, {recursive: true, force: true});
});

const cleanEnv = () => {
  const env = {...process.env};
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return env;
};
const git = (cwd, ...args) => execFileSync('git', args, {cwd, env: cleanEnv(), encoding: 'utf8'}).trim();
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, text);
};
const identity = (repo, name) => {
  git(repo, 'config', 'user.name', name);
  git(repo, 'config', 'user.email', 'release-test@example.invalid');
  git(repo, 'config', 'core.autocrlf', 'false');
};

// origin.git (bare) and a clone "work" on main whose one commit is what the live updates were published from;
// the release scripts sit in tools/ with a required-commits list naming that commit.
function setup() {
  const origin = path.join(tmp, 'origin.git');
  const work = path.join(tmp, 'work');
  const tools = path.join(tmp, 'tools');
  git(tmp, 'init', '--quiet', '--bare', '--initial-branch=main', origin);
  git(tmp, 'init', '--quiet', '--initial-branch=main', work);
  identity(work, 'Release Test');
  git(work, 'remote', 'add', 'origin', origin);
  write(path.join(work, 'package.json'), '{"name": "DMWorkspaceApp"}\n');
  write(path.join(work, 'app.json'), '{"runtimeVersion": "2", "ios": {"runtimeVersion": "3"}}\n');
  write(path.join(work, 'metro.config.js'), DEFAULT_METRO);
  git(work, 'add', '-A');
  git(work, 'commit', '--quiet', '-m', 'base');
  git(work, 'push', '--quiet', '-u', 'origin', 'main');
  const base = git(work, 'rev-parse', 'HEAD');

  fs.mkdirSync(tools);
  for (const file of ['release.mjs', 'release-lib.js']) fs.copyFileSync(path.join(SCRIPTS, file), path.join(tools, file));
  write(path.join(tmp, 'fake-eas.js'), FAKE_EAS);
  const ctx = {origin, work, tools, base, stateFile: path.join(tmp, 'eas-state.json'), log: path.join(tmp, 'eas-log.jsonl')};
  requireCommits(ctx, base);
  ctx.state = {
    list: [
      {message: '"#4 Older (iPhone)"', runtimeVersion: '2', group: 'g-ios', platforms: 'ios'},
      {message: '"#4 Older"', runtimeVersion: '2', group: 'g-android', platforms: 'android'},
    ],
    views: {
      'g-ios': [{id: 'u-ios', group: 'g-ios', platform: 'ios', gitCommitHash: base, message: '#4 Older (iPhone)', runtimeVersion: '2'}],
      'g-android': [{id: 'u-and', group: 'g-android', platform: 'android', gitCommitHash: base, message: '#4 Older', runtimeVersion: '2'}],
    },
  };
  saveState(ctx);
  return ctx;
}
const saveState = (ctx) => fs.writeFileSync(ctx.stateFile, JSON.stringify(ctx.state));
const requireCommits = (ctx, sha) =>
  write(path.join(ctx.tools, 'release-required-commits.json'), JSON.stringify({commits: [{sha, why: 'test'}]}));
const setLiveCommit = (ctx, platform, sha) => {
  ctx.state.views[`g-${platform}`][0].gitCommitHash = sha;
  saveState(ctx);
};

function release(ctx, args, cwd = ctx.work) {
  const r = spawnSync(process.execPath, [path.join(ctx.tools, 'release.mjs'), ...args], {
    cwd,
    encoding: 'utf8',
    env: {...cleanEnv(), DURAR_RELEASE_EAS_CLI: path.join(tmp, 'fake-eas.js'), FAKE_EAS_STATE: ctx.stateFile, FAKE_EAS_LOG: ctx.log},
  });
  return {status: r.status, out: `${r.stdout}\n${r.stderr}`};
}
const DRY = ['--platform', 'android', '--message', 'x', '--dry-run', '--skip-tests'];
const easCalls = (ctx) =>
  fs.existsSync(ctx.log) ? fs.readFileSync(ctx.log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
const published = (ctx) => easCalls(ctx).filter((call) => call.args[0] === 'update');

describe('scripts/release.mjs', () => {
  test('usage errors exit 2 with the usage text before touching git', () => {
    const r = spawnSync(process.execPath, [path.join(SCRIPTS, 'release.mjs'), '--platform', 'android'], {cwd: tmp, encoding: 'utf8'});
    expect(r.status).toBe(2);
    expect(r.stderr).toMatch(/--message is required[\s\S]*Usage: node scripts\/release.mjs/);
  });

  test('a dry run checks everything and changes nothing', () => {
    const ctx = setup();
    const r = release(ctx, ['--platform', 'android', '--message', 'Status pill fix', '--dry-run', '--skip-tests']);
    expect(r.out).toMatch(/dry run: every check passed/);
    expect(r.out).toMatch(/updateNumber to 5 \(new file\)/);
    expect(r.out).toMatch(/"#5 Status pill fix"/);
    expect(r.out).toMatch(/Durar app update #5 \(Android\): Status pill fix/);
    expect(r.out).toMatch(/note {7}this is the repository's main checkout/);
    expect(r.status).toBe(0);
    expect(git(ctx.work, 'rev-parse', 'HEAD')).toBe(ctx.base);
    expect(git(ctx.work, 'status', '--porcelain')).toBe('');
    expect(published(ctx)).toEqual([]);
  });

  test('refuses when the live update or a required commit is missing from HEAD', () => {
    const ctx = setup();
    // A live update published from a side branch that main never got.
    git(ctx.work, 'checkout', '--quiet', '-b', 'side');
    write(path.join(ctx.work, 'side.txt'), 'x');
    git(ctx.work, 'add', '-A');
    git(ctx.work, 'commit', '--quiet', '-m', 'side');
    git(ctx.work, 'push', '--quiet', 'origin', 'side');
    const side = git(ctx.work, 'rev-parse', 'HEAD');
    git(ctx.work, 'checkout', '--quiet', 'main');

    setLiveCommit(ctx, 'android', side);
    let r = release(ctx, DRY);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/STOP: The live android update g-androi \("#4 Older"\) was published from .* which this checkout does not contain/);

    setLiveCommit(ctx, 'android', 'c'.repeat(40));
    r = release(ctx, DRY);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/not in this clone even after git fetch/);

    setLiveCommit(ctx, 'android', ctx.base);
    requireCommits(ctx, side);
    r = release(ctx, DRY);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(new RegExp(`HEAD does not contain ${side} \\(test\\)`));
    expect(published(ctx)).toEqual([]);
  });

  test('refuses a dirty tree, the wrong branch and a main that is behind GitHub', () => {
    const ctx = setup();
    write(path.join(ctx.work, 'stray.txt'), 'x');
    expect(release(ctx, DRY).out).toMatch(/STOP: The checkout has changes[\s\S]*stray.txt/);
    fs.rmSync(path.join(ctx.work, 'stray.txt'));

    expect(release(ctx, ['--platform', 'ios', '--message', 'x', '--dry-run', '--skip-tests']).out).toMatch(/iOS updates publish from an ios\/\* branch/);
    git(ctx.work, 'checkout', '--quiet', '-b', 'feature/x');
    expect(release(ctx, DRY).out).toMatch(/Android updates publish from main/);
    git(ctx.work, 'checkout', '--quiet', 'main');

    // Someone else merged to main meanwhile.
    const other = path.join(tmp, 'other');
    git(tmp, 'clone', '--quiet', ctx.origin, other);
    identity(other, 'Other');
    write(path.join(other, 'more.txt'), 'x');
    git(other, 'add', '-A');
    git(other, 'commit', '--quiet', '-m', 'more');
    git(other, 'push', '--quiet', 'origin', 'main');
    expect(release(ctx, DRY).out).toMatch(/main is 1 commit\(s\) behind origin\/main/);
    expect(published(ctx)).toEqual([]);
  });

  test('publishes Android: bumps, commits and pushes the number, then publishes "#<n> message"', () => {
    const ctx = setup();
    write(path.join(ctx.work, 'src', 'release.json'), '{\n  "updateNumber": 1\n}\n');
    git(ctx.work, 'add', '-A');
    git(ctx.work, 'commit', '--quiet', '-m', 'number file');
    git(ctx.work, 'push', '--quiet', 'origin', 'main');
    const r = release(ctx, ['--platform', 'android', '--message', 'Status pill fix', '--skip-tests']);
    expect(r.out).toMatch(/published update #5 for android/);
    expect(r.status).toBe(0);
    expect(r.out).toContain(`update group  ${GROUP_NEW}`);
    expect(r.out).toMatch(/Durar app update #5 \(Android\): Status pill fix/);

    expect(JSON.parse(fs.readFileSync(path.join(ctx.work, 'src', 'release.json'), 'utf8'))).toEqual({updateNumber: 5});
    expect(git(ctx.work, 'log', '-1', '--format=%s')).toBe('Release #5 (Android): Status pill fix');
    // The release commit is on GitHub (origin), so the next release's guard can find it.
    expect(git(ctx.origin, 'rev-parse', 'main')).toBe(git(ctx.work, 'rev-parse', 'HEAD'));

    const calls = published(ctx);
    expect(calls).toHaveLength(1);
    expect(calls[0].args).toEqual([
      'update', '--channel', 'production', '--environment', 'production', '--platform', 'android',
      '--message', '#5 Status pill fix', '--non-interactive', '--json',
    ]);
    expect(calls[0].env).toEqual({EAS_SKIP_AUTO_FINGERPRINT: '1', DURAR_METRO_MAX_WORKERS: '1'});
    // The guard ran again right before publishing.
    expect(easCalls(ctx).filter((call) => call.args[0] === 'update:view')).toHaveLength(2);
    expect(fs.existsSync(path.join(ctx.work, 'dist'))).toBe(false);
    expect(git(ctx.work, 'status', '--porcelain')).toBe('');
  });

  test('publishes iOS from a new ios/* branch in a worktree with the low-memory bundler config, then puts it back', () => {
    const ctx = setup();
    // The recommended way: a dedicated worktree, which other sessions do not switch.
    const wt = path.join(tmp, 'ios-worktree');
    git(ctx.work, 'worktree', 'add', '--quiet', '-b', 'ios/next', wt);
    write(path.join(wt, 'feature.txt'), 'x');
    git(wt, 'add', '-A');
    git(wt, 'commit', '--quiet', '-m', 'feature');
    const r = release(ctx, ['--platform', 'ios', '--message', 'Calls', '--skip-tests'], wt);
    expect(r.out).toMatch(/published update #5 for ios/);
    expect(r.status).toBe(0);
    expect(r.out).not.toMatch(/main checkout/);
    expect(git(ctx.origin, 'rev-parse', 'ios/next')).toBe(git(wt, 'rev-parse', 'HEAD'));
    expect(git(wt, 'log', '-1', '--format=%s')).toBe('Release #5 (iPhone): Calls');
    const [call] = published(ctx);
    expect(call.args).toContain('ios');
    expect(call.metro).toMatch(/config\.maxWorkers = 1;/);
    expect(fs.readFileSync(path.join(wt, 'metro.config.js'), 'utf8')).toBe(DEFAULT_METRO);
    expect(git(wt, 'status', '--porcelain')).toBe('');
    // The main checkout was not touched.
    expect(git(ctx.work, 'rev-parse', 'HEAD')).toBe(ctx.base);
  });

  test('publishes only from the release commit: a change before eas-cli stops it, a change during bundling is reported', () => {
    const ctx = setup();
    // Another session changes the checkout while the release commit is being pushed.
    const hook = path.join(ctx.work, '.git', 'hooks', 'pre-push');
    write(hook, '#!/bin/sh\necho x > intruder.txt\nexit 0\n');
    fs.chmodSync(hook, 0o755);
    let r = release(ctx, ['--platform', 'android', '--message', 'x', '--skip-tests']);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/STOP: The checkout changed after the release commit was made[\s\S]*intruder\.txt[\s\S]*#5\) is on origin\/main, but nothing was published[\s\S]*publishes #6/);
    expect(published(ctx)).toEqual([]);
    const releaseCommit = git(ctx.work, 'rev-parse', 'HEAD');
    expect(git(ctx.origin, 'rev-parse', 'main')).toBe(releaseCommit);

    fs.rmSync(hook);
    fs.rmSync(path.join(ctx.work, 'intruder.txt'));
    ctx.state.intrudeDuringPublish = true;
    saveState(ctx);
    r = release(ctx, ['--platform', 'android', '--message', 'y', '--skip-tests']);
    expect(r.out).toMatch(/published update #6 for android/);
    expect(r.out).toMatch(/WARNING: the checkout changed while eas-cli was bundling[\s\S]*intruder\.txt[\s\S]*publish again from a dedicated worktree/);
    expect(r.status).toBe(0);
    expect(published(ctx)).toHaveLength(1);
  });

  test('a rejected push undoes the release commit and publishes nothing', () => {
    const ctx = setup();
    write(path.join(ctx.origin, 'hooks', 'pre-receive'), '#!/bin/sh\necho "push refused" >&2\nexit 1\n');
    fs.chmodSync(path.join(ctx.origin, 'hooks', 'pre-receive'), 0o755);
    const r = release(ctx, ['--platform', 'android', '--message', 'x', '--skip-tests']);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/git push failed[\s\S]*nothing was published/);
    expect(git(ctx.work, 'rev-parse', 'HEAD')).toBe(ctx.base);
    expect(fs.existsSync(path.join(ctx.work, 'src', 'release.json'))).toBe(false);
    expect(git(ctx.work, 'status', '--porcelain')).toBe('');
    expect(published(ctx)).toEqual([]);
  });

  test('a failed publish says the number is used and cleans up', () => {
    const ctx = setup();
    ctx.state.publishFails = true;
    saveState(ctx);
    const r = release(ctx, ['--platform', 'android', '--message', 'x', '--skip-tests']);
    expect(r.status).toBe(1);
    expect(r.out).toMatch(/is on origin\/main, but no update was published[\s\S]*publishes #6/);
    expect(git(ctx.work, 'status', '--porcelain')).toBe('');
  });
});
