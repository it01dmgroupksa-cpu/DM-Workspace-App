import {Platform} from 'react-native';
import {
  AudioModule,
  RecordingPresets,
  getRecordingPermissionsAsync,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  type AudioRecorder,
  type RecordingOptions,
} from 'expo-audio';
import RNBlobUtil from 'react-native-blob-util';
import {close as stopVoice} from './voice';
import {clearDrafts} from './recorder';
import {onBeforeSignOut} from './session';
import {androidBuild4} from './nativeCalls';

// The microphone, one recording at a time for the whole app (recorder.ts has the rules,
// components/VoiceRecorder.tsx the screen). It lives here rather than in the chat's composer
// so a recording still stops cleanly, and is kept, when the chat closes while recording: the
// composer's own recorder would be released with it and leave a broken file.
//
// Every call waits for the one before it: a quick tap and release opens and closes the
// microphone in that order.

const OPTIONS: RecordingOptions = {...RecordingPresets.HIGH_QUALITY, isMeteringEnabled: true};

// The recorder takes the options for this platform laid flat (as expo-audio's own hook does).
function platformOptions(o: RecordingOptions) {
  const common = {
    extension: o.extension,
    sampleRate: o.sampleRate,
    numberOfChannels: o.numberOfChannels,
    bitRate: o.bitRate,
    isMeteringEnabled: o.isMeteringEnabled ?? false,
  };
  const own = Platform.OS === 'ios' ? o.ios : o.android;
  return {...common, directory: o.directory, ...own} as Partial<RecordingOptions>;
}

let recorder: AudioRecorder | null = null;
let chain: Promise<unknown> = Promise.resolve();
function queued<T>(work: () => Promise<T>): Promise<T> {
  const next = chain.then(work, work);
  chain = next.catch(() => {});
  return next;
}

export type Begin = 'recording' | 'denied' | 'granted' | 'error';
export type Recorded = {uri: string; duration: number};

// Open the microphone and record. 'granted': the system asked for the microphone just now
// (the finger came off for its question), so nothing records yet.
// Whether the recording now under way carries on in the background (see begin).
let background = false;
export const recordsInBackground = () => background;

async function startRecorder(inBackground: boolean) {
  background = false;
  await setAudioModeAsync({
    allowsRecording: true,
    playsInSilentMode: true,
    allowsBackgroundRecording: inBackground,
  });
  release();
  const r = new AudioModule.AudioRecorder(platformOptions(OPTIONS));
  recorder = r;
  await r.prepareToRecordAsync();
  r.record();
  background = inBackground;
}

export function begin(): Promise<Begin> {
  return queued(async () => {
    try {
      const had = await getRecordingPermissionsAsync().catch(() => null);
      if (!had?.granted) {
        const asked = await requestRecordingPermissionsAsync();
        return asked.granted ? 'granted' : 'denied';
      }
      await stopVoice(); // a voice note playing stops for the recording
      // A locked recording keeps going with the screen off or in another app: iPhone's
      // "audio" background mode; on Android expo-audio's recording service, which only
      // builds from versionCode 4 declare (without it every recording fails), and which
      // also needs notifications allowed. If it is refused, record in the foreground only.
      if (Platform.OS === 'ios' || androidBuild4) {
        try {
          await startRecorder(true);
          return 'recording';
        } catch {
          release();
        }
      }
      await startRecorder(false);
      return 'recording';
    } catch {
      release();
      await restoreAudio();
      return 'error';
    }
  });
}

// Seconds recorded so far and the microphone's level (dB), read every ~100 ms.
export function status() {
  try {
    const s = recorder?.getStatus();
    if (!s) return null;
    return {elapsed: (s.durationMillis || 0) / 1000, metering: s.metering};
  } catch {
    return null;
  }
}

export function pause() {
  return queued(async () => {
    try {
      recorder?.pause();
    } catch {
      /* already stopped */
    }
  });
}
export function resume() {
  return queued(async () => {
    try {
      recorder?.record();
    } catch {
      /* already stopped */
    }
  });
}

// Stop and hand over the file (null: nothing was recorded).
export function finish(): Promise<Recorded | null> {
  return queued(async () => {
    const r = recorder;
    if (!r) return null;
    let duration = 0;
    let uri: string | null = null;
    try {
      duration = (r.getStatus().durationMillis || 0) / 1000;
      uri = r.uri;
    } catch {
      /* read again after stopping */
    }
    try {
      await r.stop();
    } catch {
      /* already stopped */
    }
    try {
      uri = r.uri || uri;
    } catch {
      /* the one read before */
    }
    release();
    await restoreAudio();
    return uri ? {uri, duration} : null;
  });
}

// Stop and delete the file.
export async function abort() {
  const done = await finish();
  if (done) remove(done.uri);
}

export function remove(uri: string) {
  RNBlobUtil.fs
    .unlink(decodeURIComponent(uri.replace(/^file:\/\//, '')))
    .catch(() => {});
}

export async function sizeOf(uri: string) {
  try {
    return (
      Number(
        (await RNBlobUtil.fs.stat(decodeURIComponent(uri.replace(/^file:\/\//, '')))).size,
      ) || 0
    );
  } catch {
    return 0;
  }
}

function release() {
  const r = recorder;
  recorder = null;
  try {
    r?.release();
  } catch {
    /* already released */
  }
}
// Playback goes back to the speaker (iPhone plays through the earpiece while recording is on).
function restoreAudio() {
  return setAudioModeAsync({allowsRecording: false, playsInSilentMode: true}).catch(() => {});
}

// Signing out: a recording in progress stops, and no voice draft (or its file) stays behind
// for the next person to sign in on this phone.
onBeforeSignOut(async () => {
  await abort();
  for (const draft of clearDrafts()) remove(draft.uri);
});
