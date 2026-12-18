import {describe, expect, it, jest} from '@jest/globals';
import {
  accumulate,
  callStart,
  createStatsSampler,
  parseStats,
  statEntries,
  summarize,
  type StatsSample,
} from '../src/messenger/callStats';

// One phone's view: its own audio going out (publisher connection) and another person's coming in (subscriber).
const publisher = (bytes: number, packets: number, lost: number) =>
  new Map<string, any>([
    ['out', {id: 'out', type: 'outbound-rtp', kind: 'audio', bytesSent: bytes, packetsSent: packets, codecId: 'c1'}],
    ['c1', {id: 'c1', type: 'codec', mimeType: 'audio/opus'}],
    ['rin', {id: 'rin', type: 'remote-inbound-rtp', kind: 'audio', packetsLost: lost, roundTripTime: 0.08}],
    ['pair', {id: 'pair', type: 'candidate-pair', selected: true, localCandidateId: 'l1', remoteCandidateId: 'r1', currentRoundTripTime: 0.1}],
    ['l1', {id: 'l1', type: 'local-candidate', candidateType: 'relay', protocol: 'udp'}],
    ['r1', {id: 'r1', type: 'remote-candidate', candidateType: 'host'}],
  ]);
const subscriber = (bytes: number, packets: number, lost: number, jitter = 0.012) =>
  new Map<string, any>([
    ['in', {id: 'in', type: 'inbound-rtp', kind: 'audio', bytesReceived: bytes, packetsReceived: packets, packetsLost: lost, jitter}],
    ['t', {id: 't', type: 'transport', selectedCandidatePairId: 'p2'}],
    ['p2', {id: 'p2', type: 'candidate-pair', localCandidateId: 'l2', remoteCandidateId: 'r2', currentRoundTripTime: 0.05}],
    ['l2', {id: 'l2', type: 'local-candidate', candidateType: 'srflx'}],
  ]);

describe('call statistics', () => {
  it('reads Maps, arrays of entries and plain objects', () => {
    expect(statEntries(new Map([['a', {id: 'a'}]]))).toEqual([{id: 'a'}]);
    expect(statEntries([['a', {id: 'a'}]])).toEqual([{id: 'a'}]);
    expect(statEntries({a: {id: 'a'}, b: 3})).toEqual([{id: 'a'}]);
    expect(statEntries(null)).toEqual([]);
  });

  it('turns WebRTC stats into one sample', () => {
    const s = parseStats([publisher(4000, 100, 2), subscriber(8000, 200, 4)], 5000);
    expect(s).toMatchObject({
      at: 5000,
      sentBytes: 4000,
      recvBytes: 8000,
      sentPackets: 100,
      sentLost: 2,
      recvPackets: 200,
      recvLost: 4,
      jitterMs: 12,
      rttMs: 100,
      relay: true,
      localType: 'relay',
      remoteType: 'host',
      protocol: 'udp',
      pair: 'pair',
      codec: 'audio/opus',
    });
  });

  it('counts a stat once when two tracks share a connection', () => {
    const s = parseStats([publisher(4000, 100, 0), publisher(4000, 100, 0)], 1);
    expect(s.sentBytes).toBe(4000);
  });

  it('adds counters up across a connection rebuilt from zero', () => {
    expect(accumulate([10, 30, 50])).toBe(50);
    expect(accumulate([10, 50, 5, 25])).toBe(75);
    expect(accumulate([])).toBe(0);
  });

  it('summarizes a call', () => {
    const samples: StatsSample[] = [
      parseStats([publisher(10_000, 100, 0), subscriber(20_000, 200, 0, 0.01)], 10_000),
      parseStats([publisher(30_000, 300, 3), subscriber(60_000, 600, 6, 0.03)], 20_000),
    ];
    const summary = summarize('call-1', samples, {
      startedAt: 0,
      endedAt: 30_000,
      endReason: 'ended',
      reconnects: 1,
      iceRestarts: 2,
      network: 'cellular',
    });
    expect(summary).toMatchObject({
      callId: 'call-1',
      at: new Date(30_000).toISOString(),
      seconds: 30,
      endReason: 'ended',
      jitterMs: 20,
      lossPct: 0.99,
      rttMs: 100,
      sendKbps: 12,
      recvKbps: 24,
      relay: true,
      iceRestarts: 2,
      reconnects: 1,
      network: 'cellular',
    });
    expect(summary.extra).toMatchObject({
      samples: 2,
      maxJitterMs: 30,
      sentLossPct: 0.99,
      localCandidate: 'relay',
      remoteCandidate: 'host',
      protocol: 'udp',
      pathChanges: 0,
      codec: 'audio/opus',
    });
  });

  it('counts a call from its answer: a caller is in the room while it rings', () => {
    // The caller's room connected at 0 and rang until 12 s; its microphone was sending all along.
    expect(callStart(0, 12_000)).toBe(12_000);
    // A call joined or moved here was answered before this phone connected.
    expect(callStart(5_000, 1_000)).toBe(5_000);
    expect(callStart(5_000, undefined)).toBe(5_000);
    expect(callStart(5_000, null)).toBe(5_000);
    const samples: StatsSample[] = [
      parseStats([publisher(5_000, 50, 0)], 2_000), // ringing
      parseStats([publisher(20_000, 200, 0), subscriber(0, 0, 0, 0.2)], 10_000), // ringing: no one else yet
      parseStats([publisher(40_000, 400, 0), subscriber(30_000, 300, 3, 0.01)], 18_000),
      parseStats([publisher(60_000, 600, 0), subscriber(70_000, 700, 7, 0.03)], 26_000),
    ];
    const summary = summarize('call-3', samples, {startedAt: callStart(0, 12_000), endedAt: 30_000});
    // 18 s connected, not 30: the ringing is left out.
    expect(summary.seconds).toBe(18);
    // Bytes from the last ringing sample (10 s) to the last sample (26 s): 40,000 sent and 70,000 received in 16 s.
    expect(summary.sendKbps).toBe(20);
    expect(summary.recvKbps).toBe(35);
    // Only the answered part's jitter (the ringing sample's 200 ms is not the call's).
    expect(summary.jitterMs).toBe(20);
    expect(summary.lossPct).toBe(0.99); // 7 lost of 707
    expect(summary.extra).toMatchObject({samples: 2, localCandidate: 'relay'});
    // Nothing sampled after the answer: no figures rather than the ringing's.
    expect(summarize('call-4', samples.slice(0, 2), {startedAt: 12_000, endedAt: 14_000})).toMatchObject({
      seconds: 2,
      sendKbps: null,
      recvKbps: null,
      jitterMs: null,
      lossPct: null,
    });
  });

  it('summarizes a call with no statistics', () => {
    const summary = summarize('call-2', [], {startedAt: 0, endedAt: 4000});
    expect(summary).toMatchObject({seconds: 4, jitterMs: null, lossPct: null, rttMs: null, sendKbps: null, relay: null, endReason: null});
  });

  it('samples the room until stopped, and knows when someone was heard', async () => {
    jest.useFakeTimers();
    try {
      let recv = 0;
      const track = {getRTCStatsReport: jest.fn(async () => subscriber(recv, 10, 0))};
      const room = {
        localParticipant: {trackPublications: new Map()},
        remoteParticipants: new Map([['p', {trackPublications: new Map([['t', {track}]])}]]),
      };
      let now = 0;
      const sampler = createStatsSampler(room, () => now, 8000);
      await sampler.read();
      expect(sampler.heard()).toBe(false);
      recv = 500;
      now = 8000;
      await sampler.read();
      expect(sampler.heard()).toBe(true);
      const samples = sampler.stop();
      expect(samples.map(s => s.recvBytes)).toEqual([0, 500]);
      await sampler.read();
      expect(sampler.samples()).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it('survives a room with no tracks and stats that fail', async () => {
    const room = {
      localParticipant: {trackPublications: new Map([['t', {track: {getRTCStatsReport: async () => Promise.reject(new Error('gone'))}}]])},
    };
    const sampler = createStatsSampler(room, () => 1, 60_000);
    await sampler.read();
    sampler.stop();
    expect(sampler.heard()).toBe(false);
    const empty = createStatsSampler({}, () => 1, 60_000);
    await empty.read();
    expect(empty.stop()).toEqual([]);
  });
});
