import {beforeEach, describe, expect, it, jest} from '@jest/globals';

const mockLog = jest.fn();
let mockFiles: Record<string, string> = {};
jest.mock('../src/messenger/errorLog', () => ({logError: (...a: unknown[]) => mockLog(...a)}));
jest.mock('../src/messenger/navigation', () => ({navigationRef: {isReady: () => true, getCurrentRoute: () => ({name: 'Chat', params: {id: 'secret'}})}}));
jest.mock('react-native-blob-util', () => ({
  __esModule: true,
  default: {
    fs: {
      ls: async () => Object.keys(mockFiles).filter(k => k !== 'status'),
      readFile: async (path: string) => {
        const id = path.endsWith('/status') ? 'status' : path.split('/')[4];
        if (!mockFiles[id]) throw new Error('ENOENT');
        return mockFiles[id];
      },
    },
  },
}));

import {AppState, Platform} from 'react-native';
import {busyThreads, loadedParts, parseStat, parseWakes, startBackgroundCpu} from '../src/messenger/backgroundCpu';

const stat = (id: number, name: string, utime: number, stime = 0) => `${id} (${name}) S 1 1 0 0 -1 4194304 100 0 0 0 ${utime} ${stime} 0 0 20 0 90 0 1 1 1`;
const threads = (list: [number, string, number][]) => new Map(list.map(([id, name, ticks]) => [String(id), {name, ticks}] as const));

beforeEach(() => mockLog.mockClear());

describe('processor time in the background', () => {
  it('reads a thread name with spaces and brackets, and both kinds of time', () => {
    expect(parseStat(stat(7, 'Chrome (IO) x', 120, 30))).toEqual({name: 'Chrome (IO) x', ticks: 150});
    expect(parseStat('')).toBeNull();
  });

  it('names the busiest threads, a new one counted whole', () => {
    const before = {at: 0, threads: threads([[1, 'main', 1000], [2, 'mqt_v_js', 500]])};
    const after = {at: 300_000, threads: threads([[1, 'main', 1100], [2, 'mqt_v_js', 2500], [3, 'RenderThread', 100]])};
    expect(busyThreads(before, after)).toEqual({percent: 7.3, awaySeconds: 300, cpuSeconds: 22, top: 'mqt_v_js 20.0s, main 1.0s, RenderThread 1.0s'});
  });

  it('says nothing after a short time away', () => {
    const before = {at: 0, threads: threads([[1, 'main', 0]])};
    expect(busyThreads(before, {at: 60_000, threads: threads([[1, 'main', 5000]])})).toBeNull();
  });

  it('reads wake-ups, and the parts of the app that were loaded', () => {
    expect(parseWakes('voluntary_ctxt_switches:\t12\nnonvoluntary_ctxt_switches:\t99')).toBe(12);
    expect(parseWakes('')).toBeNull();
    expect(loadedParts(threads([[1, 'main', 0], [2, 'ExoPlayer:Playb', 0], [3, 'worker_thread -', 0]]))).toBe('player, call');
  });

  it('compares leaving with coming back, once each time', async () => {
    let change: (s: string) => Promise<void> = async () => {};
    jest.spyOn(AppState, 'addEventListener').mockImplementation(((_: string, fn: any) => ((change = fn), {remove() {}})) as any);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const os = Platform.OS;
    (Platform as any).OS = 'android';
    try {
      startBackgroundCpu();
      // A quiet time away first: not reported, but kept to compare with.
      mockFiles = {'1': stat(1, 'main', 100), status: 'Name:\tmain\nvoluntary_ctxt_switches:\t1000\n'};
      await change('background');
      await new Promise(resolve => setImmediate(resolve));
      clock.mockReturnValue(1_400_000);
      mockFiles = {'1': stat(1, 'main', 140), status: 'voluntary_ctxt_switches:\t1400\n'};
      await change('active');
      expect(mockLog).not.toHaveBeenCalled();
      clock.mockReturnValue(1_000_000);
      mockFiles = {'1': stat(1, 'mqt_v_js', 100), '9': stat(9, 'Chrome_IOThread', 5), status: 'voluntary_ctxt_switches:\t2000\nnonvoluntary_ctxt_switches:\t9\n'};
      await change('background');
      await new Promise(resolve => setImmediate(resolve));
      clock.mockReturnValue(1_300_000);
      mockFiles = {'1': stat(1, 'mqt_v_js', 2100), status: 'voluntary_ctxt_switches:\t20000\n'};
      await change('active');
      await change('active');
      expect(mockLog).toHaveBeenCalledTimes(1);
      expect(mockLog.mock.calls[0][2]).toMatchObject({percent: 6.7, top: 'mqt_v_js 20.0s', wakesPerSecond: 60, screen: 'Chat', loaded: 'web page'});
      expect((mockLog.mock.calls[0][2] as any).lastQuiet).toMatch(/^0\.1%, 1 wakes\/s, Chat, nothing loaded/);
      expect(JSON.stringify(mockLog.mock.calls)).not.toContain('secret');
    } finally {
      (Platform as any).OS = os;
      clock.mockRestore();
    }
  });
});
