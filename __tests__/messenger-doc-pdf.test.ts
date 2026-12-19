import {beforeEach, describe, expect, it, jest} from '@jest/globals';

// An approval card's PDF on Android (downloads.ts loadErpPdfViewer): ERP's PDF opens in Messenger's own
// PDF viewer (the panel's viewer page), with the PDF handed to the page, not in another app.

jest.mock('react-native', () => ({Platform: {OS: 'android'}, Alert: {alert: jest.fn()}, Share: {share: jest.fn()}}));
jest.mock('../src/messenger/i18n', () => ({t: (key: string) => key}));

type Reply = {status: number; headers: Record<string, string>} | Error;
let mockReply: Reply = {status: 200, headers: {'Content-Type': 'application/pdf'}};
const mockCalls: {fetched: [string, string, string][]; read: string[]; unlinked: string[]} = {fetched: [], read: [], unlinked: []};
jest.mock('react-native-blob-util', () => ({
  fs: {
    dirs: {CacheDir: '/cache'},
    unlink: async (p: string) => {
      mockCalls.unlinked.push(p);
    },
    mkdir: async () => {},
    readFile: async (p: string, encoding: string) => {
      mockCalls.read.push(`${p} ${encoding}`);
      return 'JVBERi0xLjQK\n';
    },
  },
  config: ({path}: {path: string}) => ({
    fetch: async (method: string, url: string) => {
      mockCalls.fetched.push([method, url, path]);
      if (mockReply instanceof Error) throw mockReply;
      const reply = mockReply;
      return {info: () => reply};
    },
  }),
}));

import {ERP_PDF_VIEWER, loadErpPdfViewer, pdfViewerHtml, dropErpPdf} from '../src/messenger/downloads';

const URL = 'https://erp.example/api/method/frappe.utils.print_format.download_pdf?doctype=Sales%20Order&name=SO-1&no_letterhead=0&sid=s1';
const PAGE = '<!doctype html>\n<html><head><meta charset="utf-8"><script type="module" src="/api/messenger/v1/pdf/viewer.mjs"></script></head><body></body></html>';
let pageReply: {ok: boolean; text: () => Promise<string>} | Error = {ok: true, text: async () => PAGE};
const pageCalls: string[] = [];
(globalThis as any).fetch = async (url: string) => {
  pageCalls.push(url);
  if (pageReply instanceof Error) throw pageReply;
  return pageReply;
};

describe("an approval card's PDF on Android", () => {
  beforeEach(() => {
    mockReply = {status: 200, headers: {'Content-Type': 'application/pdf'}};
    pageReply = {ok: true, text: async () => PAGE};
    pageCalls.length = 0;
    mockCalls.fetched = [];
    mockCalls.read = [];
    mockCalls.unlinked = [];
  });

  it("opens ERP's PDF in Messenger's PDF viewer page, served from the panel", async () => {
    const page = await loadErpPdfViewer(URL, 'SO-DM/2026:1', 'en');
    expect(ERP_PDF_VIEWER).toBe('https://panel.durar.ai/api/messenger/v1/files/erp-document/view');
    expect(pageCalls).toEqual([ERP_PDF_VIEWER]);
    expect(mockCalls.fetched).toEqual([['GET', URL, '/cache/share/doc-pdf/SO-DM_2026_1.pdf']]);
    expect(mockCalls.read).toEqual(['/cache/share/doc-pdf/SO-DM_2026_1.pdf base64']);
    expect(page?.baseUrl).toBe(ERP_PDF_VIEWER); // the viewer's scripts and pdf.js load from the panel
    // The PDF is in the page, before the viewer's own script, so the viewer always finds it.
    const html = page!.html;
    expect(html.indexOf('"JVBERi0xLjQK"')).toBeGreaterThan(0);
    expect(html.indexOf('"JVBERi0xLjQK"')).toBeLessThan(html.indexOf('viewer.mjs'));
    // The PDF stays in the app's cache only while its viewer is open (Share, Download); closing it removes it.
    expect(mockCalls.unlinked).toEqual(['/cache/share/doc-pdf']);
    expect((await loadErpPdfViewer(URL, 'SO-DM/2026/1', 'en'))?.path).toBe('/cache/share/doc-pdf/SO-DM_2026_1.pdf');
    mockCalls.unlinked = [];
    await dropErpPdf();
    expect(mockCalls.unlinked).toEqual(['/cache/share/doc-pdf']);
    expect((await loadErpPdfViewer(URL, 'SO-1', 'ar'))?.baseUrl).toBe(ERP_PDF_VIEWER + '?lang=ar');
  });

  it("the page's request for the file gets the PDF; any other request goes out as usual", async () => {
    const html = pdfViewerHtml(PAGE, 'JVBERi0x');
    const shim = html.match(/<script>([\s\S]*?)<\/script>/)![1];
    const sent: string[] = [];
    class FakeResponse {
      constructor(
        public body: Uint8Array,
        public init: {status: number; headers: Record<string, string>},
      ) {}
    }
    const win: any = {fetch: async (u: string) => (sent.push(u), 'network')};
    // eslint-disable-next-line no-new-func -- runs the page's fetch shim as the WebView would
    new Function('window', 'atob', 'Response', 'Promise', shim)(win, (s: string) => Buffer.from(s, 'base64').toString('binary'), FakeResponse, Promise);
    const res: any = await win.fetch('/api/messenger/v1/files/erp-document?t=', {headers: {'X-Durar-View': 'pdf'}});
    expect(Buffer.from(res.body).toString('latin1')).toBe('%PDF-1');
    expect(res.init).toEqual({status: 200, headers: {'Content-Type': 'application/pdf'}}); // no Print header
    await expect(win.fetch('/api/messenger/v1/pdf/pdf.worker.min.mjs')).resolves.toBe('network');
    expect(sent).toEqual(['/api/messenger/v1/pdf/pdf.worker.min.mjs']);
  });

  it('refuses a page that is not the viewer, or data that is not base64', () => {
    expect(pdfViewerHtml('<html><body></body></html>', 'JVBERi0x')).toBe('');
    expect(pdfViewerHtml(PAGE, '"</script><script>alert(1)')).toBe('');
    expect(pdfViewerHtml(PAGE, '')).toBe('');
  });

  it('opens nothing when ERP sends no PDF or the viewer page does not load', async () => {
    // A signed-out session gets ERP's login page (HTML) or a 403, not a PDF.
    mockReply = {status: 200, headers: {'content-type': 'text/html; charset=utf-8'}};
    await expect(loadErpPdfViewer(URL, 'SO-1', 'en')).resolves.toBeNull();
    mockReply = {status: 403, headers: {'Content-Type': 'application/json'}};
    await expect(loadErpPdfViewer(URL, 'SO-1', 'en')).resolves.toBeNull();
    mockReply = new Error('timeout');
    await expect(loadErpPdfViewer(URL, 'SO-1', 'en')).resolves.toBeNull();
    mockReply = {status: 200, headers: {'Content-Type': 'application/pdf'}};
    pageReply = {ok: false, text: async () => 'Bad gateway'};
    await expect(loadErpPdfViewer(URL, 'SO-1', 'en')).resolves.toBeNull();
    pageReply = new Error('offline');
    await expect(loadErpPdfViewer(URL, 'SO-1', 'en')).resolves.toBeNull();
    expect(mockCalls.read).toEqual([]);
  });
});
