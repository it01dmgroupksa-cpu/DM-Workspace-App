import {describe, expect, it} from '@jest/globals';
import {
  cleanDiagnostics,
  problemReportUrl,
  SCREENSHOT_MAX_CHARS,
  sendProblemReport,
  TEXT_MAX,
} from '../src/messenger/problemReport';
import {manifestUpdateNumber, UPDATE_NUMBER} from '../src/messenger/release';
import release from '../src/release.json';

const REPORT = 'https://panel.example/api/messenger/v1/app-errors?t=abc';

function deps(status = 200, url: string | null = REPORT) {
  const posts: {url: string; body: any}[] = [];
  return {
    posts,
    d: {
      url: () => url,
      device: async () => 'device-1',
      post: async (u: string, body: string) => {
        posts.push({url: u, body: JSON.parse(body)});
        return {ok: status >= 200 && status < 300, status};
      },
      about: () => ({platform: 'android', version: '1.4', update: 'u-1', updateNumber: 9}),
    },
  };
}

describe('report a problem', () => {
  it('sends to the error report link, one path over', () => {
    expect(problemReportUrl(REPORT)).toBe('https://panel.example/api/messenger/v1/problem-reports?t=abc');
    expect(problemReportUrl(null)).toBeNull();
  });

  it('keeps diagnostics to what the panel takes', () => {
    const many = Object.fromEntries(Array.from({length: 70}, (_, i) => [`k${i}`, i]));
    expect(Object.keys(cleanDiagnostics(many))).toHaveLength(60);
    expect(
      cleanDiagnostics({
        a: 'x'.repeat(5000),
        b: Infinity,
        c: true,
        d: Array.from({length: 50}, (_, i) => i),
        e: {nested: 1},
        f: undefined,
      }),
    ).toEqual({
      a: 'x'.repeat(4000),
      b: null,
      c: true,
      d: Array.from({length: 40}, (_, i) => String(i + 10)),
      e: '{"nested":1}',
      f: null,
    });
  });

  it('sends the text, the screenshot and the diagnostics with what the phone is', async () => {
    const {d, posts} = deps();
    const result = await sendProblemReport(
      {text: `  ${'y'.repeat(TEXT_MAX + 10)}  `, screenshot: {base64: 'AAAA', mime: 'image/png'}, diagnostics: {network: 'wifi'}},
      d,
    );
    expect(result).toBe('sent');
    expect(posts[0].url).toContain('/problem-reports?t=abc');
    expect(posts[0].body).toEqual({
      device: 'device-1',
      platform: 'android',
      version: '1.4',
      update: 'u-1',
      updateNumber: 9,
      text: 'y'.repeat(TEXT_MAX),
      screenshot: {base64: 'AAAA', mime: 'image/png'},
      diagnostics: {network: 'wifi'},
    });
  });

  it('leaves the screenshot out when none was picked', async () => {
    const {d, posts} = deps();
    await sendProblemReport({text: 'Calls drop', diagnostics: {}}, d);
    expect(posts[0].body).not.toHaveProperty('screenshot');
  });

  it('says what went wrong', async () => {
    const result = async (status: number) => sendProblemReport({text: 'x', diagnostics: {}}, deps(status).d);
    expect(await result(404)).toBe('unsupported');
    expect(await result(429)).toBe('busy');
    expect(await result(413)).toBe('tooLarge');
    expect(await result(401)).toBe('signedOut');
    expect(await result(400)).toBe('refused');
    expect(await result(502)).toBe('offline');
    expect(await sendProblemReport({text: 'x', diagnostics: {}}, deps(200, null).d)).toBe('signedOut');
    const offline = {...deps().d, post: async () => Promise.reject(new Error('network'))};
    expect(await sendProblemReport({text: 'x', diagnostics: {}}, offline)).toBe('offline');
  });

  it('uses the saved link once the error log has loaded it (right after the app starts)', async () => {
    const {d, posts} = deps();
    let url: string | null = null;
    const starting = {
      ...d,
      url: () => url,
      device: async () => {
        url = REPORT; // the error log's load() read the saved link
        return 'device-1';
      },
    };
    expect(await sendProblemReport({text: 'x', diagnostics: {}}, starting)).toBe('sent');
    expect(posts[0].url).toBe('https://panel.example/api/messenger/v1/problem-reports?t=abc');
  });

  it('refuses a picture too big before sending it', async () => {
    const {d, posts} = deps();
    const big = {base64: 'A'.repeat(SCREENSHOT_MAX_CHARS + 1), mime: 'image/jpeg'};
    expect(await sendProblemReport({text: 'x', screenshot: big, diagnostics: {}}, d)).toBe('tooLarge');
    expect(posts).toHaveLength(0);
  });
});

describe('update number', () => {
  it('comes from src/release.json', () => {
    expect(UPDATE_NUMBER).toBe(release.updateNumber);
    expect(Number.isInteger(UPDATE_NUMBER)).toBe(true);
  });

  it('reads a downloaded update number from its manifest', () => {
    expect(manifestUpdateNumber({manifest: {extra: {expoClient: {extra: {updateNumber: 43}}}}})).toBe(43);
    expect(manifestUpdateNumber({manifest: {extra: {updateNumber: 12}}})).toBe(12);
    expect(manifestUpdateNumber({manifest: {extra: {expoClient: {extra: {updateNumber: 'x'}}}}})).toBeNull();
    expect(manifestUpdateNumber({manifest: {}})).toBeNull();
    expect(manifestUpdateNumber(undefined)).toBeNull();
  });
});
