const mockErp = jest.fn();
let mockSession = {sid: 'sid', user: 'driver@x'};
const mockFiles: Record<string, string> = {};
jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@react-native-community/netinfo', () => ({addEventListener: jest.fn()}));
jest.mock('expo-location', () => ({requestForegroundPermissionsAsync: async () => ({status: 'denied'})}));
jest.mock('react-native-blob-util', () => ({
  fs: {
    dirs: {DocumentDir: '/docs'},
    mkdir: async () => {},
    writeFile: async (p: string, d: string) => {
      mockFiles[p] = d;
    },
    readFile: async (p: string) => mockFiles[p],
    exists: async (p: string) => p in mockFiles,
    unlink: async (p: string) => {
      delete mockFiles[p];
    },
  },
}));
jest.mock('../src/messenger/session', () => ({currentSession: () => mockSession, erpCall: (...a: unknown[]) => mockErp(...a)}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));

import {flushTaps, tapStep, uploadProof, waitingPhotos, waitingTaps} from '../src/messenger/deliveries';

const offline = Object.assign(new Error('No connection. Check your network.'), {status: 0});

describe('delivery cards offline', () => {
  beforeEach(() => mockErp.mockReset());

  it('keeps a tap made with no network and sends it once the network is back', async () => {
    mockErp.mockRejectedValueOnce(offline);
    const r = await tapStep('DN-1', 'Warehouse In');
    expect(r.sent).toBe(false);
    expect(waitingTaps('DN-1').map(t => t.step)).toEqual(['Warehouse In']);
    mockErp.mockResolvedValue({message: {name: 'DTL-1'}});
    expect((await flushTaps()).ok).toBe(true);
    expect(waitingTaps('DN-1')).toEqual([]);
    expect(mockErp.mock.calls.at(-1)![1].doc).toMatchObject({doctype: 'Delivery Trip Log', delivery_note: 'DN-1', step: 'Warehouse In'});
  });

  it('a resent tap ERP already has counts as sent', async () => {
    mockErp.mockRejectedValueOnce(Object.assign(new Error('Already recorded: x'), {status: 417}));
    const r = await tapStep('DN-2', 'Site In');
    expect(r.refused).toEqual([]);
    expect(waitingTaps('DN-2')).toEqual([]);
  });

  it('a photo waits on the phone; a retry only attaches it if the record was made', async () => {
    mockErp.mockResolvedValueOnce({message: {name: 'DNP-9'}}).mockRejectedValueOnce(offline);
    const r = await uploadProof('DN-3', 'Delivered photo', 'BASE64');
    expect(r.sent).toBe(false);
    expect(waitingPhotos('DN-3')).toHaveLength(1);
    expect(waitingPhotos('DN-3')[0].proof).toBe('DNP-9');
    mockErp.mockResolvedValue({message: {}});
    expect((await flushTaps()).ok).toBe(true);
    const last = mockErp.mock.calls.at(-1)!;
    expect(last[0]).toBe('frappe.client.attach_file');
    expect(last[1]).toMatchObject({docname: 'DNP-9', filedata: 'BASE64', docfield: 'image'});
    expect(mockErp.mock.calls.filter(c => c[0] === 'frappe.client.insert')).toHaveLength(1);
    expect(waitingPhotos('DN-3')).toEqual([]);
    expect(Object.keys(mockFiles)).toEqual([]);
  });

  it('loaded and unloaded photos are saved as their own kind, under their own file name', async () => {
    for (const [kind, slug] of [['Loaded photo', 'loaded'], ['Unloaded photo', 'unloaded']] as const) {
      mockErp.mockReset();
      mockErp.mockResolvedValueOnce({message: {name: 'DNP-1'}}).mockResolvedValue({message: {}});
      expect((await uploadProof('DN-5', kind, 'B')).sent).toBe(true);
      expect(mockErp.mock.calls[0][1].doc).toMatchObject({doctype: 'Delivery Note Proof', delivery_note: 'DN-5', kind});
      expect(mockErp.mock.calls[1][1].filename).toMatch(new RegExp(`^DN-5-${slug}-\\d+\\.jpg$`));
    }
  });

  it('a photo ERP refuses (cancelled note) is dropped and reported', async () => {
    mockErp.mockRejectedValueOnce(Object.assign(new Error('Delivery note DN-4 is not submitted (or was cancelled).'), {status: 417}));
    const r = await uploadProof('DN-4', 'Signed delivery note', 'B');
    expect(r.refused[0]).toMatch(/cancelled/);
    expect(waitingPhotos('DN-4')).toEqual([]);
  });

  it("the next driver on the same phone never sends or sees the last one's steps", async () => {
    mockErp.mockRejectedValueOnce(offline);
    await tapStep('DN-5', 'Warehouse In');
    mockSession = {sid: 'sid2', user: 'other@x'};
    mockErp.mockReset().mockResolvedValue({message: {}});
    expect(waitingTaps('DN-5')).toEqual([]);
    await flushTaps();
    expect(mockErp).not.toHaveBeenCalled();
    mockSession = {sid: 'sid3', user: 'driver@x'};
    await flushTaps();
    expect(mockErp.mock.calls[0][1].doc).toMatchObject({delivery_note: 'DN-5', step: 'Warehouse In'});
    expect(waitingTaps('DN-5')).toEqual([]);
  });

  it('a step tapped while another is being sent goes in the same run', async () => {
    let release = (_: unknown) => {};
    mockErp.mockImplementationOnce(() => new Promise(r => (release = r))).mockResolvedValue({message: {}});
    const first = tapStep('DN-6', 'Warehouse In');
    while (!mockErp.mock.calls.length) await new Promise(r => setTimeout(r, 1));
    const second = tapStep('DN-6', 'Warehouse Out');
    while (waitingTaps('DN-6').length < 2) await new Promise(r => setTimeout(r, 1));
    release({message: {}});
    await Promise.all([first, second]);
    expect(waitingTaps('DN-6')).toEqual([]);
    expect(mockErp.mock.calls.map(c => c[1].doc.step)).toEqual(['Warehouse In', 'Warehouse Out']);
  });
});
