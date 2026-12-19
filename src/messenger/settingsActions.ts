import {Alert, Linking, Platform} from 'react-native';
import * as Application from 'expo-application';
import {languageChoice, setLanguageChoice, t, type LanguageChoice} from './i18n';
import {reloadApp} from './reload';

// Actions the chat list's menu and Settings share.

// Messenger's language, apart from the phone's if wanted; the app reloads to apply it.
export function chooseLanguage() {
  const pick = (next: LanguageChoice) => async () => {
    if (next === languageChoice()) return;
    await setLanguageChoice(next);
    Alert.alert(t('language.title'), t('language.restart'), [
      {text: t('ok'), onPress: () => void reloadApp()},
    ]);
  };
  const mark = (c: LanguageChoice, text: string) => (languageChoice() === c ? `✓ ${text}` : text);
  Alert.alert(t('language.title'), undefined, [
    {text: mark('phone', t('language.phone')), onPress: pick('phone')},
    {text: mark('en', t('language.en')), onPress: pick('en')},
    {text: mark('ar', t('language.ar')), onPress: pick('ar')},
    {text: t('cancel'), style: 'cancel'},
  ]);
}
// The language chosen, as the picker names it.
export const languageName = (choice: LanguageChoice = languageChoice()) =>
  t(choice === 'en' ? 'language.en' : choice === 'ar' ? 'language.ar' : 'language.phone');

// "Sign out of Messenger?" with how many messages are still waiting to go; signing out on
// purpose takes this employee's chats off the phone (session.tsx).
export function confirmSignOut(pending: number, signOut: () => unknown) {
  Alert.alert(
    t('sign.out.messenger.q'),
    (pending ? t('sign.out.unsent', {n: pending}) : '') + t('sign.out.body'),
    [
      {text: t('cancel'), style: 'cancel'},
      {text: t('sign.out'), style: 'destructive', onPress: () => void signOut()},
    ],
  );
}

// The app's notification settings in the phone's Settings: Android opens its notifications page
// straight away (falling back to the app's page), iPhone the app's page (Notifications is on it).
export async function openNotificationSettings(
  os: string = Platform.OS,
  appId: string | null = Application.applicationId,
) {
  if (os === 'android' && appId) {
    try {
      await Linking.sendIntent('android.settings.APP_NOTIFICATION_SETTINGS', [
        {key: 'android.provider.extra.APP_PACKAGE', value: appId},
      ]);
      return;
    } catch {
      /* the app's page instead */
    }
  }
  await Linking.openSettings().catch(() => {});
}
