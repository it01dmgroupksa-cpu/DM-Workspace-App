import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert} from 'react-native';

// An IT support ticket's card in the chat. ERP's answers are made up here.
const mockErp = jest.fn(async (_method: string, _args: any, _sid: string, _timeout: number): Promise<any> => ({}));
jest.mock('../src/messenger/session', () => ({
  currentSession: () => ({sid: 'sid'}),
  erpCall: (method: string, args: any, sid: string, timeout: number) => mockErp(method, args, sid, timeout),
}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('expo-image-picker', () => ({}));
jest.mock('../src/messenger/components/ChatImage', () => ({ChatImage: () => null}));

import {TicketCard} from '../src/messenger/components/TicketCard';
import {TicketLink} from '../src/messenger/components/TicketLink';
import {isTicketCard, ticketNumber} from '../src/messenger/itTickets';

const approval = {
  doctype: 'IT Help Desk Request', name: 'IT-1', subject: 'No ink', details: '2nd floor', category: 'Printer', priority: 'High', state: 'Open',
  requester: 'Ann', assignee: '', last: {kind: 'opened', by: 'Ann', who: '', text: '', at: '2026-12-30 09:00'}, buttons: ['open', 'assign'], seq: 1, since: 1,
};
const ticket = {name: 'IT-1', subject: 'No ink', category: 'Printer', priority: 'High', state: 'Open', updated: '', requester: 'Ann', assignee: null as any, mine: false, can: ['assign', 'reply'], details: '', photo: 0, openedBy: '', log: []};
jest.setTimeout(30_000); // the first render loads the screen's modules
let r: ReactTestRenderer;
let fail = '';
let taken: any = null;
let n = 0;
const onView = jest.fn();
const sent = (action: string) => mockErp.mock.calls.map(c => c[1]).filter(a => a.action === action);
const shows = (text: string) => r.root.findAll(x => x.props.children === text).length > 0;
const button = (label: string) => r.root.findAll(x => x.props.accessibilityLabel === label && typeof x.props.onPress === 'function')[0];
const press = async (label: string) => {
  let x: any = button(label) || r.root.findAll(y => y.props.children === label)[0];
  while (x && typeof x.props.onPress !== 'function') x = x.parent;
  expect(x).toBeTruthy();
  await act(async () => x.props.onPress());
};
const message = (over = {}, file?: object) => ({id: `m${n}`, approval: {...approval, ...over}, file}) as any;
const card = async (over = {}, file?: object) => {
  n++;
  await act(async () => {
    r = create(<TicketCard m={message(over, file)} me="boss@x" onView={onView} />);
  });
};

afterEach(async () => {
  await act(async () => r?.unmount());
});
beforeEach(() => {
  jest.clearAllMocks();
  fail = '';
  taken = null;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockErp.mockImplementation(async (_m, args) => {
    if (fail === args.action) throw new Error('No connection');
    if (args.action === 'list') return {message: {manager: 1, technicians: [{user: 'tech@x', name: 'Tess'}, {user: 'boss@x', name: 'Bo'}], tickets: []}};
    return {message: {ticket: {...ticket, assignee: taken}}};
  });
});

describe('the ticket card', () => {
  it('is only for a ticket from the panel', () => {
    expect(isTicketCard(approval)).toBe(true);
    expect(isTicketCard({doctype: 'IT Help Desk Request'})).toBe(false);
    expect(isTicketCard(null)).toBe(false);
  });

  it('shows the ticket and the buttons the panel gave', async () => {
    await card();
    for (const x of ['No ink', 'IT-1', '2nd floor', 'Ann', 'Nobody yet', 'Printer', 'High: slows my work', 'New']) expect(shows(x)).toBe(true);
    expect(button('Assign')).toBeTruthy();
    expect(button('Start work')).toBeFalsy();
    expect(button('Photo of the problem')).toBeFalsy();
  });

  it('opens the photo full screen', async () => {
    await card({}, {url: 'https://x/1.jpg', width: 100, height: 80});
    await press('Photo of the problem');
    expect(onView).toHaveBeenCalled();
  });

  it('shows what was asked last; someone it moved away from gets no buttons', async () => {
    await card({state: 'Waiting', assignee: 'Tess', buttons: ['open'], last: {kind: 'waiting', by: 'Tess', who: '', text: 'Which printer?', at: '2026-12-30 10:00'}});
    expect(shows('Which printer?')).toBe(true);
    await card({assignee: 'Dan', last: null, buttons: []});
    expect(button('Open ticket')).toBeFalsy();
  });

  it('Assign asks who, and the button waits for the next step of the card', async () => {
    await card();
    await press('Assign');
    expect(shows('Me')).toBe(true);
    await press('Tess');
    expect(sent('assign')[0]).toMatchObject({name: 'IT-1', user: 'tech@x'});
    expect(button('Assign')).toBeFalsy();
    await act(async () => r.update(<TicketCard m={message({state: 'Assigned', assignee: 'Bo', buttons: ['open', 'start', 'solve'], seq: 2})} me="boss@x" onView={onView} />));
    expect(button('Start work')).toBeTruthy();
  });

  it('Assign on a ticket someone has by now says who', async () => {
    taken = {user: 'dan@x', name: 'Dan'};
    await card();
    await press('Assign');
    expect(Alert.alert).toHaveBeenCalledWith('IT-1', 'Dan has this ticket already.');
    expect(shows('Tess')).toBe(false);
  });

  it('Start work: a retry keeps its id, another action never shares it', async () => {
    await card({state: 'Assigned', assignee: 'Bo', buttons: ['open', 'start', 'solve']});
    fail = 'start';
    await press('Start work');
    expect(Alert.alert).toHaveBeenCalledWith('Not done', 'No connection');
    await press('Start work');
    const ids = sent('start').map(a => a.client_id);
    expect(ids[0]).toBe(ids[1]);
    await press('Solved');
    await press('Mark this ticket as solved?');
    expect(sent('solve')[0].client_id).not.toBe(ids[0]);
  });

  it('Solved sends the note', async () => {
    await card({state: 'In Progress', assignee: 'Bo', buttons: ['open', 'solve']});
    await press('Solved');
    expect(sent('solve')).toEqual([]);
    const box = r.root.findAll(x => x.props.accessibilityLabel === 'What was done? (optional) Ann reads it.' && typeof x.props.onChangeText === 'function')[0];
    await act(async () => box.props.onChangeText(' New ink '));
    await press('Mark this ticket as solved?');
    expect(sent('solve')[0]).toMatchObject({name: 'IT-1', note: 'New ink'});
  });

  it('Open ticket shows that ticket at once', async () => {
    await card();
    await press('Open ticket');
    expect(sent('get')[0]).toMatchObject({name: 'IT-1'});
    expect(shows('Send message')).toBe(true);
    expect(shows('Give it to')).toBe(true);
  });

  it('a solved one folds to a line and opens with a tap', async () => {
    await card({state: 'Solved', assignee: 'Tess', buttons: ['open']});
    expect(button('Open ticket')).toBeFalsy();
    await act(async () => r.root.findAll(x => typeof x.props.onPress === 'function')[0].props.onPress());
    expect(button('Open ticket')).toBeTruthy();
  });
});

describe("the button under the bot's message about a ticket", () => {
  it('finds the ticket the message names', () => {
    expect(ticketNumber('💬 Bo\nIT-HDR-26-03492 · No ink\nWhich printer?')).toBe('IT-HDR-26-03492');
    expect(ticketNumber('Hello')).toBe('');
  });

  it('says Reply in ticket for a question, Open ticket otherwise, and opens that ticket', async () => {
    const body = '💬 Bo\nIT-HDR-26-1 · No ink\nWhich printer?';
    await act(async () => {
      r = create(<TicketLink name="IT-HDR-26-1" body={body} me="ann@x" />);
    });
    await press('Reply in ticket');
    expect(sent('get')[0].name).toBe('IT-HDR-26-1');
    await act(async () => r.update(<TicketLink name="IT-HDR-26-1" body={'✅ Solved by Bo.\nIT-HDR-26-1 · No ink'} me="ann@x" />));
    expect(button('Open ticket')).toBeTruthy();
  });
});
