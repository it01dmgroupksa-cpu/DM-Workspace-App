import {useEffect} from 'react';
import {Keyboard, Platform} from 'react-native';

// The full-screen call covers the chat, whose text box can still hold the focus: its keyboard
// then rises over the call's buttons. Nothing on the call screen types, so while `on` the
// keyboard is closed, and closed again whenever it opens.
export function useKeyboardClosed(on: boolean) {
  useEffect(() => {
    if (!on) return;
    Keyboard.dismiss();
    const sub = Keyboard.addListener(
      Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow',
      () => Keyboard.dismiss(),
    );
    return () => sub.remove();
  }, [on]);
}
