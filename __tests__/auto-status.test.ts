// Automatic status (src/messenger/autoStatus.ts): zone events queued with their time and sent to the
// panel, geofencing following the panel's view, and nothing at all on builds without a task manager.

let mockHasTaskManager = true;
let mockCanGeofence = true;

jest.mock('expo', () => ({
  requireOptionalNativeModule: jest.fn((name: string) =>
    name === 'ExpoTaskManager' && mockHasTaskManager ? {} : null,
  ),
}));

jest.mock(
  'expo-task-manager',
  () => {
    const tasks = new Map<string, Function>();
    return {
      tasks,
      defineTask: jest.fn((name: string, fn: Function) => tasks.set(name, fn)),
      isTaskDefined: jest.fn((name: string) => tasks.has(name)),
      isTaskRegisteredAsync: jest.fn().mockResolvedValue(true),
    };
  },
  // The real package is installed (native prep #98), so this mocks it by its real path.
);

jest.mock('expo-location', () => ({
  GeofencingEventType: {Enter: 1, Exit: 2},
  ...(mockCanGeofence ? {startGeofencingAsync: jest.fn().mockResolvedValue(undefined)} : {}),
  stopGeofencingAsync: jest.fn().mockResolvedValue(undefined),
  hasStartedGeofencingAsync: jest.fn().mockResolvedValue(false),
  getLastKnownPositionAsync: jest.fn().mockResolvedValue(null),
  getForegroundPermissionsAsync: jest.fn().mockResolvedValue({granted: true}),
  getBackgroundPermissionsAsync: jest.fn().mockResolvedValue({granted: true}),
  requestForegroundPermissionsAsync: jest.fn().mockResolvedValue({granted: true}),
  requestBackgroundPermissionsAsync: jest.fn().mockResolvedValue({granted: true}),
}));

jest.mock('expo-notifications', () => ({
  registerTaskAsync: jest.fn().mockResolvedValue(null),
  unregisterTaskAsync: jest.fn().mockResolvedValue(null),
}));

jest.mock('../src/messenger/api', () => ({relay: jest.fn()}));

// known: the session provider has read the saved session; saved: what a background start finds.
const mockSession: {known: boolean; current: any; saved: any; signOut: ((wipe: boolean) => Promise<void>) | null} = {
  known: true,
  current: null,
  saved: null,
  signOut: null,
};
jest.mock('../src/messenger/session', () => ({
  sessionKnown: jest.fn(() => mockSession.known),
  currentSession: jest.fn(() => mockSession.current),
  loadSavedSession: jest.fn(async () => mockSession.saved),
  onBeforeSignOut: jest.fn((fn: any) => {
    mockSession.signOut = fn;
    return () => undefined;
  }),
}));
const ME = {sid: 'sid', user: 'user@example.com', signedInAt: 0};

type Loaded = {
  auto: typeof import('../src/messenger/autoStatus');
  Location: any;
  relay: jest.Mock;
  tm: any;
  Notifications: any;
  storage: any;
};

function load(): Loaded {
  jest.resetModules();
  return {
    auto: require('../src/messenger/autoStatus'),
    Location: require('expo-location'),
    relay: require('../src/messenger/api').relay,
    tm: require('expo-task-manager'),
    Notifications: require('expo-notifications'),
    storage: require('@react-native-async-storage/async-storage'),
  };
}

const offline = () => Object.assign(new Error('No connection. Check your network.'), {status: 0});
const STATUS = {state: 'office'};
const VIEW = {
  available: true as const,
  consentVersion: 'v1',
  consented: true,
  tracking: true,
  since: new Date().toISOString(), // today's check-in
  zones: [
    {id: 'hq:main', kind: 'office' as const, name: 'Head office', lat: 24.7, lng: 46.7, radius: 150},
    {id: '7', kind: 'home' as const, name: 'Home', lat: 24.8, lng: 46.6, radius: 120},
  ],
  dwell: {out: 300, in: 180},
};

async function zoneEvent(l: Loaded, identifier: string, eventType: number) {
  const task = l.tm.tasks.get(l.auto.AUTO_ZONES_TASK);
  await task({data: {eventType, region: {identifier}}, error: null});
}

beforeEach(async () => {
  mockHasTaskManager = true;
  mockSession.known = true;
  mockSession.current = ME;
  mockSession.saved = null;
  mockSession.signOut = null;
  jest.clearAllMocks();
  await require('@react-native-async-storage/async-storage').clear();
});

describe('a build without the native task manager', () => {
  it('does nothing and never throws', async () => {
    mockHasTaskManager = false;
    const l = load();
    expect(l.auto.autoStatusSupported()).toBe(false);
    expect(() => l.auto.registerAutoStatusTasks()).not.toThrow();
    expect(l.tm.defineTask).not.toHaveBeenCalled();
    expect(l.Notifications.registerTaskAsync).not.toHaveBeenCalled();
    await l.auto.applyAutoView(VIEW);
    expect(l.Location.startGeofencingAsync).not.toHaveBeenCalled();
    expect(await l.auto.backgroundPermission()).toBe('denied');
    expect(await l.auto.requestBackgroundPermission()).toBe('denied');
    await l.auto.handleStatusPush({type: 'status-track', on: true});
    expect(await l.auto.flushAutoQueue()).toBeNull();
    expect(l.relay).not.toHaveBeenCalled();
  });

  it('is not supported when expo-location cannot geofence', () => {
    mockCanGeofence = false;
    try {
      expect(load().auto.autoStatusSupported()).toBe(false);
    } finally {
      mockCanGeofence = true;
    }
  });
});

describe('zone events', () => {
  it('queues an event with kind and id from the identifier, its real time, and sends it', async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    expect(l.tm.defineTask).toHaveBeenCalledWith(l.auto.AUTO_ZONES_TASK, expect.any(Function));
    await l.auto.applyAutoView(VIEW);
    expect(l.Notifications.registerTaskAsync).toHaveBeenCalledWith(l.auto.AUTO_PUSH_TASK);
    l.Location.getLastKnownPositionAsync.mockResolvedValueOnce({
      coords: {latitude: 24.71, longitude: 46.69, accuracy: 18},
    });
    l.relay.mockResolvedValue({status: STATUS});
    const before = Date.now();
    await zoneEvent(l, 'office:hq:main', 2);
    expect(l.relay).toHaveBeenCalledTimes(1);
    const [op, body] = l.relay.mock.calls[0];
    expect(op).toBe('status.geo');
    expect(body.events).toHaveLength(1);
    const event = body.events[0];
    expect(event.zone).toEqual({kind: 'office', id: 'hq:main'});
    expect(event.transition).toBe('exit');
    expect(event.clientId).toMatch(/^[A-Za-z0-9_-]{16,64}$/);
    expect(Date.parse(event.at)).toBeGreaterThanOrEqual(before - 1000);
    expect(event.at).toMatch(/Z$|[+-]\d\d:\d\d$/);
    expect(event.location).toEqual({lat: 24.71, lng: 46.69, accuracy: 18});
    expect(await l.auto.autoQueueSize()).toBe(0);
  });

  it('ignores identifiers that are not ours', async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    await zoneEvent(l, 'gym:1', 1);
    await zoneEvent(l, 'office', 1);
    expect(await l.auto.autoQueueSize()).toBe(0);
    expect(l.relay).not.toHaveBeenCalled();
  });

  it('keeps events while offline and later sends them in order', async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    await l.auto.applyAutoView(VIEW);
    const sizes: number[] = [];
    l.auto.onAutoQueueChange(size => sizes.push(size));
    l.relay.mockRejectedValue(offline());
    await zoneEvent(l, 'office:1', 2);
    await zoneEvent(l, 'home:7', 1);
    expect(await l.auto.autoQueueSize()).toBe(2);
    expect(sizes).toEqual([1, 2]);

    l.relay.mockReset();
    l.relay.mockResolvedValue({status: {state: 'lunch'}});
    expect(await l.auto.flushAutoQueue()).toEqual({state: 'lunch'});
    expect(l.relay).toHaveBeenCalledTimes(1);
    const events = l.relay.mock.calls[0][1].events;
    expect(events.map((e: any) => [e.zone.kind, e.transition])).toEqual([
      ['office', 'exit'],
      ['home', 'enter'],
    ]);
    expect(await l.auto.autoQueueSize()).toBe(0);
    expect(sizes[sizes.length - 1]).toBe(0);
  });

  it('sends a long queue in batches of 100', async () => {
    const l = load();
    const queue = Array.from({length: 230}, (_, i) => ({
      clientId: `client-${String(i).padStart(4, '0')}`,
      zone: {kind: 'office', id: '1'},
      transition: i % 2 ? 'enter' : 'exit',
      at: new Date(1_800_000_000_000 + i * 1000).toISOString(),
    }));
    await l.storage.setItem('messenger.autoStatus.queue', JSON.stringify(queue));
    l.relay.mockResolvedValue({status: STATUS});
    await l.auto.flushAutoQueue();
    expect(l.relay.mock.calls.map((c: any) => c[1].events.length)).toEqual([100, 100, 30]);
    expect(l.relay.mock.calls[2][1].events[29].clientId).toBe('client-0229');
    expect(await l.auto.autoQueueSize()).toBe(0);
  });

  it('drops a batch the panel refuses (Back Office 403) but keeps one it is too busy for', async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    await l.auto.applyAutoView(VIEW);
    l.relay.mockRejectedValue(Object.assign(new Error('busy'), {status: 429}));
    await zoneEvent(l, 'office:1', 2);
    expect(await l.auto.autoQueueSize()).toBe(1);
    l.relay.mockRejectedValue(Object.assign(new Error('Not allowed'), {status: 403}));
    expect(await l.auto.flushAutoQueue()).toBeNull();
    expect(await l.auto.autoQueueSize()).toBe(0);
  });

  it("keeps the queue when the relay's 417 says the panel is down or busy", async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    await l.auto.applyAutoView(VIEW);
    const relayError = (message: string) => Object.assign(new Error(message), {status: 417});
    l.relay.mockRejectedValue(relayError('Messenger is unavailable. Check your connection and try again.'));
    await zoneEvent(l, 'office:hq:main', 2);
    await zoneEvent(l, 'home:7', 1);
    expect(await l.auto.autoQueueSize()).toBe(2);
    l.relay.mockRejectedValue(relayError('Messenger is busy. Try again shortly.'));
    await l.auto.flushAutoQueue();
    expect(await l.auto.autoQueueSize()).toBe(2);
    // A real refusal still drops them.
    l.relay.mockRejectedValue(relayError('The Back Office uses the biometric device and its group buttons for this.'));
    await l.auto.flushAutoQueue();
    expect(await l.auto.autoQueueSize()).toBe(0);
  });

  it('keeps the queue when no one is signed in', async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    await l.auto.applyAutoView(VIEW);
    mockSession.known = false;
    mockSession.current = null;
    await zoneEvent(l, 'home:7', 2);
    expect(l.relay).not.toHaveBeenCalled();
    expect(await l.auto.autoQueueSize()).toBe(1);
  });

  it('a background start without the app screens reads the saved session and sends', async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    await l.auto.applyAutoView(VIEW);
    mockSession.known = false;
    mockSession.current = null;
    mockSession.saved = ME;
    l.relay.mockResolvedValue({status: STATUS});
    await zoneEvent(l, 'office:hq:main', 2);
    expect(l.relay).toHaveBeenCalledWith('status.geo', expect.anything());
    expect(await l.auto.autoQueueSize()).toBe(0);
  });

  it("passes on real crossings only, not the OS's start-up report of every zone", async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    await l.auto.applyAutoView(VIEW);
    l.relay.mockRejectedValue(offline());
    await zoneEvent(l, 'office:far', 2); // the day's first report: kept (checked in away from the office)
    await zoneEvent(l, 'office:other', 2); // the rest of the start-up exits: dropped
    await zoneEvent(l, 'home:7', 2);
    await zoneEvent(l, 'office:hq:main', 1); // the office it is in
    await zoneEvent(l, 'office:hq:main', 1); // registered again: the same enter, dropped
    await zoneEvent(l, 'office:hq:main', 2); // leaving: kept
    await zoneEvent(l, 'office:hq:main', 2); // and again: dropped
    await zoneEvent(l, 'home:7', 1); // home: kept
    const queue = JSON.parse(await l.storage.getItem('messenger.autoStatus.queue'));
    expect(queue.map((e: any) => `${e.zone.kind}:${e.zone.id} ${e.transition}`)).toEqual([
      'office:far exit',
      'office:hq:main enter',
      'office:hq:main exit',
      'home:7 enter',
    ]);
  });

  it('reports nothing once the check-in is from another day (the check-out push was lost)', async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    await l.auto.applyAutoView({...VIEW, since: new Date(Date.now() - 2 * 86_400_000).toISOString()});
    expect(l.Location.startGeofencingAsync).not.toHaveBeenCalled();
    await zoneEvent(l, 'home:7', 1);
    expect(await l.auto.autoQueueSize()).toBe(0);
    expect(l.relay).not.toHaveBeenCalled();
  });
});

describe('signing out', () => {
  async function queued(l: Loaded) {
    l.auto.registerAutoStatusTasks();
    await l.auto.applyAutoView(VIEW);
    l.relay.mockRejectedValue(offline());
    await zoneEvent(l, 'office:hq:main', 2);
    expect(await l.auto.autoQueueSize()).toBe(1);
  }

  it('"Sign out" clears the queue, stops the zones and the push task', async () => {
    const l = load();
    await queued(l);
    l.Location.hasStartedGeofencingAsync.mockResolvedValue(true);
    await mockSession.signOut!(true);
    expect(await l.auto.autoQueueSize()).toBe(0);
    expect(l.Location.stopGeofencingAsync).toHaveBeenCalled();
    expect(l.Notifications.unregisterTaskAsync).toHaveBeenCalledWith(l.auto.AUTO_PUSH_TASK);
  });

  it('an expired sign-in keeps the events for the same person, never for someone else', async () => {
    const l = load();
    await queued(l);
    await mockSession.signOut!(false);
    expect(await l.auto.autoQueueSize()).toBe(1);

    // The same person signs in again: they go.
    l.relay.mockResolvedValue({status: STATUS});
    expect(await l.auto.flushAutoQueue()).toEqual(STATUS);
    expect(await l.auto.autoQueueSize()).toBe(0);

    await queued(l);
    await mockSession.signOut!(false);
    mockSession.current = {...ME, user: 'someone@example.com'};
    l.relay.mockReset();
    await l.auto.flushAutoQueue();
    expect(l.relay).not.toHaveBeenCalled();
    expect(await l.auto.autoQueueSize()).toBe(0);
  });
});

describe('the background push task', () => {
  it('is registered only for people who turned automatic status on', async () => {
    const l = load();
    l.auto.registerAutoStatusTasks();
    await l.auto.applyAutoView({...VIEW, consented: false, tracking: false, zones: []});
    expect(l.Notifications.registerTaskAsync).not.toHaveBeenCalled();
    await l.auto.applyAutoView(VIEW);
    expect(l.Notifications.registerTaskAsync).toHaveBeenCalledWith(l.auto.AUTO_PUSH_TASK);
    await l.auto.applyAutoView({...VIEW, consented: false});
    expect(l.Notifications.unregisterTaskAsync).toHaveBeenCalledWith(l.auto.AUTO_PUSH_TASK);
  });
});

describe('applyAutoView', () => {
  it('starts geofencing on the zones while tracking, and stops when tracking ends', async () => {
    const l = load();
    await l.auto.applyAutoView(VIEW);
    expect(l.Location.startGeofencingAsync).toHaveBeenCalledWith(l.auto.AUTO_ZONES_TASK, [
      {identifier: 'office:hq:main', latitude: 24.7, longitude: 46.7, radius: 150, notifyOnEnter: true, notifyOnExit: true},
      {identifier: 'home:7', latitude: 24.8, longitude: 46.6, radius: 120, notifyOnEnter: true, notifyOnExit: true},
    ]);

    // Same zones while running: nothing to do.
    l.Location.hasStartedGeofencingAsync.mockResolvedValue(true);
    await l.auto.applyAutoView(VIEW);
    expect(l.Location.startGeofencingAsync).toHaveBeenCalledTimes(1);

    // A changed zone set starts again with the new regions.
    await l.auto.applyAutoView({...VIEW, zones: VIEW.zones.slice(1)});
    expect(l.Location.startGeofencingAsync).toHaveBeenCalledTimes(2);

    await l.auto.applyAutoView({...VIEW, tracking: false});
    expect(l.Location.stopGeofencingAsync).toHaveBeenCalledWith(l.auto.AUTO_ZONES_TASK);
  });

  it('does not start without consent, without "Always" permission, or for an unavailable view', async () => {
    const l = load();
    await l.auto.applyAutoView({...VIEW, consented: false});
    await l.auto.applyAutoView({available: false});
    await l.auto.applyAutoView(undefined);
    l.Location.getBackgroundPermissionsAsync.mockResolvedValue({granted: false});
    await l.auto.applyAutoView(VIEW);
    expect(l.Location.startGeofencingAsync).not.toHaveBeenCalled();
    expect(await l.auto.backgroundPermission()).toBe('foreground-only');
    l.Location.getBackgroundPermissionsAsync.mockResolvedValue({granted: true});
  });

  it('watches at most 20 zones', async () => {
    const l = load();
    const zones = Array.from({length: 25}, (_, i) => ({...VIEW.zones[0], id: String(i)}));
    await l.auto.applyAutoView({...VIEW, zones});
    expect(l.Location.startGeofencingAsync.mock.calls[0][1]).toHaveLength(20);
  });
});

describe('handleStatusPush', () => {
  it('status-track reads the status and follows its view', async () => {
    const l = load();
    l.relay.mockResolvedValue({status: {...STATUS, auto: VIEW}});
    await l.auto.handleStatusPush({type: 'status-track', on: true});
    expect(l.relay).toHaveBeenCalledWith('status.get', {});
    expect(l.Location.startGeofencingAsync).toHaveBeenCalledTimes(1);

    l.relay.mockResolvedValue({status: {...STATUS, auto: {...VIEW, tracking: false}}});
    l.Location.hasStartedGeofencingAsync.mockResolvedValue(true);
    await l.auto.handleStatusPush({type: 'status-track', on: false});
    expect(l.Location.stopGeofencingAsync).toHaveBeenCalled();
  });

  it('offline, status-track off stops watching from the saved view', async () => {
    const l = load();
    await l.auto.applyAutoView(VIEW);
    l.Location.hasStartedGeofencingAsync.mockResolvedValue(true);
    l.relay.mockRejectedValue(offline());
    await l.auto.handleStatusPush({type: 'status-track', on: false});
    expect(l.Location.stopGeofencingAsync).toHaveBeenCalled();
  });

  it('status-track on without a session starts watching from the saved view', async () => {
    const l = load();
    await l.auto.applyAutoView({...VIEW, tracking: false, since: null});
    expect(l.Location.startGeofencingAsync).not.toHaveBeenCalled();
    mockSession.known = false;
    mockSession.current = null;
    await l.auto.handleStatusPush({type: 'status-track', on: true});
    expect(l.relay).not.toHaveBeenCalled();
    expect(l.Location.startGeofencingAsync).toHaveBeenCalledTimes(1);
  });

  it('status-wake registers the zones again even when unchanged', async () => {
    const l = load();
    await l.auto.applyAutoView(VIEW);
    l.Location.hasStartedGeofencingAsync.mockResolvedValue(true);
    l.relay.mockResolvedValue({status: {...STATUS, auto: VIEW}});
    await l.auto.handleStatusPush({type: 'status-wake'});
    expect(l.Location.startGeofencingAsync).toHaveBeenCalledTimes(2);
  });

  it('ignores other pushes and never throws', async () => {
    const l = load();
    await expect(l.auto.handleStatusPush({type: 'message'})).resolves.toBeUndefined();
    await expect(l.auto.handleStatusPush(null)).resolves.toBeUndefined();
    l.relay.mockRejectedValue(new Error('boom'));
    await expect(l.auto.handleStatusPush({type: 'status-on'})).resolves.toBeUndefined();
    expect(l.relay).toHaveBeenCalledTimes(1);
  });

  it('the push task finds the data on Android and iPhone', async () => {
    const l = load();
    expect(l.auto.pushData({data: {dataString: '{"type":"status-wake"}'}})).toEqual({type: 'status-wake'});
    expect(l.auto.pushData({data: {body: '{"type":"status-track","on":true}'}})).toEqual({
      type: 'status-track',
      on: true,
    });
    expect(l.auto.pushData({data: {body: {type: 'status-on'}}, aps: {}})).toEqual({type: 'status-on'});
    expect(l.auto.pushData({actionIdentifier: 'x', notification: {}})).toBeNull();

    l.auto.registerAutoStatusTasks();
    l.relay.mockResolvedValue({status: {...STATUS, auto: VIEW}});
    await l.tm.tasks.get(l.auto.AUTO_PUSH_TASK)({data: {data: {dataString: '{"type":"status-on"}'}}});
    expect(l.Location.startGeofencingAsync).toHaveBeenCalledTimes(1);
  });
});

describe('setAutoConsent', () => {
  it('sends the version and platform, then follows the answer', async () => {
    const l = load();
    l.relay.mockResolvedValue({status: {...STATUS, auto: VIEW}});
    const status = await l.auto.setAutoConsent(true, 'v1');
    expect(l.relay).toHaveBeenCalledWith('status.consent', {
      accept: true,
      version: 'v1',
      platform: expect.any(String),
    });
    expect(status.state).toBe('office');
    expect(l.Location.startGeofencingAsync).toHaveBeenCalledTimes(1);
  });
});
