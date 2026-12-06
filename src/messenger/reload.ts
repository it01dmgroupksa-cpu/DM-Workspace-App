import {DevSettings} from 'react-native';
import * as Updates from 'expo-updates';

// Starts the app's JavaScript again (a new language for every screen). A development
// build has no update to reload: the developer menu's reload does it.
export async function reloadApp() {
  try {
    await Updates.reloadAsync();
  } catch {
    DevSettings.reload();
  }
}
