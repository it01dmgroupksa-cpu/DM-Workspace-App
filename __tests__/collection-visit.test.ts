import {canSeeCollectionVisits, collectionCaption} from '../src/visits/visitStamp';

describe('collection visit photo', () => {
  it('is in the sidebar for Awad, his three collectors and the tester only', () => {
    for (const user of ['awad@dmgroupksa.com', 'Collection.WP@dmgroupksa.com', 'collection.02@dmgroupksa.com', 'emad@dmgroupksa.com', 'emarketing@royal-consultant.com'])
      expect(canSeeCollectionVisits(user)).toBe(true);
    for (const user of ['sales@dmgroupksa.com', 'ashfaq.bhandari@dmgroupksa.com', '', null])
      expect(canSeeCollectionVisits(user)).toBe(false);
  });
  it('captions the photo with customer, collector, place, location, note and the ERP entry', () => {
    const text = collectionCaption({
      customer: 'Fence Building Trading Company',
      collector: 'Ali Abdulkarim Al-Awami',
      at: new Date(2026, 11, 16, 17, 5, 9),
      address: 'Olaya, Riyadh',
      fix: {lat: 24.7136, lng: 46.6753},
      note: ' Cheque promised Sunday ',
      entry: 'COLV-2026-00001',
    });
    expect(text.split('\n')[0]).toBe('💰 Collection visit');
    expect(text).toContain('Customer: Fence Building Trading Company');
    expect(text).toContain('Collector: Ali Abdulkarim Al-Awami');
    expect(text).toContain('Location: 24.713600, 46.675300');
    expect(text).toContain('Note: Cheque promised Sunday');
    expect(text).toContain('ERP: COLV-2026-00001');
  });
});
