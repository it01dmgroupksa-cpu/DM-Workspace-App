import {Platform} from 'react-native';
import {installedApp, type Installed} from './messenger/appInstaller';

// What the app is called on this phone, for text that names it (Android settings, prompts).
// The Android app is "Durar" from versionCode 3 ("1.2", android/app strings.xml); iPhones and
// older Android builds still show "DM Workspace" under their icon, so their text says that.
export const DURAR_FROM = 3;
export const nameFor = (os: string, installed: Pick<Installed, 'versionCode'> | null) =>
  os === 'android' && installed && installed.versionCode >= DURAR_FROM ? 'Durar' : 'DM Workspace';
// An APK offered by the App updates page: what it will be called once installed.
export const offerName = (versionCode: number) => (versionCode >= DURAR_FROM ? 'Durar' : 'DM Workspace');

let name = 'DM Workspace';
export const appName = () => name;

// Asked once when the app starts; until it answers (a moment) the old name is used.
export const appNameReady: Promise<string> =
  Platform.OS === 'android'
    ? installedApp()
        .then(v => (name = nameFor(Platform.OS, v)))
        .catch(() => name)
    : Promise.resolve(name);
