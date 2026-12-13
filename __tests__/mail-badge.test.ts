import * as Notifications from 'expo-notifications';
import {resetBadgeForTests, setChatBadge, setMailBadge} from '../src/mail/mailBadge';

jest.mock('expo-notifications', () => ({setBadgeCountAsync: jest.fn().mockResolvedValue(true)}));
const setBadge = Notifications.setBadgeCountAsync as jest.Mock;

beforeEach(() => {
  resetBadgeForTests();
  setBadge.mockClear();
});

describe('the app icon number: unread chats plus unread mail', () => {
  it('adds the two counts, and sets the icon only when the sum changes', async () => {
    setChatBadge(3);
    setMailBadge(7);
    setMailBadge(7);
    setChatBadge(2.9);
    expect(setBadge.mock.calls.map(c => c[0])).toEqual([3, 10, 9]);
    setMailBadge(-4);
    expect(setBadge).toHaveBeenLastCalledWith(2);
  });

  it('tries again next time when the phone refused', async () => {
    setBadge.mockRejectedValueOnce(new Error('no permission'));
    setMailBadge(5);
    await new Promise(r => setTimeout(r, 0));
    setMailBadge(5);
    expect(setBadge.mock.calls.map(c => c[0])).toEqual([5, 5]);
  });
});
