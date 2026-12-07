import {beforeEach, describe, expect, it, jest} from '@jest/globals';

// An approval card's PDF on Android (downloads.ts openErpPdf): ERP's PDF goes into the app's
// cache and opens in the phone's PDF viewer, because Android's WebView can't show a PDF.

jest.mock('react-native', () => ({Platform: {OS: 'android'}, Alert: {alert: jest.fn()}, Share: {share: jest.fn()}}));
jest.mock('../src/messenger/i18n', () => ({t: (key: string) => key}));

type Reply = {status: number; headers: Record<string, string>} | Error;
let mockReply: Reply = {status: 200, headers: {'Content-Type': 'application/pdf'}};
const mockCalls: {fetched: [string, string, string][]; opened: [string, string][]; unlinked: string[]} = {fetched: [], opened: [], unlinked: []};
let mockNoApp = false;
jest.mock('react-native-blob-util', () => ({
  fs: {
    dirs: {CacheDir: '/cache'},
    unlink: async (p: string) => {
      mockCalls.unlinked.push(p);
    },
    mkdir: async () => {},
  },
  config: ({path}: {path: string}) => ({
    fetch: async (method: string, url: string) => {
      mockCalls.fetched.push([method, url, path]);
      if (mockReply instanceof Error) throw mockReply;
      const reply = mockReply;
      return {info: () => reply};
    },
  }),
  android: {
    actionViewIntent: async (path: string, mime: string) => {
      if (mockNoApp) throw new Error('No Activity found');
      mockCalls.opened.push([path, mime]);
    },
  },
}));

import {openErpPdf} from '../src/messenger/downloads';

const URL = 'https://erp.example/api/method/frappe.utils.print_format.download_pdf?doctype=Sales%20Order&name=SO-1&no_letterhead=0&sid=s1';

describe("an approval card's PDF on Android", () => {
  beforeEach(() => {
    mockReply = {status: 200, headers: {'Content-Type': 'application/pdf'}};
    mockNoApp = false;
    mockCalls.fetched = [];
    mockCalls.opened = [];
    mockCalls.unlinked = [];
  });

  it("downloads ERP's PDF into the cache and opens it in the phone's PDF viewer", async () => {
    await expect(openErpPdf(URL, 'SO-DM/2026:1')).resolves.toBe('');
    expect(mockCalls.unlinked).toEqual(['/cache/doc-pdf']); // only the latest is kept
    expect(mockCalls.fetched).toEqual([['GET', URL, '/cache/doc-pdf/SO-DM_2026_1.pdf']]);
    expect(mockCalls.opened).toEqual([['/cache/doc-pdf/SO-DM_2026_1.pdf', 'application/pdf']]);
  });

  it('opens nothing when ERP answers with something other than a PDF', async () => {
    // A signed-out session gets ERP's login page (HTML) or a 403, not a PDF.
    mockReply = {status: 200, headers: {'content-type': 'text/html; charset=utf-8'}};
    await expect(openErpPdf(URL, 'SO-1')).resolves.toBe('failed');
    mockReply = {status: 403, headers: {'Content-Type': 'application/json'}};
    await expect(openErpPdf(URL, 'SO-1')).resolves.toBe('failed');
    mockReply = new Error('timeout');
    await expect(openErpPdf(URL, 'SO-1')).resolves.toBe('failed');
    expect(mockCalls.opened).toEqual([]);
  });

  it('says so when no app on the phone opens PDFs', async () => {
    mockNoApp = true;
    await expect(openErpPdf(URL, 'SO-1')).resolves.toBe('no-app');
  });
});
