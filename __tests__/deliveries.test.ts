import {invoiceLine, isDeliveryCard, needsDriver, kg, nextStep, safeMaps, stamp, tel, type DeliveryCardData} from '../src/messenger/deliveries';

jest.mock('@react-native-async-storage/async-storage', () => require('@react-native-async-storage/async-storage/jest/async-storage-mock'));
jest.mock('@react-native-community/netinfo', () => ({addEventListener: jest.fn()}));
jest.mock('expo-location', () => ({}));
jest.mock('../src/messenger/session', () => ({currentSession: () => null, erpCall: jest.fn()}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));

const base: DeliveryCardData = {doctype: 'Delivery Note', card: 'warehouse', name: 'GDN-1', state: 'Submitted', docstatus: 1, modified: '2026-12-15 10:00:00'};

describe('delivery cards', () => {
  it('knows a delivery card from an approval card', () => {
    expect(isDeliveryCard(base)).toBe(true);
    expect(isDeliveryCard({doctype: 'Delivery Note', name: 'x'})).toBe(false);
    expect(isDeliveryCard({kind: 'document', doctype: 'Sales Order'})).toBe(false);
  });
  it('trip steps go in order', () => {
    expect(nextStep([])).toBe('Warehouse In');
    expect(nextStep(['Warehouse In'])).toBe('Warehouse Out');
    expect(nextStep(['Warehouse In', 'Warehouse Out', 'Site In'])).toBe('Site Out');
    expect(nextStep(['Warehouse In', 'Warehouse Out', 'Site In', 'Site Out'])).toBeNull();
  });
  it('only Cash in Warehouse shows the invoice (or warns there is none); credit shows nothing', () => {
    const cash = {mode: 'Cash', terms: 'Cash in Warehouse'};
    expect(invoiceLine({...base, payment: cash})).toEqual({text: expect.stringMatching(/^Cash in warehouse: invoice not made yet/), warn: true});
    expect(invoiceLine({...base, payment: {mode: 'Credit', terms: 'Credit 30 Days'}})).toBeNull();
    expect(invoiceLine({...base, payment: {mode: 'Cash', terms: '100% Advance'}, invoices: [{name: 'SINV-3', status: 'Paid', submitted: true}]})).toBeNull();
    expect(invoiceLine({...base, payment: cash, invoices: [{name: 'SINV-1', status: 'Paid', submitted: true}]})).toEqual({text: 'Invoice SINV-1 · Paid', warn: false});
    expect(invoiceLine({...base, payment: cash, invoices: [{name: 'SINV-2', status: 'Draft', submitted: false}]})?.warn).toBe(true);
  });
  it('a DM vehicle with no driver can be assigned one on the warehouse card only', () => {
    const dm = {...base, deliveryBy: 'DM Vehicle'};
    expect(needsDriver(dm)).toBe(true);
    expect(needsDriver({...dm, driver: {name: 'Hamza', user: 'h@x'}})).toBe(false);
    expect(needsDriver({...dm, card: 'driver'})).toBe(false);
    expect(needsDriver({...dm, deliveryBy: 'Customer Pickup'})).toBe(false);
    expect(needsDriver({...dm, state: 'Cancelled', docstatus: 2})).toBe(false);
  });
  it('formats times, weights, phones and map links', () => {
    const now = new Date(2026, 11, 15, 12, 0);
    expect(stamp('2026-12-15 09:58:12.5', now)).toBe('09:58');
    expect(stamp('2026-12-14 17:05:00', now)).toBe('14 Dec 17:05');
    expect(kg(1240.4)).toBe('1,240 kg');
    expect(kg(0)).toBe('');
    expect(tel('05x 123 4567')).toBe('tel:051234567');
    expect(safeMaps('javascript:alert(1)')).toBe('');
    expect(safeMaps(' https://maps.google.com/?q=1,2 ')).toBe('https://maps.google.com/?q=1,2');
  });
});
