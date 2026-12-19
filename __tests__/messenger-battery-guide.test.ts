import {afterAll, beforeAll, beforeEach, describe, expect, it, jest} from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {Platform} from 'react-native';

// The background settings guide (Android): phone brands that stop apps in the background, their
// steps, and the call check's line and popup for them, within the popup's own limits (at most
// twice, a day apart), until the person says the steps are done.

const mockDevice: {manufacturer: string | null; brand: string | null} = {manufacturer: 'Xiaomi', brand: 'Redmi'};
jest.mock('expo-device', () => ({
  get manufacturer() {
    return mockDevice.manufacturer;
  },
  get brand() {
    return mockDevice.brand;
  },
}));
// An Android build without the native call check (null): only the brand's line is known.
jest.mock('../src/messenger/nativeCalls', () => ({nativeCalls: {diagnostics: jest.fn(async () => null)}}));
jest.mock('../src/messenger/device', () => ({thisDevice: {has: () => false, tokens: () => []}}));
jest.mock('expo-notifications', () => ({getPermissionsAsync: jest.fn(async () => ({granted: true}))}));
jest.mock('expo-audio', () => ({getRecordingPermissionsAsync: jest.fn(async () => ({granted: true}))}));
jest.mock('expo-image-picker', () => ({getCameraPermissionsAsync: jest.fn(async () => ({granted: true}))}));

import {
  BRAND_KEY,
  brandCheck,
  brandLabel,
  brandOf,
  guideDone,
  setGuideDone,
  STEPS,
  thisPhone,
} from '../src/messenger/batteryGuide';
import {askCallCheck, currentChecks, needsPrompt} from '../src/messenger/callCheck';
import {setLanguageForTests, t} from '../src/messenger/i18n';

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 17, 8);
const realOS = Platform.OS;
beforeAll(() => {
  Object.defineProperty(Platform, 'OS', {value: 'android', configurable: true});
});
afterAll(() => {
  Object.defineProperty(Platform, 'OS', {value: realOS, configurable: true});
});
beforeEach(async () => {
  await AsyncStorage.clear();
  mockDevice.manufacturer = 'Xiaomi';
  mockDevice.brand = 'Redmi';
});

describe('phone brands', () => {
  it.each([
    ['Xiaomi', 'Redmi', 'xiaomi', 'Redmi'],
    ['Xiaomi', 'POCO', 'xiaomi', 'POCO'],
    ['Xiaomi', 'Xiaomi', 'xiaomi', 'Xiaomi'],
    ['OPPO', 'OPPO', 'oppo', 'OPPO'],
    ['realme', 'realme', 'realme', 'realme'],
    ['vivo', 'iQOO', 'vivo', 'iQOO'],
    ['HUAWEI', 'HUAWEI', 'huawei', 'Huawei'],
    ['HONOR', 'HONOR', 'honor', 'HONOR'],
    ['samsung', 'samsung', 'samsung', 'Samsung'],
    ['OnePlus', 'OnePlus', 'oneplus', 'OnePlus'],
  ])('%s %s is %s', (manufacturer, brand, family, label) => {
    const found = brandOf(manufacturer, brand);
    expect(found).toBe(family);
    expect(brandLabel(found!, brand)).toBe(label);
  });

  it('leaves other phones, iPhones and unknown makers alone', () => {
    expect(brandOf('Google', 'google')).toBeNull();
    expect(brandOf('motorola', 'motorola')).toBeNull();
    expect(brandOf(null, null)).toBeNull();
    // Not a word match: "Xiaomini" is not Xiaomi.
    expect(brandOf('Xiaomini', '')).toBeNull();
    expect(thisPhone('ios', {manufacturer: 'Apple', brand: 'Apple'} as any)).toBeNull();
    expect(thisPhone('android', {manufacturer: 'Google', brand: 'google'} as any)).toBeNull();
    expect(thisPhone('android', {manufacturer: 'Xiaomi', brand: 'POCO'} as any)).toEqual({
      brand: 'xiaomi',
      label: 'POCO',
    });
  });

  it('has steps for every brand, in English and Arabic, naming the app', () => {
    try {
      for (const steps of Object.values(STEPS)) {
        expect(steps.length).toBeGreaterThanOrEqual(2);
        for (const key of steps) {
          setLanguageForTests('en');
          const en = t(key, {app: 'Durar'});
          setLanguageForTests('ar');
          const ar = t(key, {app: 'Durar'});
          expect(en).not.toBe(key);
          expect(ar).toMatch(/[\u0600-\u06FF]/);
          expect(`${en} ${ar}`).not.toContain('{app}');
        }
      }
    } finally {
      setLanguageForTests('en');
    }
  });
});

describe('the call check line', () => {
  it('is amber until the steps are done, then green; kept for that brand only', async () => {
    const phone = thisPhone();
    expect(phone).toEqual({brand: 'xiaomi', label: 'Redmi'});
    expect(await brandCheck(phone)).toMatchObject({key: BRAND_KEY, level: 'warn', title: 'Redmi background settings'});
    await setGuideDone('xiaomi', true, T0);
    expect(await guideDone('xiaomi')).toBe(true);
    expect(await brandCheck(phone)).toMatchObject({level: 'ok'});
    // A new phone of another brand (the same account): its own steps again.
    expect(await guideDone('samsung')).toBe(false);
    await setGuideDone('xiaomi', false);
    expect(await guideDone('xiaomi')).toBe(false);
  });

  it('is not there on other phones', async () => {
    expect(await brandCheck(null)).toBeNull();
    mockDevice.manufacturer = 'Google';
    mockDevice.brand = 'google';
    expect(await currentChecks()).toBeNull();
  });

  it('counts for the popup while amber, like the switchable settings that are off', () => {
    expect(needsPrompt({key: BRAND_KEY, level: 'warn'})).toBe(true);
    expect(needsPrompt({key: BRAND_KEY, level: 'ok'})).toBe(false);
    expect(needsPrompt({key: 'battery', level: 'bad'})).toBe(true);
    // Other amber lines (a quiet ring volume) never ask.
    expect(needsPrompt({key: 'volume', level: 'warn'})).toBe(false);
    expect(needsPrompt({key: 'ringer', level: 'bad'})).toBe(false);
  });

  it("shows on builds without the native call check", async () => {
    const list = await currentChecks();
    expect(list?.map(c => c.key)).toEqual([BRAND_KEY]);
  });
});

describe('the popup', () => {
  it('asks at most twice, a day apart, and stops once the steps are done', async () => {
    const shown: string[][] = [];
    const show = async (_titles: string[], keys: string[]) => void shown.push(keys);
    expect(await askCallCheck(show, T0)).toBe(true);
    expect(shown).toEqual([[BRAND_KEY]]);
    expect(await askCallCheck(show, T0 + 60_000)).toBe(false);
    expect(await askCallCheck(show, T0 + DAY)).toBe(true);
    expect(await askCallCheck(show, T0 + 3 * DAY)).toBe(false);
    expect(shown).toHaveLength(2);
  });

  it("doesn't bring back a setting the phone keeps misreporting, already asked about twice", async () => {
    const {nativeCalls} = require('../src/messenger/nativeCalls');
    const all = {
      notifications: true,
      callAlerts: true,
      fullScreen: true,
      microphone: true,
      camera: true,
      battery: true,
      ringer: 'normal',
      ringVolume: 5,
      ringVolumeMax: 7,
      dnd: false,
      device: 'Redmi Note',
      android: '14',
      is64bit: true,
      lastRing: '',
      appVersion: '1.4',
    };
    // A build with the native call check that says full-screen calls are off (they are on).
    nativeCalls.diagnostics.mockResolvedValue({...all, fullScreen: false});
    try {
      await AsyncStorage.setItem('messenger.callCheckPrompt', JSON.stringify({count: 2, at: T0, keys: ['fullScreen']}));
      const shown: string[][] = [];
      const show = async (_titles: string[], keys: string[]) => void shown.push(keys);
      expect(await askCallCheck(show, T0 + 5 * DAY)).toBe(true);
      expect(await askCallCheck(show, T0 + 6 * DAY)).toBe(true);
      expect(await askCallCheck(show, T0 + 30 * DAY)).toBe(false);
      // Only the brand line, so the popup is the guide's own (ChatsScreen), not the call check's.
      expect(shown).toEqual([[BRAND_KEY], [BRAND_KEY]]);
    } finally {
      nativeCalls.diagnostics.mockResolvedValue(null);
    }
  });

  it('never asks after "I\'ve done these steps"', async () => {
    await setGuideDone('xiaomi', true, T0);
    const show = jest.fn(async () => {});
    expect(await askCallCheck(show, T0)).toBe(false);
    expect(show).not.toHaveBeenCalled();
  });
});
