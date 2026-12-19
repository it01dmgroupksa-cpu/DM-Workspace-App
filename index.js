/**
 * @format
 */

// First: the moment the app starts, for the start-up time the panel shows (src/messenger/diagnostics.ts).
import './src/messenger/startupMark';
import {registerGlobals} from '@livekit/react-native';
import {registerRootComponent} from 'expo';
import App from './App';

// WebRTC for Messenger calls; must run before anything uses LiveKit.
registerGlobals();
// Automatic status: its background tasks must be defined at start, also when the OS starts the
// app only to run one. Older builds lack the native task manager; the app then starts as before.
try {
  require('./src/messenger/autoStatus').registerAutoStatusTasks();
} catch (e) {}
registerRootComponent(App);
