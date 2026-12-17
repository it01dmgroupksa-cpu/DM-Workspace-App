jest.mock('../src/messenger/api', () => ({relay: jest.fn()}));
jest.mock('../src/messenger/location', () => ({currentFix: jest.fn()}));
import {BACK, lookOf, NoLocation, tapLocation, type StaffAction, type StaffState} from '../src/messenger/staffStatus';
import {currentFix} from '../src/messenger/location';
import {t, type StringKey} from '../src/messenger/i18n';

const ACTIONS: StaffAction[] = ['lunch_out', 'lunch_in', 'break_out', 'break_in', 'prayer_out', 'prayer_in', 'market_out', 'collection_out', 'office_in'];
const STATES: StaffState[] = ['office', 'lunch', 'break', 'prayer', 'market', 'collection', 'market_prayer', 'collection_prayer', 'market_lunch', 'collection_lunch'];

describe('staff status pill', () => {
  it('has a way back from every state but the office', () => {
    expect(STATES.filter(s => !BACK[s])).toEqual(['office']);
    expect(BACK.market).toBe('office_in');
    expect(BACK.market_prayer).toBe('prayer_in');
    expect(BACK.market_lunch).toBe('lunch_in');
    expect(BACK.collection_lunch).toBe('lunch_in');
  });
  it('colours prayer from the market as prayer, and the office not at all', () => {
    expect(lookOf('office')).toBeNull();
    expect(lookOf('market_prayer')).toEqual(lookOf('prayer'));
    expect(lookOf('market_lunch')).toEqual(lookOf('lunch'));
    expect(lookOf('collection_lunch')).toEqual(lookOf('lunch'));
    expect(lookOf('collection')?.fg).toBe('#05603a');
  });
  it('names every action', () => {
    for (const a of ACTIONS) expect(t(`st.a.${a}` as StringKey)).toMatch(/^[A-Z]/);
  });
  it('reports a missing location as NoLocation so the tap can go without it', async () => {
    (currentFix as jest.Mock).mockRejectedValueOnce(new Error('Location services are off.'));
    await expect(tapLocation()).rejects.toBeInstanceOf(NoLocation);
    (currentFix as jest.Mock).mockResolvedValueOnce({location: {lat: 24.7, lng: 46.6}, geocoded: false});
    await expect(tapLocation()).resolves.toEqual({lat: 24.7, lng: 46.6});
  });
});
