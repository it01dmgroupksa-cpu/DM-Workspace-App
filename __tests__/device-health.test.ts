import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';

// The app's native health checks (deviceHealth.ts, modules/dm-diagnostics): why the last run ended
// (Android exit reasons, iPhone MetricKit), reported through the app error log, and the battery
// check. Builds without the module: nothing happens, and the call check keeps DmCalls.

type Logged = {kind: string; message: string; stack: string; context: any; fatal: boolean; at?: number};

function load(os: 'android' | 'ios', module: Record<string, any> | null, dmCalls?: Record<string, unknown>) {
  let health!: typeof import('../src/messenger/deviceHealth');
  let calls!: typeof import('../src/messenger/nativeCalls');
  let storage!: typeof AsyncStorage;
  const logged: Logged[] = [];
  // React Native's Platform is looked up again on each use: set it outside the isolated modules too.
  require('react-native').Platform.OS = os;
  jest.isolateModules(() => {
    const rn = require('react-native');
    rn.Platform.OS = os;
    (rn.NativeModules as any).DmCalls = dmCalls;
    jest.doMock('expo', () => ({
      requireOptionalNativeModule: (name: string) => (name === 'DmDiagnostics' ? module : null),
    }));
    jest.doMock('../src/messenger/errorLog', () => ({
      logError: (kind: string, e: any, context: any, fatal: boolean, at?: number) =>
        logged.push({kind, message: e.message, stack: e.stack, context, fatal, at}),
    }));
    jest.doMock('../src/messenger/callKit', () => ({
      callKit: {available: false, canSeal: false, onMute: () => () => {}, onHold: () => () => {}},
    }));
    health = require('../src/messenger/deviceHealth');
    calls = require('../src/messenger/nativeCalls');
    const s = require('@react-native-async-storage/async-storage');
    storage = s.default ?? s;
  });
  return {health, calls, logged, storage};
}

const NOW = Date.UTC(2026, 11, 17, 12);
const exit = (reason: string, minutesAgo: number, more: Record<string, unknown> = {}) => ({
  reason,
  timestamp: NOW - minutesAgo * 60_000,
  description: '',
  importance: 100,
  ...more,
});

beforeEach(async () => {
  await AsyncStorage.clear();
});
afterEach(() => {
  jest.resetModules();
  require('react-native').Platform.OS = 'ios';
});

describe('what an Android exit is reported as', () => {
  const {health} = load('android', null);
  it('reports crashes, "not responding" and kills while in use; not a normal end', () => {
    expect(
      health.exitReport(
        exit('crash', 1, {crashType: 'java.lang.IllegalStateException', crashMessage: 'Room closed (id 4)', trace: 'at A.b'}),
      ),
    ).toMatchObject({kind: 'crash', fatal: true, message: 'Android: the app crashed: IllegalStateException Room closed', stack: 'at A.b'});
    expect(
      health.exitReport(exit('anr', 1, {description: 'Input dispatching timed out (Waited 5003ms)', trace: '"main" prio=5'})),
    ).toMatchObject({kind: 'crash', fatal: true, message: 'Android: the app stopped responding (ANR): Input dispatching timed out', stack: '"main" prio=5'});
    expect(health.exitReport(exit('crash-native', 1, {description: 'signal 11'}))?.message).toBe(
      'Android: the app crashed in native code: signal 11',
    );
    expect(health.exitReport(exit('low-memory', 1, {importance: 125, pss: 512_000}))).toMatchObject({
      kind: 'other',
      fatal: false,
      message: 'Android: the app was closed for low memory while in use',
      context: {pssMB: 500},
    });
    expect(health.exitReport(exit('signaled', 1, {importance: 200, status: 9}))?.message).toBe(
      'Android: the app was killed while in use (signal 9)',
    );
    // In the background, or ended by the person or an update: not reported.
    expect(health.exitReport(exit('low-memory', 1, {importance: 400}))).toBeNull();
    expect(health.exitReport(exit('signaled', 1, {importance: 400}))).toBeNull();
    for (const reason of ['user-requested', 'user-stopped', 'package-updated', 'exit-self', 'other', 'permission-change'])
      expect(health.exitReport(exit(reason, 1))).toBeNull();
    // A JavaScript error that ended the app was reported already (telemetry.ts).
    expect(health.exitReport(exit('crash', 1, {crashType: 'com.facebook.react.common.JavascriptException'}))).toBeNull();
  });

  it("says why it wasn't responding from the trace's Subject, and leaves out Android's empty words", () => {
    const anr = health.exitReport(
      exit('anr', 1, {
        description: 'user request after error',
        subject: 'Input dispatching timed out (8fb1 com.dmworkspaceapp/.MainActivity is not responding. Waited 5001ms for KeyEvent)',
      }),
    );
    expect(anr?.message).toBe('Android: the app stopped responding (ANR): Input dispatching timed out');
    expect(anr?.context.subject).toMatch(/^Input dispatching timed out/);
    // No Subject: the description, without Android's prefix.
    expect(
      health.exitReport(exit('anr', 1, {description: 'user request after error: Broadcast of Intent { act=android.intent.action.SCREEN_ON }'}))?.message,
    ).toBe('Android: the app stopped responding (ANR): Broadcast of Intent');
    expect(health.exitReport(exit('anr', 1, {description: 'bg anr'}))?.message).toBe('Android: the app stopped responding (ANR)');
    // A crash Android only calls "crash" (no Java stack written down): no made-up cause.
    expect(health.exitReport(exit('crash', 1, {description: 'crash'}))?.message).toBe('Android: the app crashed');
    expect(health.exitReport(exit('crash-native', 1, {description: 'native crash'}))?.message).toBe('Android: the app crashed in native code');
    expect(health.shortCause(null, '', 'anr', 'executing service com.dmworkspaceapp/.CallService')).toBe(
      'executing service com.dmworkspaceapp/.CallService',
    );
  });
});

describe('Android: the runs that ended since the last look', () => {
  it('reports each once, with when it happened, and looks back a day the first time', async () => {
    const previousExits = jest.fn(async (since: number) =>
      [
        exit('anr', 60 * 30, {description: 'old'}), // older than a day: not asked for
        exit('crash', 30, {crashType: 'java.lang.NullPointerException', summary: 'update abc12345 app 1.5'}),
        exit('user-requested', 20),
        exit('low-memory', 10, {importance: 400}),
      ].filter(e => e.timestamp > since),
    );
    const {health, logged, storage} = load('android', {previousExits});
    expect(await health.reportPreviousExits(NOW)).toBe(1);
    expect(previousExits).toHaveBeenCalledWith(NOW - 24 * 3600_000, 16);
    expect(logged).toEqual([
      expect.objectContaining({
        kind: 'crash',
        fatal: true,
        message: 'Android: the app crashed: NullPointerException',
        at: NOW - 30 * 60_000,
        context: expect.objectContaining({exit: 'crash', lastRun: 'update abc12345 app 1.5'}),
      }),
    ]);
    // The newest exit seen (even one not reported) is remembered: nothing twice.
    expect(await storage.getItem('durar.exitReasons.seen')).toBe(String(NOW - 10 * 60_000));
    expect(await health.reportPreviousExits(NOW + 60_000)).toBe(0);
    expect(previousExits).toHaveBeenLastCalledWith(NOW - 10 * 60_000, 16);
    expect(logged).toHaveLength(1);
  });

  it('does nothing on iPhone, on builds without the module, or when Android says nothing', async () => {
    expect(await load('android', null).health.reportPreviousExits(NOW)).toBe(0);
    expect(await load('ios', {previousExits: jest.fn(async () => [exit('crash', 1)])}).health.reportPreviousExits(NOW)).toBe(0);
    const failing = load('android', {previousExits: jest.fn(async () => Promise.reject(new Error('no')))});
    expect(await failing.health.reportPreviousExits(NOW)).toBe(0);
    expect(await failing.storage.getItem('durar.exitReasons.seen')).toBeNull();
  });
});

describe('iPhone: MetricKit reports', () => {
  const crash = {id: 'crash-1', type: 'crash', at: NOW - 5000, signal: 11, exceptionType: 1, stack: 'DMWorkspaceApp + 1234', appVersion: '1.0.1', lastRun: 'update deadbeef app 1.0.1'};
  it('reports crashes and long hangs, then lets the module drop them', async () => {
    const dropDiagnostics = jest.fn();
    const takeDiagnostics = jest.fn(async () => [
      crash,
      {id: 'hang-1', type: 'hang', at: NOW - 4000, hangMs: 450},
      {id: 'hang-2', type: 'hang', at: NOW - 3000, hangMs: 6400, stack: 'UIKitCore + 1'},
      {id: 'crash-2', type: 'crash', at: NOW - 2000, objcException: 'NSInvalidArgumentException: *** -[__NSArrayM insertObject:atIndex:]: object cannot be nil'},
      // A JavaScript error that ended the app: errorLog.ts reported it already.
      {id: 'crash-3', type: 'crash', at: NOW - 1000, signal: 6, objcException: 'RCTFatalException: Unhandled JS Exception: TypeError: x is undefined: TypeError'},
    ]);
    const {health, logged} = load('ios', {takeDiagnostics, dropDiagnostics});
    expect(await health.reportIosDiagnostics()).toBe(3);
    expect(logged.map(l => [l.kind, l.fatal, l.message, l.at])).toEqual([
      ['crash', true, 'iPhone: the app crashed: SIGSEGV', NOW - 5000],
      ['other', false, 'iPhone: the app froze for 6 s', NOW - 3000],
      ['crash', true, 'iPhone: the app crashed: NSInvalidArgumentException *** -[__NSArrayM insertObject', NOW - 2000],
    ]);
    expect(logged[0].stack).toBe('DMWorkspaceApp + 1234');
    expect(logged[0].context).toMatchObject({report: 'crash', signal: 11, lastRun: 'update deadbeef app 1.0.1'});
    // Every report handled goes, the short hang too.
    expect(dropDiagnostics).toHaveBeenCalledWith(['crash-1', 'hang-1', 'hang-2', 'crash-2', 'crash-3']);
  });

  it('starts once, sets this run’s summary and listens for reports that arrive later', async () => {
    let listener = null as null | (() => void);
    const module = {
      setStateSummary: jest.fn(),
      takeDiagnostics: jest.fn(async () => [] as unknown[]),
      dropDiagnostics: jest.fn(),
      addListener: jest.fn((event: string, fn: () => void) => {
        if (event === 'DmDiagnosticsReceived') listener = fn;
        return {remove: () => {}};
      }),
    };
    const {health, logged} = load('ios', module);
    // index.tsx sets the summary at once and starts the rest a little later.
    health.setRunSummary();
    health.startDeviceHealth();
    health.startDeviceHealth();
    expect(module.setStateSummary).toHaveBeenCalledTimes(1);
    expect(module.setStateSummary.mock.calls[0][0]).toMatch(/^update [\w-]{1,8}/);
    await Promise.resolve();
    module.takeDiagnostics.mockResolvedValueOnce([crash]);
    listener!();
    await new Promise(r => setTimeout(r, 0));
    expect(logged.map(l => l.message)).toEqual(['iPhone: the app crashed: SIGSEGV']);
  });
});

describe('the battery check', () => {
  const dmCalls = {
    batteryExempt: jest.fn(async () => false),
    requestBatteryExemption: jest.fn(),
    fix: jest.fn(),
    diagnostics: jest.fn(async () => ({battery: true, notifications: true})),
  };
  beforeEach(() => Object.values(dmCalls).forEach(f => f.mockClear()));

  it('with the module: knows Restricted, and opens the exact screen', async () => {
    const module = {
      batteryStatus: jest.fn(() => ({ignoring: true, restricted: true, powerSave: false, canAsk: true})),
      isIgnoringBatteryOptimizations: jest.fn(() => true),
      openBatteryOptimizationSettings: jest.fn(() => 'app'),
    };
    const {health, calls} = load('android', module, dmCalls);
    expect(health.batteryStatus()).toEqual({ignoring: true, restricted: true, powerSave: false, canAsk: true});
    expect(health.isIgnoringBatteryOptimizations()).toBe(true);
    expect(await calls.nativeCalls.batteryExempt()).toBe(false);
    expect(await calls.nativeCalls.diagnostics()).toMatchObject({battery: false, batteryRestricted: true, notifications: true});
    calls.nativeCalls.fix('battery');
    calls.nativeCalls.requestBatteryExemption();
    expect(module.openBatteryOptimizationSettings).toHaveBeenCalledTimes(2);
    expect(dmCalls.fix).not.toHaveBeenCalled();
    expect(dmCalls.requestBatteryExemption).not.toHaveBeenCalled();
    calls.nativeCalls.fix('volume'); // everything else: DmCalls as before
    expect(dmCalls.fix).toHaveBeenCalledWith('volume');
  });

  it('without it (APKs up to 1.4): DmCalls as before', async () => {
    const {health, calls} = load('android', null, dmCalls);
    expect(health.batteryStatus()).toBeNull();
    expect(health.isIgnoringBatteryOptimizations()).toBeNull();
    expect(health.openBatterySettings()).toBeNull();
    expect(await calls.nativeCalls.batteryExempt()).toBe(false);
    expect(await calls.nativeCalls.diagnostics()).toEqual({battery: true, notifications: true});
    calls.nativeCalls.fix('battery');
    calls.nativeCalls.requestBatteryExemption();
    expect(dmCalls.fix).toHaveBeenCalledWith('battery');
    expect(dmCalls.requestBatteryExemption).toHaveBeenCalled();
  });

  it('a module that throws counts as missing (never in the way)', async () => {
    const module = {
      batteryStatus: jest.fn(() => {
        throw new Error('boom');
      }),
      openBatteryOptimizationSettings: jest.fn(() => {
        throw new Error('boom');
      }),
    };
    const {health, calls} = load('android', module, dmCalls);
    expect(health.batteryStatus()).toBeNull();
    expect(health.openBatterySettings()).toBeNull();
    expect(await calls.nativeCalls.batteryExempt()).toBe(false); // DmCalls answered
    calls.nativeCalls.fix('battery');
    expect(dmCalls.fix).toHaveBeenCalledWith('battery');
  });

  it('says what Restricted means in the call check', () => {
    let check!: typeof import('../src/messenger/callCheck');
    jest.isolateModules(() => {
      check = require('../src/messenger/callCheck');
    });
    const d = {battery: false, batteryRestricted: true, notifications: true, callAlerts: true, fullScreen: true, microphone: true, camera: true, ringer: 'normal', ringVolume: 5, ringVolumeMax: 7, dnd: false} as any;
    const battery = check.checks(d, true).find(c => c.key === 'battery')!;
    expect(battery.level).toBe('bad');
    expect(battery.detail).toMatch(/Restricted in battery settings/);
    expect(check.checks({...d, batteryRestricted: false}, true).find(c => c.key === 'battery')!.detail).toMatch(/^Restricted: the phone may hold calls back/);
  });
});
