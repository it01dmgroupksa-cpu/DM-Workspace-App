// How one call's connection held up on this phone, sent to the panel when the call ends (diagnostics.ts,
// the panel's Person diagnostics page): jitter, packet loss, round-trip time, bitrate up and down, whether it
// went through the TURN relay or straight, ICE restarts and reconnections, how long it was connected and why it
// ended. Read from WebRTC's own statistics every few seconds while the call is on (the tracks are gone by the
// time it ends), so the summary is small and never holds what was said.

export type StatsSample = {
  at: number;
  // Cumulative counters, summed over this phone's tracks (they restart when a connection is rebuilt).
  sentBytes: number;
  recvBytes: number;
  // Audio from the others: packets received and lost.
  recvPackets: number;
  recvLost: number;
  // This phone's audio as the others' side reported it.
  sentPackets: number;
  sentLost: number;
  // This moment's values.
  jitterMs?: number;
  rttMs?: number;
  // The connection path in use: relay = through the TURN server.
  relay?: boolean;
  localType?: string;
  remoteType?: string;
  protocol?: string;
  pair?: string;
  codec?: string;
};

export type CallSummary = {
  callId: string;
  at: string;
  seconds: number | null;
  endReason: string | null;
  jitterMs: number | null;
  lossPct: number | null;
  rttMs: number | null;
  sendKbps: number | null;
  recvKbps: number | null;
  relay: boolean | null;
  iceRestarts: number | null;
  reconnects: number | null;
  network: string | null;
  extra: Record<string, string | number | boolean | null>;
};

type Stat = Record<string, any>;
// A stats report as react-native-webrtc gives it (a Map), or anything close.
export function statEntries(report: unknown): Stat[] {
  if (!report) return [];
  const r = report as any;
  const out: Stat[] = [];
  try {
    if (typeof r.forEach === 'function' && !Array.isArray(r)) r.forEach((v: Stat) => out.push(v));
    else if (Array.isArray(r)) for (const x of r) out.push(Array.isArray(x) ? x[1] : x);
    else if (typeof r === 'object') out.push(...(Object.values(r) as Stat[]));
  } catch {
    return [];
  }
  return out.filter(s => s && typeof s === 'object');
}
const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

// One sample from the stats of every track this phone sends and receives (each report is one track's
// connection: the publishing one for its own tracks, the subscribing one for the others').
export function parseStats(reports: unknown[], at: number): StatsSample {
  const sample: StatsSample = {at, sentBytes: 0, recvBytes: 0, recvPackets: 0, recvLost: 0, sentPackets: 0, sentLost: 0};
  const jitters: number[] = [];
  const rtts: number[] = [];
  const seen = new Set<string>();
  for (const report of reports) {
    const stats = statEntries(report);
    const byId = new Map(stats.filter(s => s.id).map(s => [String(s.id), s]));
    for (const s of stats) {
      // The same stat can appear in two tracks' reports (one connection carries both): count it once.
      const key = `${s.type}:${s.id}`;
      if (s.id && seen.has(key)) continue;
      if (s.id) seen.add(key);
      if (s.type === 'outbound-rtp') {
        sample.sentBytes += n(s.bytesSent);
        if (s.kind === 'audio' || s.mediaType === 'audio') sample.sentPackets += n(s.packetsSent);
        if (!sample.codec && s.codecId && byId.get(String(s.codecId))?.mimeType)
          sample.codec = String(byId.get(String(s.codecId))!.mimeType).slice(0, 30);
      } else if (s.type === 'inbound-rtp') {
        sample.recvBytes += n(s.bytesReceived);
        if (s.kind === 'audio' || s.mediaType === 'audio') {
          sample.recvPackets += n(s.packetsReceived);
          sample.recvLost += Math.max(0, n(s.packetsLost));
          if (typeof s.jitter === 'number') jitters.push(s.jitter * 1000);
        }
      } else if (s.type === 'remote-inbound-rtp') {
        if (s.kind === 'audio' || s.mediaType === 'audio') sample.sentLost += Math.max(0, n(s.packetsLost));
        if (typeof s.roundTripTime === 'number') rtts.push(s.roundTripTime * 1000);
      } else if (s.type === 'candidate-pair' && (s.selected || (s.nominated && s.state === 'succeeded'))) {
        if (typeof s.currentRoundTripTime === 'number') rtts.push(s.currentRoundTripTime * 1000);
        const local = byId.get(String(s.localCandidateId));
        const remote = byId.get(String(s.remoteCandidateId));
        if (local?.candidateType) {
          sample.localType = String(local.candidateType);
          sample.relay = sample.relay || local.candidateType === 'relay';
          if (local.protocol) sample.protocol = String(local.protocol);
        }
        if (remote?.candidateType) {
          sample.remoteType = String(remote.candidateType);
          if (remote.candidateType === 'relay') sample.relay = true;
        }
        sample.pair = String(s.id);
      } else if (s.type === 'transport' && s.selectedCandidatePairId) {
        const pair = byId.get(String(s.selectedCandidatePairId));
        if (pair && !sample.pair) {
          if (typeof pair.currentRoundTripTime === 'number') rtts.push(pair.currentRoundTripTime * 1000);
          const local = byId.get(String(pair.localCandidateId));
          if (local?.candidateType) {
            sample.localType = String(local.candidateType);
            sample.relay = sample.relay || local.candidateType === 'relay';
          }
          sample.pair = String(pair.id);
        }
      }
    }
  }
  if (jitters.length) sample.jitterMs = Math.max(...jitters);
  if (rtts.length) sample.rttMs = Math.max(...rtts);
  return sample;
}

// A counter's total across samples, also when it restarted (a rebuilt connection starts again from zero).
export function accumulate(values: number[]) {
  let total = 0;
  let previous = 0;
  for (const v of values) {
    total += v >= previous ? v - previous : v;
    previous = v;
  }
  return total;
}
const round = (v: number, digits = 1) => Math.round(v * 10 ** digits) / 10 ** digits;
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

// When a call's connected time starts on this phone: once it was answered and this phone was in its room. A caller's
// room connects while the call still rings (answeredAt comes later), and a call joined or moved here was answered
// before this phone connected (connectedAt comes later). answeredAt missing: from connecting.
export function callStart(connectedAt: number, answeredAt?: number | null) {
  return typeof answeredAt === 'number' && Number.isFinite(answeredAt) ? Math.max(connectedAt, answeredAt) : connectedAt;
}

// startedAt: callStart. The figures are measured from then: the samples taken before (a caller's ringing, its
// microphone already sending) count only as the counters' starting point, and the bitrates are over the time the
// counted bytes took. The path (relay or direct) is the connection's, ringing included.
export function summarize(
  callId: string,
  samples: StatsSample[],
  info: {startedAt: number; endedAt: number; endReason?: string | null; reconnects?: number; iceRestarts?: number; network?: string | null},
): CallSummary {
  const from = samples.findIndex(s => s.at >= info.startedAt);
  const inCall = from < 0 ? [] : samples.slice(from);
  const before = from > 0 ? samples[from - 1] : null;
  const last = inCall[inCall.length - 1];
  const span = last ? Math.max(1, last.at - (before ? before.at : info.startedAt)) : 0;
  const total = (pick: (s: StatsSample) => number) =>
    before ? accumulate([before, ...inCall].map(pick)) - pick(before) : accumulate(inCall.map(pick));
  const sent = total(s => s.sentBytes);
  const received = total(s => s.recvBytes);
  const recvPackets = total(s => s.recvPackets);
  const recvLost = total(s => s.recvLost);
  const sentPackets = total(s => s.sentPackets);
  const sentLost = total(s => s.sentLost);
  const jitter = inCall.map(s => s.jitterMs).filter((v): v is number => typeof v === 'number');
  const rtt = inCall.map(s => s.rttMs).filter((v): v is number => typeof v === 'number');
  const withPath = samples.filter(s => s.localType || s.relay != null);
  const pairs = new Set(samples.map(s => s.pair).filter(Boolean));
  const lossOf = (lost: number, packets: number) => (lost + packets > 0 ? round((lost / (lost + packets)) * 100, 2) : null);
  const recvLoss = lossOf(recvLost, recvPackets);
  const sentLoss = lossOf(sentLost, sentPackets);
  const lastPath = withPath[withPath.length - 1];
  return {
    callId,
    at: new Date(info.endedAt).toISOString(),
    seconds: Math.max(0, Math.round((info.endedAt - info.startedAt) / 1000)),
    endReason: info.endReason ?? null,
    jitterMs: jitter.length ? round(mean(jitter)!) : null,
    lossPct: recvLoss ?? sentLoss,
    rttMs: rtt.length ? round(mean(rtt)!, 0) : null,
    sendKbps: span ? round((sent * 8) / span) : null,
    recvKbps: span ? round((received * 8) / span) : null,
    relay: withPath.length ? withPath.some(s => s.relay) : null,
    iceRestarts: info.iceRestarts ?? null,
    reconnects: info.reconnects ?? null,
    network: info.network ?? null,
    extra: {
      samples: inCall.length,
      maxJitterMs: jitter.length ? round(Math.max(...jitter)) : null,
      maxRttMs: rtt.length ? round(Math.max(...rtt), 0) : null,
      sentLossPct: sentLoss,
      localCandidate: lastPath?.localType ?? null,
      remoteCandidate: lastPath?.remoteType ?? null,
      protocol: lastPath?.protocol ?? null,
      pathChanges: Math.max(0, pairs.size - 1),
      codec: samples.find(s => s.codec)?.codec ?? null,
    },
  };
}

// What a sampler reads from a LiveKit room: every track this phone publishes and receives (each can give its
// connection's stats report). Kept to a duck type so it can be tested without LiveKit.
type TrackLike = {getRTCStatsReport?: () => Promise<unknown>};
type PublicationLike = {track?: TrackLike | null};
type ParticipantLike = {trackPublications?: Map<string, PublicationLike>};
export type RoomLike = {
  localParticipant?: ParticipantLike;
  remoteParticipants?: Map<string, ParticipantLike>;
};

function tracksOf(room: RoomLike): TrackLike[] {
  const out: TrackLike[] = [];
  const add = (p?: ParticipantLike) => {
    try {
      p?.trackPublications?.forEach(pub => {
        if (pub?.track && typeof pub.track.getRTCStatsReport === 'function') out.push(pub.track);
      });
    } catch {
      /* a participant leaving mid-read */
    }
  };
  add(room.localParticipant);
  try {
    room.remoteParticipants?.forEach(p => add(p));
  } catch {
    /* as above */
  }
  return out.slice(0, 12);
}

export const SAMPLE_MS = 8_000;
const MAX_SAMPLES = 400; // about 50 minutes; after that the oldest go (totals still add up: see accumulate)

// Reads the room's stats every 8 seconds until stopped. heard(): whether anyone else's media ever arrived (a call
// nobody answered has nothing worth sending).
export function createStatsSampler(room: RoomLike, now: () => number = Date.now, every = SAMPLE_MS) {
  const samples: StatsSample[] = [];
  let stopped = false;
  let busy = false;
  const read = async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      const tracks = tracksOf(room);
      if (!tracks.length) return;
      const reports = await Promise.all(tracks.map(t => t.getRTCStatsReport!().catch(() => null)));
      if (stopped) return;
      const sample = parseStats(reports.filter(Boolean), now());
      samples.push(sample);
      if (samples.length > MAX_SAMPLES) samples.splice(1, 1); // keep the first: totals are measured from it
    } catch {
      /* statistics are optional */
    } finally {
      busy = false;
    }
  };
  const timer = setInterval(() => void read(), every);
  const first = setTimeout(() => void read(), Math.min(2_000, every));
  return {
    read,
    samples: () => samples.slice(),
    heard: () => samples.some(s => s.recvBytes > 0),
    stop() {
      stopped = true;
      clearInterval(timer);
      clearTimeout(first);
      return samples.slice();
    },
  };
}
