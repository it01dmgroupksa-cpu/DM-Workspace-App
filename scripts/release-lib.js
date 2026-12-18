'use strict';
/*
 * Pure helpers for scripts/release.mjs (the one-command silent app update). They take plain values and
 * return plain values, so jest can test them; release.mjs runs git and eas-cli around them.
 */

const PLATFORMS = ['android', 'ios'];
const LABEL = {android: 'Android', ios: 'iPhone'};
const MAX_MESSAGE = 300;

const USAGE = `Usage: node scripts/release.mjs --platform android|ios --message "What changed" [--dry-run] [--skip-tests]

  --platform    android publishes from main; ios from an ios/* branch (iPhones run an older native build).
  --message     One line saying what changed. The update number is added in front: "#14 What changed".
  --dry-run     Run every check and show what would happen. Nothing is committed, pushed or published.
  --skip-tests  Skip the type check and jest (only when they already passed on this exact commit).

Run it inside the checkout to publish: it works on the git repository of the current folder. An ios/* branch has
no copy of this script, so from the iOS worktree run main's copy by its path:
  node <main checkout>/scripts/release.mjs --platform ios --message "What changed"`;

class UsageError extends Error {}

function parseArgs(argv) {
  const out = {platform: '', message: '', dryRun: false, skipTests: false, help: false};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const eq = arg.indexOf('=');
    const name = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    const inline = arg.startsWith('--') && eq > 0 ? arg.slice(eq + 1) : null;
    const value = () => {
      if (inline !== null) return inline;
      const next = argv[++i];
      if (next === undefined || next.startsWith('--')) throw new UsageError(`${name} needs a value.`);
      return next;
    };
    switch (name) {
      case '--platform':
      case '-p':
        out.platform = value().trim().toLowerCase();
        break;
      case '--message':
      case '-m':
        out.message = value();
        break;
      case '--dry-run':
        out.dryRun = true;
        break;
      case '--skip-tests':
        out.skipTests = true;
        break;
      case '--help':
      case '-h':
        out.help = true;
        break;
      default:
        throw new UsageError(`Unknown option ${arg}.`);
    }
  }
  if (out.help) return out;
  if (!PLATFORMS.includes(out.platform)) throw new UsageError('--platform must be android or ios.');
  out.message = out.message.replace(/\s+/g, ' ').trim();
  if (!out.message) throw new UsageError('--message is required: one line saying what changed.');
  if (out.message.length > MAX_MESSAGE) throw new UsageError(`--message is longer than ${MAX_MESSAGE} characters.`);
  if (/^#\d+/.test(out.message)) throw new UsageError('Leave the number out of --message: the release adds "#<n> " itself.');
  return out;
}

// Android phones get updates from main. iPhones still run an older native build, so their updates come from an
// ios/* branch based on the live iOS update, never from main (until the new App Store build is out). Once the
// runtime 3 iOS build from main is in the App Store, its updates publish from main too: allow that here then.
function branchProblem(platform, branch) {
  if (!branch) return 'HEAD is detached. Check out main (android) or an ios/* branch (ios) first.';
  if (platform === 'android' && branch !== 'main')
    return `Android updates publish from main; this checkout is on ${branch}.`;
  if (platform === 'ios' && !branch.startsWith('ios/'))
    return `iOS updates publish from an ios/* branch (iPhones run an older native build); this checkout is on ${branch}.`;
  return null;
}

// After git fetch: the branch must hold everything on GitHub. main must also hold nothing more, because work
// reaches main through pull requests; a new or extended ios/* branch is pushed by the release itself.
function syncProblem(platform, branch, {remoteExists, ahead, behind}) {
  if (!remoteExists) return platform === 'android' ? 'origin/main is missing after git fetch.' : null;
  if (behind > 0) return `${branch} is ${behind} commit(s) behind origin/${branch}. Run git pull --ff-only first.`;
  if (platform === 'android' && ahead > 0)
    return `main has ${ahead} commit(s) that are not on GitHub. Merge them through a pull request first; a release publishes only what is on origin/main.`;
  return null;
}

// scripts/release-required-commits.json: commits every update must contain, with the reason.
function parseRequiredCommits(text) {
  const data = JSON.parse(text);
  const list = Array.isArray(data) ? data : data && data.commits;
  if (!Array.isArray(list)) throw new Error('release-required-commits.json must hold {"commits": [...]}.');
  return list.map((item) => {
    const entry = typeof item === 'string' ? {sha: item, why: ''} : item || {};
    const sha = String(entry.sha || '').trim().toLowerCase();
    if (!/^[0-9a-f]{7,40}$/.test(sha)) throw new Error(`release-required-commits.json: "${entry.sha}" is not a commit id.`);
    return {sha, why: String(entry.why || '').trim()};
  });
}

// The runtime version phones of this platform run, from app.json (a plain string only; a policy object is null).
function runtimeVersionFor(appJson, platform) {
  const config = (appJson && (appJson.expo || appJson)) || {};
  const value = (config[platform] && config[platform].runtimeVersion) ?? config.runtimeVersion;
  return typeof value === 'string' || typeof value === 'number' ? String(value) : null;
}

const platformsOf = (row) =>
  String((row && row.platforms) || (row && row.platform) || '')
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);

// The live update group for this platform in eas-cli update:list --json output (newest first). Phones only get
// updates for their own runtime version, so the newest group with the same runtime is the one to protect; when
// the list has none for this runtime, the newest group for the platform is used (the stricter check).
function pickLiveGroup(listJson, platform, runtime) {
  const rows = Array.isArray(listJson) ? listJson : (listJson && listJson.currentPage) || [];
  const mine = rows.filter((row) => row && row.group && platformsOf(row).includes(platform));
  const same = runtime ? mine.find((row) => String(row.runtimeVersion) === runtime) : undefined;
  const row = same || mine[0];
  if (!row) return null;
  return {group: row.group, runtimeVersion: row.runtimeVersion == null ? null : String(row.runtimeVersion), sameRuntime: !!same};
}

// This platform's update in eas-cli update:view <group> --json (also the shape eas update --json prints).
function updateFromRows(rows, platform) {
  const list = Array.isArray(rows) ? rows : rows ? [rows] : [];
  const row = list.find((r) => r && r.platform === platform);
  if (!row) return null;
  return {
    id: row.id || null,
    group: row.group || null,
    commit: typeof row.gitCommitHash === 'string' && /^[0-9a-f]{40}$/i.test(row.gitCommitHash) ? row.gitCommitHash.toLowerCase() : null,
    message: String(row.message || ''),
    runtimeVersion: row.runtimeVersion == null ? null : String(row.runtimeVersion),
  };
}

// "#14 What changed" (update:list wraps messages in quotes, so a leading quote is allowed).
function updateNumberFromMessage(message) {
  const m = /^\s*"?#(\d{1,7})\b/.exec(String(message || ''));
  return m ? Number(m[1]) : null;
}

// src/release.json: {"updateNumber": n}. Missing file: null (the release creates it). A broken file stops the
// release rather than guessing a number.
function readReleaseJson(text) {
  if (text == null) return {data: {}, number: null};
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('src/release.json is not valid JSON.');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('src/release.json must be a JSON object.');
  const n = data.updateNumber;
  if (!(Number.isInteger(n) && n >= 0)) throw new Error('src/release.json updateNumber must be a whole number.');
  return {data, number: n};
}

// One more than both the file and the live update's own number, so a number is never reused even when someone
// published by hand. A first release (no file, no numbered update) is #1.
function nextUpdateNumber(fileNumber, liveNumber) {
  return Math.max(fileNumber || 0, liveNumber || 0) + 1;
}

const releaseJsonText = (data, n) => `${JSON.stringify({...data, updateNumber: n}, null, 2)}\n`;
const updateMessage = (n, message) => `#${n} ${message}`;
const commitMessage = (n, platform, message) => `Release #${n} (${LABEL[platform]}): ${message}`;

const listArgs = (limit) => ['update:list', '--branch', 'production', '--limit', String(limit), '--json', '--non-interactive'];
// update:view has no --non-interactive flag (eas-cli rejects it).
const viewArgs = (group) => ['update:view', group, '--json'];
const publishArgs = (platform, message) => [
  'update',
  '--channel',
  'production',
  '--environment',
  'production',
  '--platform',
  platform,
  '--message',
  message,
  '--non-interactive',
  '--json',
];

// eas update --json prints the new updates as JSON on stdout (other text goes to stderr). The JSON is parsed;
// the human "Update group ID" line is a fallback.
function parsePublishOutput(stdout, platform) {
  const text = String(stdout || '');
  const start = text.search(/[[{]/);
  if (start >= 0) {
    try {
      const update = updateFromRows(JSON.parse(text.slice(start)), platform);
      if (update && update.group) return update;
    } catch {
      // not JSON: try the text form below
    }
  }
  const m = /(?:Update group ID|"group")\W+([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(text);
  return m ? {id: null, group: m[1], commit: null, message: '', runtimeVersion: null} : null;
}

function announcement(n, platform, message) {
  return [
    `Durar app update #${n} (${LABEL[platform]}): ${message}`,
    'It downloads by itself. When "New update downloaded" appears, tap "Restart now", or close the app fully (swipe it away from recent apps) and open it again.',
  ].join('\n');
}

module.exports = {
  PLATFORMS,
  LABEL,
  USAGE,
  UsageError,
  parseArgs,
  branchProblem,
  syncProblem,
  parseRequiredCommits,
  runtimeVersionFor,
  pickLiveGroup,
  updateFromRows,
  updateNumberFromMessage,
  readReleaseJson,
  nextUpdateNumber,
  releaseJsonText,
  updateMessage,
  commitMessage,
  listArgs,
  viewArgs,
  publishArgs,
  parsePublishOutput,
  announcement,
};
