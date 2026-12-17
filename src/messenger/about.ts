import * as Application from 'expo-application';
import * as Updates from 'expo-updates';

// Settings › About: which app and which update this phone runs, for IT.
// - version and build: the installed app (Android's versionName and versionCode; on iPhone
//   CFBundleShortVersionString and CFBundleVersion);
// - update number: the number the release script (scripts/release.mjs) gives each published
//   update, kept in src/release.json ({"updateNumber": n}) and bundled with the update. A
//   bundle made before that file existed shows none (see releaseFile);
// - update id and runtime version: expo-updates' own. A phone still on the update built into the
//   app has no update id.

export type About = {
  version: string;
  build: string;
  updateNumber: number | null;
  updateId: string | null;
  updateAt: string | null;
  runtime: string | null;
};

const validNumber = (v: unknown): number | null =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 1_000_000 ? v : null;

// src/release.json as bundled, or null when the repo has none yet. The require sits right inside
// a try: Expo's Metro treats it as optional (allowOptionalDependencies), so a missing file
// doesn't stop the bundle, and the require throws here instead.
function releaseFile(): unknown {
  try {
    return require('../release.json');
  } catch {
    return null;
  }
}

// The update number: from src/release.json, else from the running update's manifest (an app
// config that copies it into extra.updateNumber; EAS updates carry the app config under
// extra.expoClient).
export function updateNumberOf(release: unknown, manifest?: unknown): number | null {
  try {
    const r = release as any;
    const fromFile = validNumber(r?.updateNumber ?? r?.default?.updateNumber);
    if (fromFile !== null) return fromFile;
    const m = manifest as any;
    return validNumber(m?.extra?.expoClient?.extra?.updateNumber ?? m?.extra?.updateNumber);
  } catch {
    return null;
  }
}

type AppLike = {nativeApplicationVersion?: string | null; nativeBuildVersion?: string | null};
type UpdatesLike = {
  updateId?: string | null;
  createdAt?: Date | null;
  runtimeVersion?: string | null;
  isEmbeddedLaunch?: boolean;
  manifest?: unknown;
};
export function aboutApp(
  app: AppLike = Application,
  updates: UpdatesLike = Updates,
  release: () => unknown = releaseFile,
): About {
  const read = <T,>(fn: () => T, fallback: T): T => {
    try {
      return fn();
    } catch {
      return fallback;
    }
  };
  const id = read(() => updates.updateId || null, null);
  const embedded = read(() => !!updates.isEmbeddedLaunch, false);
  const at = read(() => updates.createdAt ?? null, null);
  return {
    version: read(() => app.nativeApplicationVersion || '', ''),
    build: read(() => app.nativeBuildVersion || '', ''),
    updateNumber: read(() => updateNumberOf(release(), updates.manifest), null),
    updateId: id && !embedded ? id : null,
    updateAt: !embedded && at instanceof Date && !isNaN(+at) ? at.toISOString() : null,
    runtime: read(() => (updates.runtimeVersion ? String(updates.runtimeVersion) : null), null),
  };
}

// The details as one text, to paste into a message to IT.
export function aboutText(a: About, os: string) {
  return [
    `${os} app ${a.version || '?'} (${a.build || '?'})`,
    a.updateNumber !== null ? `update #${a.updateNumber}` : null,
    `update id ${a.updateId || 'built in'}`,
    a.updateAt ? `published ${a.updateAt}` : null,
    a.runtime ? `runtime ${a.runtime}` : null,
  ]
    .filter(Boolean)
    .join('\n');
}
