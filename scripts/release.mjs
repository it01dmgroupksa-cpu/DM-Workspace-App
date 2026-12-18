#!/usr/bin/env node
/*
 * One command for a silent (EAS) app update, with the checks every publish needs (README: "Publishing an update"):
 *
 *   node scripts/release.mjs --platform android|ios --message "What changed" [--dry-run] [--skip-tests]
 *
 * Run it inside the checkout to publish. It starts git, node and eas-cli itself, without a shell, so it behaves the
 * same in PowerShell and Git Bash. It refuses to publish unless the checkout is clean, on the right branch, level
 * with GitHub, contains the live update for that platform (publishing from an older base has removed other
 * sessions' work from phones) and every commit in scripts/release-required-commits.json. Then it type-checks and
 * runs jest, raises src/release.json updateNumber, commits and pushes that, and publishes "#<n> <message>".
 */
import {spawnSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const lib = require('./release-lib.js');

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const APP_PACKAGE = 'DMWorkspaceApp';
const LIST_LIMIT = 4;
// Looked at only when the newest LIST_LIMIT updates hold none for this platform and runtime version.
const WIDE_LIST_LIMIT = 20;
const DEFAULT_METRO = "const {getDefaultConfig} = require('expo/metro-config');\n\nmodule.exports = getDefaultConfig(__dirname);";
const LOW_MEMORY_METRO = `const {getDefaultConfig} = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
config.maxWorkers = 1;
module.exports = config;
`;

class Stop extends Error {}

const say = (line = '') => console.log(line);
const step = (text) => say(`release: ${text}`);
const short = (sha) => String(sha || '').slice(0, 8);
const tail = (text, lines = 12) => String(text || '').trim().split(/\r?\n/).slice(-lines).join('\n');

function run(cmd, args, {cwd, capture = true, pipeStdout = false, env} = {}) {
  const result = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: env ? {...process.env, ...env} : process.env,
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : ['inherit', pipeStdout ? 'pipe' : 'inherit', 'inherit'],
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  if (result.error) throw new Stop(`Could not start ${path.basename(cmd)}: ${result.error.message}`);
  return result;
}

function gitIn(root) {
  const git = (...args) => {
    const r = run('git', args, {cwd: root});
    if (r.status !== 0) throw new Stop(`git ${args.join(' ')} failed:\n${tail(r.stderr || r.stdout)}`);
    return r.stdout.trim();
  };
  git.status = (...args) => run('git', args, {cwd: root}).status;
  return git;
}

// eas-cli through npm's own npx-cli.js, started with this node: no npx.cmd/npx.ps1 and no shell quoting, so
// PowerShell (which blocks npx.ps1) and Git Bash behave the same. Tests point DURAR_RELEASE_EAS_CLI at a stand-in.
function easCommand() {
  const standIn = process.env.DURAR_RELEASE_EAS_CLI;
  if (standIn) return {cmd: process.execPath, pre: [standIn]};
  // Next to this node first, then next to any npx on PATH (nvm and similar installs keep them apart).
  const dirs = [path.dirname(process.execPath), ...String(process.env.PATH || '').split(path.delimiter).filter(Boolean)];
  const npxCli = dirs
    .flatMap((dir) => [
      path.join(dir, 'node_modules', 'npm', 'bin', 'npx-cli.js'),
      path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npx-cli.js'),
    ])
    .find((file) => fs.existsSync(file));
  if (npxCli) return {cmd: process.execPath, pre: [npxCli, '--yes', 'eas-cli']};
  if (process.platform !== 'win32') return {cmd: 'npx', pre: ['--yes', 'eas-cli']};
  throw new Stop(
    "Could not find npm's npx-cli.js next to node.exe or on PATH. Reinstall Node.js with npm, or set DURAR_RELEASE_EAS_CLI to eas-cli's bin/run file.",
  );
}

function easJson(root, args) {
  const {cmd, pre} = easCommand();
  const r = run(cmd, [...pre, ...args], {cwd: root});
  if (r.status !== 0)
    throw new Stop(`eas-cli ${args[0]} failed (exit ${r.status}):\n${tail(r.stderr || r.stdout)}\nIs this PC logged in to Expo? Check with: npx.cmd eas-cli whoami`);
  const start = r.stdout.search(/[[{]/);
  try {
    if (start < 0) throw new Error('no JSON');
    return JSON.parse(r.stdout.slice(start));
  } catch {
    throw new Stop(`eas-cli ${args[0]} did not print JSON:\n${tail(r.stdout)}`);
  }
}

// What changed in the checkout since the release commit was made: a moved HEAD or any file change (untracked
// files count). Empty when the checkout is exactly the release commit.
function checkoutDrift(git, releaseCommit) {
  const problems = [];
  const head = git('rev-parse', 'HEAD');
  if (head !== releaseCommit) problems.push(`HEAD is now ${short(head)}, not the release commit ${short(releaseCommit)}`);
  const dirty = git('status', '--porcelain', '--untracked-files=all');
  if (dirty) problems.push(`files changed:\n${dirty.split('\n').slice(0, 10).join('\n')}`);
  return problems.join('; ');
}

// A linked worktree has a .git file; the repository's main checkout has a .git folder. Other sessions switch
// branches in the main (shared) checkout, which can happen while eas-cli bundles.
const isLinkedWorktree = (root) => {
  try {
    return fs.statSync(path.join(root, '.git')).isFile();
  } catch {
    return false;
  }
};

function syncState(git, branch) {
  const remote = `refs/remotes/origin/${branch}`;
  if (git.status('rev-parse', '--verify', '--quiet', remote) !== 0) return {remoteExists: false, ahead: 0, behind: 0};
  const [behind, ahead] = git('rev-list', '--left-right', '--count', `${remote}...HEAD`).split(/\s+/).map(Number);
  return {remoteExists: true, ahead, behind};
}

function fetchAndCheckSync(ctx) {
  const {git, platform, branch} = ctx;
  git('fetch', '--quiet', 'origin');
  const sync = syncState(git, branch);
  const problem = lib.syncProblem(platform, branch, sync);
  if (problem) throw new Stop(problem);
  return sync;
}

// The guard: the live update for this platform (and runtime version) must be in HEAD.
function liveGuard(ctx) {
  const {root, git, platform, runtime} = ctx;
  let picked = lib.pickLiveGroup(easJson(root, lib.listArgs(LIST_LIMIT)), platform, runtime);
  if (!picked || (runtime && !picked.sameRuntime)) {
    const wide = lib.pickLiveGroup(easJson(root, lib.listArgs(WIDE_LIST_LIMIT)), platform, runtime);
    if (wide && (!picked || wide.sameRuntime)) picked = wide;
  }
  if (!picked) throw new Stop(`No ${platform} update was found on the production branch. Publish the first one by hand.`);
  const live = lib.updateFromRows(easJson(root, lib.viewArgs(picked.group)), platform);
  if (!live || !live.commit)
    throw new Stop(`Could not read the git commit of the live ${platform} update ${picked.group}. Look at it by hand: npx.cmd eas-cli update:view ${picked.group} --json`);
  const status = git.status('merge-base', '--is-ancestor', live.commit, 'HEAD');
  if (status !== 0 && status !== 1)
    throw new Stop(`The live ${platform} update ${short(picked.group)} was published from ${short(live.commit)}, which is not in this clone even after git fetch (never pushed to GitHub?). Find that commit before publishing.`);
  if (status !== 0)
    throw new Stop(
      `The live ${platform} update ${short(picked.group)} ("${live.message}") was published from ${short(live.commit)}, which this checkout does not contain. ` +
        `Publishing now would remove that work from phones. Base your work on it (git branch -a --contains ${live.commit}) and try again.`,
    );
  return {...live, group: picked.group, runtimeVersion: picked.runtimeVersion, sameRuntime: picked.sameRuntime};
}

// A broken config file stops the release with its own message, not a stack trace.
function readOrStop(read) {
  try {
    return read();
  } catch (error) {
    throw new Stop(error.message);
  }
}

function checkRequiredCommits(git) {
  const file = path.join(SCRIPT_DIR, 'release-required-commits.json');
  const required = readOrStop(() => lib.parseRequiredCommits(fs.readFileSync(file, 'utf8')));
  for (const {sha, why} of required) {
    const status = git.status('merge-base', '--is-ancestor', sha, 'HEAD');
    if (status !== 0)
      throw new Stop(`HEAD does not contain ${sha}${why ? ` (${why})` : ''}, which every update must keep. Merge it in first.`);
  }
  return required;
}

function runTests(root) {
  const checks = [
    ['type check', 'node_modules/typescript/bin/tsc', ['-p', 'tsconfig.json', '--noEmit']],
    // One worker: this PC has little free memory. release-script.test.js tests this tool, not the app being
    // released, and takes minutes (it builds git repositories), so the release leaves it out.
    ['jest', 'node_modules/jest/bin/jest.js', ['--ci', '-w', '1', '--testPathIgnorePatterns', '/node_modules/', 'release-script\\.test\\.js']],
  ];
  for (const [label, file, args] of checks) {
    const bin = path.join(root, file);
    if (!fs.existsSync(bin)) throw new Stop(`${file} is missing: install dependencies (or link node_modules) first.`);
    step(`running the ${label}...`);
    const r = run(process.execPath, [bin, ...args], {cwd: root, capture: false});
    if (r.status !== 0) throw new Stop(`The ${label} failed. Fix it first (a known flaky jest test may pass on a second run).`);
  }
}

// Bundling with every CPU core runs this PC out of memory. main's metro.config.js reads DURAR_METRO_MAX_WORKERS;
// an older line (ios/*) whose metro.config.js is still the plain default gets the low-memory config for this one
// bundle, as the old publish scripts did, and its own file back afterwards.
function lowMemoryBundling(root) {
  const file = path.join(root, 'metro.config.js');
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  if (original === null || original.includes('DURAR_METRO_MAX_WORKERS')) return () => {};
  if (original.replace(/\r\n/g, '\n').trim() !== DEFAULT_METRO) {
    step('note: metro.config.js is customised here, so bundling uses every core (it may need more memory).');
    return () => {};
  }
  fs.writeFileSync(file, LOW_MEMORY_METRO);
  return () => fs.writeFileSync(file, original);
}

function publish(ctx, message) {
  const {root, git, platform} = ctx;
  const eas = easCommand();
  const distTracked = git('ls-files', '--', 'dist') !== '';
  const restoreMetro = lowMemoryBundling(root);
  let interrupted = false;
  const onInterrupt = () => {
    interrupted = true;
  };
  // Ctrl+C stops eas-cli; this process stays to put metro.config.js back and remove dist/.
  process.on('SIGINT', onInterrupt);
  let result;
  try {
    step(`publishing "${message}" for ${platform}...`);
    result = run(eas.cmd, [...eas.pre, ...lib.publishArgs(platform, message)], {
      cwd: root,
      capture: false,
      pipeStdout: true,
      env: {
        EAS_SKIP_AUTO_FINGERPRINT: '1',
        DURAR_METRO_MAX_WORKERS: process.env.DURAR_METRO_MAX_WORKERS || '1',
        NODE_OPTIONS: process.env.NODE_OPTIONS || '--max-old-space-size=3072',
      },
    });
  } finally {
    restoreMetro();
    if (!distTracked) fs.rmSync(path.join(root, 'dist'), {recursive: true, force: true});
    process.off('SIGINT', onInterrupt);
  }
  if (interrupted || result.status !== 0) return {ok: false, stdout: result.stdout};
  return {ok: true, stdout: result.stdout, update: lib.parsePublishOutput(result.stdout, platform)};
}

function main(argv) {
  const opts = lib.parseArgs(argv);
  if (opts.help) {
    say(lib.USAGE);
    return 0;
  }
  const {platform, message, dryRun, skipTests} = opts;

  const top = run('git', ['rev-parse', '--show-toplevel'], {cwd: process.cwd()});
  if (top.status !== 0) throw new Stop('Run this inside the app checkout you want to publish from.');
  const root = top.stdout.trim();
  const git = gitIn(root);
  let pkg = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    // checked below
  }
  if (pkg.name !== APP_PACKAGE || !fs.existsSync(path.join(root, 'app.json')))
    throw new Stop(`${root} is not the phone app (package.json name ${APP_PACKAGE}).`);

  const dirty = git('status', '--porcelain', '--untracked-files=all');
  if (dirty)
    throw new Stop(`The checkout has changes; a release publishes only committed work. Commit or remove them first:\n${dirty.split('\n').slice(0, 10).join('\n')}`);

  const branch = run('git', ['symbolic-ref', '--short', '-q', 'HEAD'], {cwd: root}).stdout.trim();
  const branchIssue = lib.branchProblem(platform, branch);
  if (branchIssue) throw new Stop(branchIssue);

  const runtime = lib.runtimeVersionFor(JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8')), platform);
  const ctx = {root, git, platform, branch, runtime};

  step(`fetching origin for ${branch}...`);
  const sync = fetchAndCheckSync(ctx);
  const required = checkRequiredCommits(git);
  step(`checking the live ${platform} update...`);
  let live = liveGuard(ctx);
  const head = git('rev-parse', 'HEAD');
  say(`  checkout   ${root} on ${branch} at ${short(head)}${sync.remoteExists ? '' : ` (new branch, not on GitHub yet)`}${sync.ahead ? ` (${sync.ahead} commit(s) to push)` : ''}`);
  say(`  live       ${platform} update ${short(live.group)} (runtime ${live.runtimeVersion ?? '?'}) from ${short(live.commit)}: "${live.message}"`);
  if (runtime && !live.sameRuntime) say(`  note       no live update for runtime ${runtime} yet; compared with the newest ${platform} update instead`);
  say(`  required   ${required.map((r) => r.sha).join(', ')} present`);
  if (!isLinkedWorktree(root))
    say(
      '  note       this is the repository\'s main checkout, where other sessions may switch branches. The release stops if the\n' +
        '             checkout changes before publishing, but cannot stop a switch while eas-cli bundles. A dedicated worktree\n' +
        '             (git worktree add) is safer.',
    );

  if (skipTests) step('skipping the type check and jest (--skip-tests).');
  else runTests(root);

  const releasePath = path.join(root, 'src', 'release.json');
  const releaseText = fs.existsSync(releasePath) ? fs.readFileSync(releasePath, 'utf8') : null;
  const current = readOrStop(() => lib.readReleaseJson(releaseText));
  // One more than src/release.json and the live update's own "#<n>".
  const numberAfter = (update) => lib.nextUpdateNumber(current.number, lib.updateNumberFromMessage(update.message));

  if (dryRun) {
    const n = numberAfter(live);
    step('dry run: every check passed. Nothing was committed, pushed or published. A real run would:');
    say(`  1. set src/release.json updateNumber to ${n}${releaseText == null ? ' (new file)' : ` (now ${current.number})`}`);
    say(`  2. commit "${lib.commitMessage(n, platform, message)}" and push it to origin/${branch}`);
    const args = lib.publishArgs(platform, lib.updateMessage(n, message));
    say(`  3. run eas-cli ${args.map((a) => (/\s/.test(a) ? `"${a}"` : a)).join(' ')}`);
    say('\nAnnouncement it would print:\n');
    say(lib.announcement(n, platform, message));
    return 0;
  }

  // Right before publishing (the tests took minutes): fetch and check everything that can change meanwhile.
  step('checking again right before publishing...');
  fetchAndCheckSync(ctx);
  live = liveGuard(ctx);
  const before = checkoutDrift(git, head);
  if (before) throw new Stop(`The checkout changed while the release ran (${before}). Nothing was committed or published. Start again.`);
  const n = numberAfter(live);
  const updateMessage = lib.updateMessage(n, message);
  const commitMessage = lib.commitMessage(n, platform, message);

  fs.mkdirSync(path.dirname(releasePath), {recursive: true});
  fs.writeFileSync(releasePath, lib.releaseJsonText(current.data, n));
  git('add', '--', 'src/release.json');
  const committed = run('git', ['commit', '--quiet', '-m', commitMessage], {cwd: root, capture: false});
  if (committed.status !== 0) {
    run('git', ['reset', '--quiet', '--', 'src/release.json'], {cwd: root});
    if (releaseText == null) fs.rmSync(releasePath, {force: true});
    else fs.writeFileSync(releasePath, releaseText);
    throw new Stop('git commit failed (see above). src/release.json is back as it was; nothing was published.');
  }
  const releaseCommit = git('rev-parse', 'HEAD');
  step(`pushing ${short(releaseCommit)} to origin/${branch}...`);
  // The live update's commit must be on GitHub, or the next release's guard cannot find it. The recorded sha is
  // pushed, not whatever HEAD is by then.
  const pushed = run('git', ['push', '--quiet', 'origin', `${releaseCommit}:refs/heads/${branch}`], {cwd: root, capture: false});
  if (pushed.status !== 0) {
    if (git('rev-parse', 'HEAD') === releaseCommit) {
      git('reset', '--quiet', '--keep', `${releaseCommit}~1`);
      throw new Stop(`git push failed (did someone push to ${branch} meanwhile?). The release commit was undone; nothing was published. Pull and run again.`);
    }
    throw new Stop(
      `git push failed, and HEAD moved away from the release commit ${short(releaseCommit)} meanwhile, so it was left alone. Nothing was published.`,
    );
  }

  // eas-cli bundles whatever is in the folder, for minutes. Publish only if the folder is still exactly the
  // release commit (another session may have switched the branch here during the push).
  const numberUsed = `The release commit ${short(releaseCommit)} (#${n}) is on origin/${branch}`;
  const drift = checkoutDrift(git, releaseCommit);
  if (drift)
    throw new Stop(
      `The checkout changed after the release commit was made (${drift}). ${numberUsed}, but nothing was published. ` +
        `Run the release again from a clean checkout (a dedicated worktree is safest); it publishes #${n + 1}.`,
    );

  const result = publish(ctx, updateMessage);
  // A change during bundling cannot be stopped from here; say so loudly, since the update may mix two versions.
  const driftDuring = checkoutDrift(git, releaseCommit);
  const driftWarning = driftDuring
    ? `WARNING: the checkout changed while eas-cli was bundling (${driftDuring}). If an update was published it may mix ` +
      `files from two versions: check it and publish again from a dedicated worktree.`
    : '';
  if (!result.ok) {
    if (result.stdout) say(tail(result.stdout, 25));
    if (driftWarning) say(driftWarning);
    throw new Stop(
      `eas update did not finish. ${numberUsed}, but no update was published. ` +
        `Check with: npx.cmd eas-cli update:list --branch production --limit 4 --non-interactive. Running the release again publishes #${n + 1}.`,
    );
  }
  const update = result.update;
  step(`published update #${n} for ${platform}.`);
  if (update) {
    say(`  update group  ${update.group}`);
    if (update.id) say(`  update id     ${update.id}`);
    if (update.commit && update.commit !== releaseCommit)
      say(`  WARNING: EAS recorded commit ${short(update.commit)}, not the release commit ${short(releaseCommit)}.`);
  } else {
    say('  Could not read the update group id from eas-cli; its output was:');
    say(tail(result.stdout, 25));
  }
  say(`  commit        ${releaseCommit} (on origin/${branch})`);
  if (driftWarning) say(`\n${driftWarning}`);
  say('\nAnnouncement (copy, edit if needed):\n');
  say(lib.announcement(n, platform, message));
  return 0;
}

try {
  process.exitCode = main(process.argv.slice(2));
} catch (error) {
  if (error instanceof lib.UsageError) {
    console.error(`release: ${error.message}\n\n${lib.USAGE}`);
    process.exitCode = 2;
  } else if (error instanceof Stop) {
    console.error(`release: STOP: ${error.message}`);
    process.exitCode = 1;
  } else {
    console.error(`release: failed: ${error && error.stack ? error.stack : error}`);
    process.exitCode = 1;
  }
}
