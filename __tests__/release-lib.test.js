/** @jest-environment node */
const lib = require('../scripts/release-lib');

const LIST = {
  name: 'production',
  currentPage: [
    {message: '"#7 Status pill (iPhone)" (3 hours ago by someone)', runtimeVersion: '2', group: 'g-ios-2', platforms: 'ios'},
    {message: '"#7 Status pill" (3 hours ago by someone)', runtimeVersion: '2', group: 'g-and-2', platforms: 'android'},
    {message: '"Call check popup (iPhone)"', runtimeVersion: '3', group: 'g-ios-3', platforms: 'ios'},
    {message: '"Both"', runtimeVersion: '2', group: 'g-both', platforms: 'android, ios'},
  ],
};

describe('release parseArgs', () => {
  test('reads platform, message and flags in both spellings', () => {
    expect(lib.parseArgs(['--platform', 'android', '--message', ' Status  pill\nfix ', '--dry-run'])).toEqual({
      platform: 'android',
      message: 'Status pill fix',
      dryRun: true,
      skipTests: false,
      help: false,
    });
    expect(lib.parseArgs(['--platform=IOS', '-m', 'x', '--skip-tests'])).toMatchObject({platform: 'ios', message: 'x', skipTests: true});
    expect(lib.parseArgs(['--help']).help).toBe(true);
  });

  test('refuses what a release cannot use', () => {
    expect(() => lib.parseArgs(['--message', 'x'])).toThrow(/--platform must be android or ios/);
    expect(() => lib.parseArgs(['--platform', 'web', '--message', 'x'])).toThrow(/android or ios/);
    expect(() => lib.parseArgs(['--platform', 'android'])).toThrow(/--message is required/);
    expect(() => lib.parseArgs(['--platform', 'android', '--message', '   '])).toThrow(/--message is required/);
    expect(() => lib.parseArgs(['--platform', 'android', '--message'])).toThrow(/needs a value/);
    expect(() => lib.parseArgs(['--platform', 'android', '--message', '#12 Fix'])).toThrow(/Leave the number out/);
    expect(() => lib.parseArgs(['--platform', 'android', '--message', 'x'.repeat(301)])).toThrow(/longer than 300/);
    expect(() => lib.parseArgs(['--platform', 'android', '--message', 'x', '--force'])).toThrow(lib.UsageError);
  });
});

describe('release branch and sync rules', () => {
  test('android only from main, ios only from ios/*', () => {
    expect(lib.branchProblem('android', 'main')).toBeNull();
    expect(lib.branchProblem('ios', 'ios/market-lunch')).toBeNull();
    expect(lib.branchProblem('android', 'feature/x')).toMatch(/publish from main/);
    expect(lib.branchProblem('android', 'ios/x')).toMatch(/publish from main/);
    expect(lib.branchProblem('ios', 'main')).toMatch(/ios\/\* branch/);
    expect(lib.branchProblem('ios', '')).toMatch(/detached/);
  });

  test('main must match GitHub; an ios branch may be new or ahead but never behind', () => {
    expect(lib.syncProblem('android', 'main', {remoteExists: true, ahead: 0, behind: 0})).toBeNull();
    expect(lib.syncProblem('android', 'main', {remoteExists: true, ahead: 1, behind: 0})).toMatch(/not on GitHub/);
    expect(lib.syncProblem('android', 'main', {remoteExists: true, ahead: 0, behind: 2})).toMatch(/2 commit\(s\) behind/);
    expect(lib.syncProblem('android', 'main', {remoteExists: false, ahead: 0, behind: 0})).toMatch(/missing/);
    expect(lib.syncProblem('ios', 'ios/x', {remoteExists: false, ahead: 0, behind: 0})).toBeNull();
    expect(lib.syncProblem('ios', 'ios/x', {remoteExists: true, ahead: 3, behind: 0})).toBeNull();
    expect(lib.syncProblem('ios', 'ios/x', {remoteExists: true, ahead: 1, behind: 1})).toMatch(/behind/);
  });
});

describe('release live update guard helpers', () => {
  test('picks the newest group for the platform and runtime version', () => {
    expect(lib.pickLiveGroup(LIST, 'ios', '2')).toEqual({group: 'g-ios-2', runtimeVersion: '2', sameRuntime: true});
    expect(lib.pickLiveGroup(LIST, 'ios', '3')).toEqual({group: 'g-ios-3', runtimeVersion: '3', sameRuntime: true});
    expect(lib.pickLiveGroup(LIST, 'android', '2').group).toBe('g-and-2');
    // No update for this runtime yet: the newest for the platform (the stricter check).
    expect(lib.pickLiveGroup(LIST, 'android', '9')).toEqual({group: 'g-and-2', runtimeVersion: '2', sameRuntime: false});
    expect(lib.pickLiveGroup(LIST, 'android', null).group).toBe('g-and-2');
    // A group published for both platforms counts for each.
    expect(lib.pickLiveGroup({currentPage: [LIST.currentPage[3]]}, 'ios', '2').group).toBe('g-both');
    expect(lib.pickLiveGroup({currentPage: []}, 'ios', '2')).toBeNull();
    expect(lib.pickLiveGroup(null, 'ios', '2')).toBeNull();
  });

  test('reads the platform row of update:view and eas update output', () => {
    const sha = 'a'.repeat(40);
    const rows = [
      {id: 'u1', group: 'g', platform: 'ios', gitCommitHash: sha.toUpperCase(), message: '#3 x', runtimeVersion: '2'},
      {id: 'u2', group: 'g', platform: 'android', gitCommitHash: 'not-a-sha', message: 'y'},
    ];
    expect(lib.updateFromRows(rows, 'ios')).toEqual({id: 'u1', group: 'g', commit: sha, message: '#3 x', runtimeVersion: '2'});
    expect(lib.updateFromRows(rows, 'android').commit).toBeNull();
    expect(lib.updateFromRows(rows[0], 'ios').id).toBe('u1');
    expect(lib.updateFromRows([], 'ios')).toBeNull();
  });

  test('takes the update number from the start of a message only', () => {
    expect(lib.updateNumberFromMessage('#14 Status pill (#99)')).toBe(14);
    expect(lib.updateNumberFromMessage('"#14 Status pill" (3 hours ago by x)')).toBe(14);
    expect(lib.updateNumberFromMessage('Status pill (#99)')).toBeNull();
    expect(lib.updateNumberFromMessage('')).toBeNull();
    expect(lib.updateNumberFromMessage(undefined)).toBeNull();
  });
});

describe('release numbering', () => {
  test('reads src/release.json and refuses a broken one', () => {
    expect(lib.readReleaseJson(null)).toEqual({data: {}, number: null});
    expect(lib.readReleaseJson('{\n  "updateNumber": 1\n}\n')).toEqual({data: {updateNumber: 1}, number: 1});
    expect(() => lib.readReleaseJson('{')).toThrow(/not valid JSON/);
    expect(() => lib.readReleaseJson('[]')).toThrow(/JSON object/);
    expect(() => lib.readReleaseJson('{"updateNumber": "3"}')).toThrow(/whole number/);
    expect(() => lib.readReleaseJson('{"updateNumber": -1}')).toThrow(/whole number/);
  });

  test('the next number is above both the file and the live update', () => {
    expect(lib.nextUpdateNumber(null, null)).toBe(1);
    expect(lib.nextUpdateNumber(1, null)).toBe(2);
    expect(lib.nextUpdateNumber(4, 9)).toBe(10);
    expect(lib.nextUpdateNumber(12, 9)).toBe(13);
  });

  test('writes the file the app reads, keeping other keys', () => {
    expect(lib.releaseJsonText({}, 1)).toBe('{\n  "updateNumber": 1\n}\n');
    expect(JSON.parse(lib.releaseJsonText({updateNumber: 1, note: 'x'}, 2))).toEqual({updateNumber: 2, note: 'x'});
    expect(lib.updateMessage(5, 'Fix')).toBe('#5 Fix');
    expect(lib.commitMessage(5, 'ios', 'Fix')).toBe('Release #5 (iPhone): Fix');
  });
});

describe('release eas-cli calls and output', () => {
  test('publishes to the production channel for one platform', () => {
    expect(lib.publishArgs('android', '#5 Fix it')).toEqual([
      'update', '--channel', 'production', '--environment', 'production', '--platform', 'android',
      '--message', '#5 Fix it', '--non-interactive', '--json',
    ]);
    expect(lib.listArgs(4)).toEqual(['update:list', '--branch', 'production', '--limit', '4', '--json', '--non-interactive']);
    // eas-cli rejects --non-interactive on update:view.
    expect(lib.viewArgs('g')).toEqual(['update:view', 'g', '--json']);
  });

  test('finds the new group id in JSON or text output', () => {
    const group = '6322cd67-7019-40bd-a7cb-1bfde526e074';
    const json = JSON.stringify([{id: 'u', group, platform: 'android', gitCommitHash: 'b'.repeat(40), message: '#5 x'}]);
    expect(lib.parsePublishOutput(json, 'android')).toMatchObject({group, id: 'u', commit: 'b'.repeat(40)});
    expect(lib.parsePublishOutput(`npm warn something\n${json}`, 'android').group).toBe(group);
    expect(lib.parsePublishOutput(`Branch production\nUpdate group ID   ${group}\n`, 'android').group).toBe(group);
    expect(lib.parsePublishOutput('nothing useful', 'android')).toBeNull();
  });

  test('the announcement names the number, platform and change', () => {
    const text = lib.announcement(5, 'ios', 'Status pill fix');
    expect(text).toMatch(/^Durar app update #5 \(iPhone\): Status pill fix\n/);
    expect(text).toMatch(/Restart now/);
  });

  test('required commits come with their reason', () => {
    expect(lib.parseRequiredCommits('{"commits": [{"sha": "E87CF12", "why": "broadcasts"}, "abcdef1"]}')).toEqual([
      {sha: 'e87cf12', why: 'broadcasts'},
      {sha: 'abcdef1', why: ''},
    ]);
    expect(() => lib.parseRequiredCommits('{"commits": [{"sha": "main"}]}')).toThrow(/not a commit id/);
    expect(() => lib.parseRequiredCommits('{}')).toThrow(/commits/);
  });

  test('the runtime version comes from app.json per platform', () => {
    const appJson = {runtimeVersion: '2', ios: {runtimeVersion: '3'}};
    expect(lib.runtimeVersionFor(appJson, 'android')).toBe('2');
    expect(lib.runtimeVersionFor(appJson, 'ios')).toBe('3');
    expect(lib.runtimeVersionFor({expo: {runtimeVersion: '4'}}, 'ios')).toBe('4');
    expect(lib.runtimeVersionFor({runtimeVersion: {policy: 'appVersion'}}, 'ios')).toBeNull();
  });
});
