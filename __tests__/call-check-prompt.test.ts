import AsyncStorage from '@react-native-async-storage/async-storage';

// The jest-expo preset runs as an iPhone: the call check reads notifications and microphone.
const perms = {notifications: false, microphone: true};
jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(async () => ({granted: perms.notifications, ios: {}})),
}));
jest.mock('expo-audio', () => ({
  getRecordingPermissionsAsync: jest.fn(async () => ({granted: perms.microphone})),
}));
jest.mock('expo-image-picker', () => ({
  getCameraPermissionsAsync: jest.fn(async () => ({granted: false})),
}));
jest.mock('../src/messenger/nativeCalls', () => ({nativeCalls: {diagnostics: jest.fn(async () => null)}}));
jest.mock('../src/messenger/device', () => ({thisDevice: {has: () => false, tokens: () => []}}));

import {askCallCheck, GAP_MS, MAX_PROMPTS, nextPrompt} from '../src/messenger/callCheck';
import {BRAND_KEY} from '../src/messenger/batteryGuide';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 17, 8);

describe('call check popup limits', () => {
  it('asks when something is off and nothing was asked before', () => {
    expect(nextPrompt(['battery'], null, T0)).toEqual({keys: ['battery'], asked: {count: 1, at: T0, keys: ['battery']}});
  });
  it('says nothing when everything is on', () => {
    expect(nextPrompt([], {count: 1, at: 0, keys: ['battery']}, T0)).toBeNull();
  });
  it('waits a day before the second popup, then stops after two', () => {
    expect(MAX_PROMPTS).toBe(2);
    expect(GAP_MS).toBe(DAY);
    const first = nextPrompt(['fullScreen'], null, T0)!.asked;
    expect(nextPrompt(['fullScreen'], first, T0 + DAY - 1)).toBeNull();
    const second = nextPrompt(['fullScreen'], first, T0 + DAY)!.asked;
    expect(second.count).toBe(2);
    // The phone keeps saying it's off (some phones misreport): no third popup, ever.
    expect(nextPrompt(['fullScreen'], second, T0 + 30 * DAY)).toBeNull();
  });
  it('something newly off starts again, right away', () => {
    const done = {count: 2, at: T0, keys: ['fullScreen']};
    expect(nextPrompt(['fullScreen', 'microphone'], done, T0 + 60_000)).toEqual({
      keys: ['fullScreen', 'microphone'],
      asked: {count: 1, at: T0 + 60_000, keys: ['fullScreen', 'microphone']},
    });
    // ...but a setting that went on and off again isn't new.
    expect(nextPrompt(['fullScreen'], done, T0 + 30 * DAY)).toBeNull();
  });
});

describe("the brand's background settings in the popup (their own count)", () => {
  it('asks about the brand line alone when the settings off were already asked about twice', () => {
    // The phone keeps misreporting full-screen calls (asked twice); the update brings the brand line.
    const done = {count: 2, at: T0, keys: ['fullScreen']};
    const first = nextPrompt(['fullScreen', BRAND_KEY], done, T0 + 5 * DAY)!;
    expect(first.keys).toEqual([BRAND_KEY]);
    // The settings' own count is left as it was.
    expect(first.asked).toEqual({count: 2, at: T0, keys: ['fullScreen'], brand: {count: 1, at: T0 + 5 * DAY}});
    expect(nextPrompt(['fullScreen', BRAND_KEY], first.asked, T0 + 5 * DAY + 60_000)).toBeNull();
    const second = nextPrompt(['fullScreen', BRAND_KEY], first.asked, T0 + 6 * DAY)!;
    expect(second.keys).toEqual([BRAND_KEY]);
    expect(second.asked.brand).toEqual({count: 2, at: T0 + 6 * DAY});
    // Twice for each, and no more.
    expect(nextPrompt(['fullScreen', BRAND_KEY], second.asked, T0 + 30 * DAY)).toBeNull();
  });

  it('asks about both together while both may be asked about', () => {
    const first = nextPrompt(['battery', BRAND_KEY], null, T0)!;
    expect(first).toEqual({
      keys: ['battery', BRAND_KEY],
      asked: {count: 1, at: T0, keys: ['battery'], brand: {count: 1, at: T0}},
    });
    expect(nextPrompt(['battery', BRAND_KEY], first.asked, T0 + DAY - 1)).toBeNull();
    const second = nextPrompt(['battery', BRAND_KEY], first.asked, T0 + DAY)!;
    expect(second.keys).toEqual(['battery', BRAND_KEY]);
    expect(nextPrompt(['battery', BRAND_KEY], second.asked, T0 + 30 * DAY)).toBeNull();
  });

  it('leaves the brand line out once it was asked about twice, and a newly off setting still asks', () => {
    const asked = {count: 0, at: 0, keys: [], brand: {count: 2, at: T0}};
    expect(nextPrompt([BRAND_KEY], asked, T0 + 30 * DAY)).toBeNull();
    expect(nextPrompt(['microphone', BRAND_KEY], asked, T0 + 60_000)).toEqual({
      keys: ['microphone'],
      asked: {count: 1, at: T0 + 60_000, keys: ['microphone'], brand: {count: 2, at: T0}},
    });
  });

  it('keeps its own day apart: a setting newly off asks at once without the brand line', () => {
    const first = nextPrompt([BRAND_KEY], null, T0)!;
    expect(first.keys).toEqual([BRAND_KEY]);
    const next = nextPrompt(['notifications', BRAND_KEY], first.asked, T0 + 60_000)!;
    expect(next.keys).toEqual(['notifications']);
    expect(next.asked.brand).toEqual({count: 1, at: T0});
  });
});

describe('askCallCheck', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    perms.notifications = false;
    perms.microphone = true;
  });
  it('shows what is off, at most twice', async () => {
    const shown: string[][] = [];
    const show = async (titles: string[]) => void shown.push(titles);
    expect(await askCallCheck(show, T0)).toBe(true);
    expect(shown).toEqual([['Notifications']]);
    expect(await askCallCheck(show, T0 + 60_000)).toBe(false);
    expect(await askCallCheck(show, T0 + DAY)).toBe(true);
    expect(await askCallCheck(show, T0 + 3 * DAY)).toBe(false);
    expect(shown).toHaveLength(2);
  });
  it("doesn't ask when everything that matters is on (the camera is optional)", async () => {
    perms.notifications = true;
    const show = jest.fn(async () => {});
    expect(await askCallCheck(show, T0)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });
});
