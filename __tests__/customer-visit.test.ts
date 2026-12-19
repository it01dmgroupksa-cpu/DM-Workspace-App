import {
  canSeeVisits,
  cardinal,
  coordsLine,
  dms,
  headingLine,
  managerFrom,
  metresBetween,
  stampLines,
  stampTime,
  tileGrid,
  TILE,
  visitCaption,
  visitFileName,
} from '../src/visits/visitStamp';

describe('customer visit photo', () => {
  it("shows the page to salesmen (role or Sales Person record) and to whom the panel's flag gives it", () => {
    expect(canSeeVisits(['Employee', 'Salesman'])).toBe(true);
    expect(canSeeVisits(['Employee', 'Sales User'])).toBe(false);
    expect(canSeeVisits(null)).toBe(false);
    // A Sales Person record is enough, even without the role.
    expect(canSeeVisits(['Employee'], true)).toBe(true);
    // Testers: the flag FLAG.customerVisits from the panel.
    expect(canSeeVisits([], false, true)).toBe(true);
    expect(canSeeVisits(null, false, false)).toBe(false);
  });

  it('writes coordinates as degrees, minutes and seconds', () => {
    // The sample photo: N 24° 38' 37.264", E 46° 46' 3.047"
    const lat = 24 + 38 / 60 + 37.264 / 3600;
    const lng = 46 + 46 / 60 + 3.047 / 3600;
    expect(coordsLine(lat, lng)).toBe(`N 24° 38' 37.264", E 46° 46' 3.047"`);
    expect(dms(-33.5, 'lat')).toBe(`S 33° 30' 0"`);
    expect(dms(-0.000001, 'lng').startsWith('W 0° 0\'')).toBe(true);
    // Rounding up to 60 seconds carries into the minutes.
    expect(dms(10 + 59 / 60 + 59.9999 / 3600, 'lat')).toBe(`N 11° 0' 0"`);
  });

  it('names the compass direction', () => {
    expect(cardinal(65)).toBe('NE');
    expect(cardinal(0)).toBe('N');
    expect(cardinal(359)).toBe('N');
    expect(cardinal(-90)).toBe('W');
    expect(cardinal(181)).toBe('S');
    expect(headingLine(65.4)).toBe('65° NE');
    expect(headingLine(-1)).toBe('');
    expect(headingLine(null)).toBe('');
  });

  it('formats the time as the camera stamp does', () => {
    const d = new Date(2026, 11, 9, 16, 24, 36);
    expect(stampTime(d)).toMatch(/^9 Dec 2026 at 4:24:36 PM GMT[+-]\d/);
    expect(stampTime(new Date(2026, 0, 1, 0, 5, 7))).toMatch(/^1 Jan 2026 at 12:05:07 AM /);
  });

  it('leaves out lines it has nothing for', () => {
    const at = new Date(2026, 11, 9, 16, 24, 36);
    const full = stampLines({lat: 24.6, lng: 46.7, altitude: 599.62}, at, 65, 'Al Farooq, Riyadh');
    expect(full).toHaveLength(5);
    expect(full[2]).toBe('65° NE');
    expect(full[3]).toBe('Al Farooq, Riyadh');
    expect(full[4]).toBe('599.6 m a.s.l.');
    expect(stampLines({lat: 24.6, lng: 46.7}, at, null, '')).toHaveLength(2);
  });

  it('places map tiles so the point sits in the middle of the box', () => {
    const lat = 24.643684;
    const lng = 46.767513;
    const tiles = tileGrid(lat, lng, TILE);
    expect(tiles).toHaveLength(9);
    // The centre tile covers the middle of the box.
    const centre = tiles[4];
    expect(centre.left).toBeLessThanOrEqual(TILE / 2);
    expect(centre.left + TILE).toBeGreaterThan(TILE / 2);
    expect(centre.top).toBeLessThanOrEqual(TILE / 2);
    expect(centre.top + TILE).toBeGreaterThan(TILE / 2);
    // Neighbours are one tile apart.
    expect(tiles[5].left - centre.left).toBe(TILE);
    expect(tiles[7].top - centre.top).toBe(TILE);
    expect(tiles[5].x).toBe(centre.x + 1);
  });

  it('measures distance', () => {
    expect(Math.round(metresBetween({lat: 24.6, lng: 46.7}, {lat: 24.601, lng: 46.7}))).toBe(111);
  });

  it('writes the caption the manager reads', () => {
    const caption = visitCaption({
      customer: 'Al Rajhi Co',
      salesman: 'Ahmed',
      at: new Date(2026, 11, 9, 16, 24, 36),
      address: 'Al Farooq, Riyadh',
      fix: {lat: 24.6436843, lng: 46.7675131},
      note: '  met the buyer ',
    });
    expect(caption.split('\n')).toEqual([
      '📸 Customer visit',
      'Customer: Al Rajhi Co',
      'Salesman: Ahmed',
      expect.stringMatching(/^Time: 9 Dec 2026 at 4:24:36 PM/),
      'Place: Al Farooq, Riyadh',
      'Location: 24.643684, 46.767513',
      'Note: met the buyer',
    ]);
    expect(visitCaption({customer: 'X', at: new Date(), fix: {lat: 1, lng: 2}})).not.toMatch(/Note|Salesman|Place/);
    // A customer who is not in ERP yet: the BDM sees it, with the phone typed in.
    const fresh = visitCaption({
      customer: 'Noor Trading',
      newCustomer: true,
      phone: ' 0501234567 ',
      at: new Date(),
      fix: {lat: 1, lng: 2},
    }).split('\n');
    expect(fresh[1]).toBe('New customer (not in ERP): Noor Trading');
    expect(fresh[2]).toBe('Phone: 0501234567');
    expect(visitCaption({customer: 'Y', newCustomer: true, at: new Date(), fix: {lat: 1, lng: 2}})).not.toMatch(/Phone/);
    expect(visitCaption({customer: 'Z', phone: '05', at: new Date(), fix: {lat: 1, lng: 2}})).not.toMatch(/Phone|New/);
  });

  it('names the file safely', () => {
    expect(visitFileName('A/B: Co. (KSA)', new Date(2026, 11, 9, 16, 4, 6))).toBe('Visit-AB Co KSA-20261209-160406.jpg');
    expect(visitFileName('///', new Date(2026, 0, 2, 3, 4, 5))).toBe('Visit-customer-20260102-030405.jpg');
  });

  it('finds the manager by the employee they are', () => {
    const people = [
      {user: 'a@dm.sa', employee: '100001 - Sami Ahmed Saleh', name: 'Sami Saleh'},
      {user: 'b@dm.sa', employee: '100002-Omar Ali Omar', name: 'Omar'},
    ];
    expect(managerFrom('100002-Omar Ali Omar', people)).toEqual({user: 'b@dm.sa', name: 'Omar'});
    expect(managerFrom('', people)).toBeNull();
    expect(managerFrom('999', people)).toBeNull();
  });
});
