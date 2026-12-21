jest.mock('../src/messenger/session', () => ({
  currentSession: jest.fn(() => ({sid: 'sid-1'})),
  erpCall: jest.fn(async () => ({message: {name: 'GMR-26-00100', state: 'Pending Review'}})),
}));
import {currentSession, erpCall} from '../src/messenger/session';
import {
  filledItems,
  readGeneralRequests,
  requestArgs,
  requestProblem,
  sendGeneralRequest,
} from '../src/messenger/generalRequests';

const base = {
  clientId: 'gr-abc12345',
  type: 'General Requests',
  description: '  Engine oil for 5034 ZJS ',
  details: 'line 1\nline 2 ',
  items: [
    {name: ' Engine oil 5L ', qty: 2, unit: 'Nos', price: 95.5},
    {name: 'Filter', qty: 1, unit: 'Pcs', price: 0},
  ],
};

describe('the General requests bot', () => {
  it('shows only with the flag: a chat id and the form choices from bootstrap', () => {
    expect(readGeneralRequests(null)).toBeNull();
    expect(readGeneralRequests({conversationId: '', types: ['A'], units: ['Nos']})).toBeNull();
    expect(readGeneralRequests({conversationId: 'c1', types: [], units: ['Nos']})).toBeNull();
    expect(readGeneralRequests({conversationId: 'c1', types: ['A', 3], units: ['Nos']})).toEqual({conversationId: 'c1', types: ['A'], units: ['Nos']});
  });

  it('asks for the purpose and a name and quantity on every item', () => {
    expect(requestProblem({description: 'ok', items: base.items})).toBe('gr.need.description');
    expect(requestProblem({description: 'Oil', items: []})).toBe('gr.need.items');
    expect(requestProblem({description: 'Oil', items: [{name: 'x', qty: 0, unit: 'Nos', price: 0}]})).toBe('gr.need.items');
    expect(requestProblem({description: 'Oil', items: base.items})).toBeNull();
    // an empty row is left out; a row with only a price still needs its name
    expect(filledItems([{name: ' ', qty: 1, unit: 'Nos', price: 0}, {name: '', qty: 1, unit: 'Nos', price: 5}])).toHaveLength(1);
  });

  it('sends ERP the form as the signed-in person, prices per unit', async () => {
    expect(requestArgs({...base, photo: {base64: 'AAA', name: 'p.jpg'}})).toEqual({
      action: 'submit',
      client_id: 'gr-abc12345',
      request_type: 'General Requests',
      description: 'Engine oil for 5034 ZJS',
      details: 'line 1\nline 2',
      items: JSON.stringify([
        {name: 'Engine oil 5L', description: 'Engine oil 5L', qty: 2, unit: 'Nos', price: 95.5},
        {name: 'Filter', description: 'Filter', qty: 1, unit: 'Pcs', price: 0},
      ]),
      image: 'AAA',
      image_name: 'p.jpg',
    });
    expect(await sendGeneralRequest(base)).toEqual({name: 'GMR-26-00100', state: 'Pending Review'});
    expect(erpCall).toHaveBeenCalledWith('durar_general_request', expect.objectContaining({client_id: 'gr-abc12345'}), 'sid-1', 60_000);
    (currentSession as jest.Mock).mockReturnValueOnce(null);
    await expect(sendGeneralRequest(base)).rejects.toThrow('Sign in');
  });
});
