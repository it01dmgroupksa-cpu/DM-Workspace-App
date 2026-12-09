import {Platform} from 'react-native';
import * as Application from 'expo-application';
import {installedApp, type Installed} from './messenger/appInstaller';

// What the app is called on this phone, for text that names it (Android settings, prompts).
// The Android app is "Durar" from versionCode 3 ("1.2", android/app strings.xml); older
// Android builds still show "DM Workspace" under their icon, so their text says that. An
// iPhone's text uses the name under its icon (Info.plist's CFBundleDisplayName): "Durar"
// from 1.2, "DM Workspace App" on an older build that a JavaScript update reached.
export const DURAR_FROM = 3;
export const nameFor = (os: string, installed: Pick<Installed, 'versionCode'> | null) =>
  os === 'android' && installed && installed.versionCode >= DURAR_FROM ? 'Durar' : 'DM Workspace';
// An APK offered by the App updates page: what it will be called once installed.
export const offerName = (versionCode: number) => (versionCode >= DURAR_FROM ? 'Durar' : 'DM Workspace');

// The iPhone's own name for the app, without the old "App" suffix.
function iosName() {
  try {
    const shown = Application.applicationName?.replace(/\s+App$/, '').trim();
    return shown || 'DM Workspace';
  } catch {
    return 'DM Workspace';
  }
}

let name = Platform.OS === 'ios' ? iosName() : 'DM Workspace';
export const appName = () => name;

// Asked once when the app starts; until it answers (a moment) the old name is used.
export const appNameReady: Promise<string> =
  Platform.OS === 'android'
    ? installedApp()
        .then(v => (name = nameFor(Platform.OS, v)))
        .catch(() => name)
    : Promise.resolve(name);
