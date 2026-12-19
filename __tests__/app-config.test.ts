import {describe, expect, it} from '@jest/globals';

// app.config.js only adds the update number (src/release.json) to app.json's config, so every published update
// carries it in its manifest; everything else (runtime versions, updates URL, plugins) stays exactly as app.json says.
const makeConfig = require('../app.config.js');
const release = require('../src/release.json');

describe('app.config.js', () => {
  it('adds extra.updateNumber from src/release.json and changes nothing else', () => {
    const base = {
      name: 'App',
      runtimeVersion: '2',
      ios: {runtimeVersion: '3'},
      updates: {url: 'https://u.expo.dev/x'},
      plugins: ['expo-audio'],
      extra: {eas: {projectId: 'p'}},
    };
    const out = makeConfig({config: JSON.parse(JSON.stringify(base))});
    expect(Number.isInteger(release.updateNumber)).toBe(true);
    expect(out).toEqual({...base, extra: {eas: {projectId: 'p'}, updateNumber: release.updateNumber}});
  });

  it('works without extra in app.json', () => {
    expect(makeConfig({config: {name: 'App'}})).toEqual({name: 'App', extra: {updateNumber: release.updateNumber}});
  });
});
