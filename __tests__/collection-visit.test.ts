import * as visits from '../src/visits/visitStamp';
import {collectionCaption} from '../src/visits/visitStamp';

describe('collection visit photo', () => {
  it("lists no team in this public repository: the panel's flag decides who sees it", () => {
    expect(Object.keys(visits)).not.toContain('canSeeCollectionVisits');
    expect(Object.keys(visits)).not.toContain('COLLECTION_TEAM');
    expect(Object.keys(visits)).not.toContain('VISIT_TESTERS');
  });
  it('captions the photo with customer, collector, place, location, note and the ERP entry', () => {
    const text = collectionCaption({
      customer: 'Fence Building Trading Company',
      collector: 'Yousef Saleh Al-Harbi',
      at: new Date(2026, 11, 16, 17, 5, 9),
      address: 'Olaya, Riyadh',
      fix: {lat: 24.7136, lng: 46.6753},
      note: ' Cheque promised Sunday ',
      entry: 'COLV-2026-00001',
    });
    expect(text.split('\n')[0]).toBe('💰 Collection visit');
    expect(text).toContain('Customer: Fence Building Trading Company');
    expect(text).toContain('Collector: Yousef Saleh Al-Harbi');
    expect(text).toContain('Location: 24.713600, 46.675300');
    expect(text).toContain('Note: Cheque promised Sunday');
    expect(text).toContain('ERP: COLV-2026-00001');
  });
});
