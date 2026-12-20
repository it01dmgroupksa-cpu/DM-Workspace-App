import {beforeEach, describe, expect, it, jest} from '@jest/globals';

const mockErpCall = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('../src/messenger/session', () => ({
  currentSession: () => ({sid: 's1', user: 'irfanali@dm.sa'}),
  erpCall: (...args: any[]) => mockErpCall(...args),
}));
import {boardLine, decidedLine, decideSampleBoard, isSampleBoard, sampleBoardText} from '../src/messenger/sampleBoards';

const board = (over: Record<string, unknown> = {}) => ({
  doctype: 'Sample Board Order', name: 'SBO-2026-00001', state: 'Requested', modified: '2026-12-20 15:00:01', customer: 'CUST-1',
  customerName: 'ACME Contracting', project: '', size: 'Medium', note: '', items: [{code: 'I1', name: 'Tile 1'}, {code: 'I2', name: 'Tile 2'}],
  owner: {user: 'sales011@dm.sa', name: 'Ahmed Hussain'}, decidedBy: null, decidedOn: null, reason: null, image: '/private/files/b.png', ...over,
});

beforeEach(() => mockErpCall.mockReset());

describe('sample board cards', () => {
  it('knows a sample board card from other cards', () => {
    expect(isSampleBoard(board())).toBe(true);
    expect(isSampleBoard({doctype: 'Sample Board Order', name: 'x'})).toBe(false);
    expect(isSampleBoard({doctype: 'Delivery Note', items: []})).toBe(false);
    expect(isSampleBoard(null)).toBe(false);
  });

  it('Prepared asks ERP as the board maker, with no reason', async () => {
    mockErpCall.mockResolvedValueOnce({message: {status: 'Prepared', already: false}});
    expect(await decideSampleBoard('SBO-2026-00001', 'Prepared', 'ignored')).toEqual({status: 'Prepared', already: false});
    expect(mockErpCall.mock.calls[0]).toEqual(['durar_sample_board_decide', {name: 'SBO-2026-00001', action: 'Prepared', reason: ''}, 's1']);
  });

  it('Reject sends the trimmed reason', async () => {
    mockErpCall.mockResolvedValueOnce({message: {status: 'Rejected', already: false}});
    await decideSampleBoard('SBO-2026-00001', 'Rejected', '  No stock  ');
    expect(mockErpCall.mock.calls[0][1]).toEqual({name: 'SBO-2026-00001', action: 'Rejected', reason: 'No stock'});
  });

  it('a refused call says why', async () => {
    mockErpCall.mockRejectedValueOnce(Object.assign(new Error('Only the sample board maker can do this'), {status: 403}));
    await expect(decideSampleBoard('SBO-2026-00001', 'Prepared')).rejects.toThrow('Only the sample board maker can do this');
  });

  it('writes the card lines; no project is General', () => {
    expect(boardLine(board() as any, 'en')).toBe('Medium board · 2 items · ACME Contracting · General');
    expect(boardLine(board({project: 'Tower A', items: [{code: 'I1', name: 'Tile 1'}]}) as any, 'en')).toBe('Medium board · 1 item · ACME Contracting · Tower A');
    expect(decidedLine(board() as any, 'en')).toBe('');
    expect(decidedLine(board({state: 'Prepared', decidedBy: {user: 'irfanali@dm.sa', name: 'Irfan Ali'}, decidedOn: '2026-12-20 16:05:00'}) as any, 'en')).toMatch(/^Prepared by Irfan Ali · .*16:05$/);
  });

  it('has every wording in English and Arabic', () => {
    expect(Object.keys(sampleBoardText('ar')).sort()).toEqual(Object.keys(sampleBoardText('en')).sort());
  });
});
