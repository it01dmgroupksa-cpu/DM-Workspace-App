import {nameFor, offerName} from '../src/appName';

describe('app name', () => {
  it('is Durar only on Android builds from versionCode 3', () => {
    expect(nameFor('android', {versionCode: 3})).toBe('Durar');
    expect(nameFor('android', {versionCode: 2})).toBe('DM Workspace');
    expect(nameFor('android', null)).toBe('DM Workspace');
    expect(nameFor('ios', {versionCode: 9})).toBe('DM Workspace');
  });
  it('names an offered APK by its versionCode', () => {
    expect(offerName(3)).toBe('Durar');
    expect(offerName(2)).toBe('DM Workspace');
  });
});
