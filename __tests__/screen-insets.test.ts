import {screenInsets} from '../src/messenger/screenInsets';

const none = {top: 0, bottom: 0, left: 0, right: 0};
const island = {top: 59, bottom: 34, left: 0, right: 0};

describe('screenInsets', () => {
  it('uses the phone window when Messenger measured no top (the Dynamic Island case)', () => {
    expect(screenInsets(none, island, false, 'ios')).toEqual(island);
  });
  it('keeps a larger measured value', () => {
    expect(screenInsets({...none, top: 62}, island, false, 'ios').top).toBe(62);
  });
  it('falls back to 20 on iOS with nothing known, 0 on Android', () => {
    expect(screenInsets(none, null, false, 'ios').top).toBe(20);
    expect(screenInsets(none, null, false, 'android').top).toBe(0);
  });
  it('moves the notch room to the sides on its side', () => {
    const r = screenInsets(none, island, true, 'ios');
    expect(r.top).toBe(0);
    expect(r.left).toBe(59);
    expect(r.right).toBe(59);
    expect(r.bottom).toBe(21);
  });
});
