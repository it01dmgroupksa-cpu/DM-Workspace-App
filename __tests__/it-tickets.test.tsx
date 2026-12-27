import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert} from 'react-native';

// The IT support bot's screens: New ticket, My tickets and one ticket. ERP's answers are made up here.
const mockErp = jest.fn(async (_method: string, _args: any, _sid: string, _timeout: number): Promise<any> => ({}));
jest.mock('../src/messenger/session', () => ({
  currentSession: () => ({sid: 'sid'}),
  erpCall: (method: string, args: any, sid: string, timeout: number) => mockErp(method, args, sid, timeout),
}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('expo-image-picker', () => ({}));

import {NewTicketSheet, TicketsSheet} from '../src/messenger/components/TicketSheets';
import {readItTickets} from '../src/messenger/itTickets';

const config = {conversationId: 'c1', categories: ['Hardware', 'Printer'], priorities: ['Low', 'Medium', 'High']};
const BOSS = 'boss@x';
const row = {name: 'IT-1', subject: 'No ink', category: 'Printer', priority: 'High', state: 'Open', updated: '2026-12-27 09:00', requester: 'Ann', assignee: null, mine: false};
const ticket = {...row, can: ['assign', 'solve', 'reply', 'cancel'], details: '', photo: 0, openedBy: '', log: [{n: 1, at: '2026-12-27 09:00', by: 'Ann', kind: 'opened', text: '', who: ''}]};
const onClose = jest.fn();
jest.setTimeout(30_000); // the first render loads the screen's modules
let r: ReactTestRenderer;
let manager = false;
let fail = '';
const sent = (action: string) => mockErp.mock.calls.map(c => c[1]).filter(a => a.action === action);
const withText = (text: string) => {
  let n: any = r.root.findAll(x => x.props.children === text)[0];
  while (n && typeof n.props.onPress !== 'function') n = n.parent;
  return n;
};
const shows = (text: string) => r.root.findAll(n => n.props.children === text).length > 0;
const press = async (text: string) => {
  const n = withText(text);
  expect(n).toBeTruthy();
  await act(async () => n.props.onPress());
};
const type = async (label: string, value: string) => {
  const n = r.root.findAll(x => x.props.accessibilityLabel === label && typeof x.props.onChangeText === 'function')[0];
  expect(n).toBeTruthy();
  await act(async () => n.props.onChangeText(value));
};
const open = async (el: React.ReactElement) => {
  await act(async () => {
    r = create(el);
  });
};

afterEach(async () => {
  await act(async () => r?.unmount());
});
beforeEach(() => {
  jest.clearAllMocks();
  manager = false;
  fail = '';
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  mockErp.mockImplementation(async (_m, args) => {
    if (fail === args.action) throw new Error('No connection');
    if (args.action === 'list')
      return {message: {manager: manager ? 1 : 0, technicians: manager ? [{user: 'tech@x', name: 'Tess'}, {user: BOSS, name: 'Bo'}] : [], tickets: [row]}};
    return {message: {ticket: args.action === 'assign' ? {...ticket, state: 'Assigned', assignee: {user: args.user, name: 'Tess'}} : ticket}};
  });
});

describe('what the panel sends', () => {
  it('shows the ticket buttons only with a chat and the choices', () => {
    expect(readItTickets({...config, bot: 'x'})).toEqual(config);
    for (const raw of [null, {}, {...config, conversationId: ''}, {...config, categories: []}]) expect(readItTickets(raw)).toBeNull();
  });
});

describe('New ticket', () => {
  it('says what is missing, then sends what was chosen', async () => {
    await open(<NewTicketSheet config={config} onClose={onClose} />);
    await press('Send ticket');
    expect(shows('Write what the problem is.')).toBe(true);
    await type('What is the problem?', 'No ink');
    await press('Send ticket');
    expect(shows('Choose what it is about.')).toBe(true);
    expect(sent('submit')).toEqual([]);
    await press('Printer');
    await press('Send ticket');
    expect(sent('submit')[0]).toMatchObject({subject: 'No ink', category: 'Printer', priority: 'Medium'});
    expect(sent('submit')[0]).not.toHaveProperty('employee');
    expect(onClose).toHaveBeenCalled();
  });

  it('keeps the form and the same id when sending fails, so a retry makes one ticket', async () => {
    await open(<NewTicketSheet config={config} onClose={onClose} />);
    await type('What is the problem?', 'No ink');
    await press('Printer');
    fail = 'submit';
    await press('Send ticket');
    expect(shows('No connection')).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    fail = '';
    await press('Send ticket');
    const ids = sent('submit').map(a => a.client_id);
    expect(ids).toHaveLength(2);
    expect(ids[0]).toBe(ids[1]);
  });

  it('offers "for someone else" to the IT manager only', async () => {
    await open(<NewTicketSheet config={config} onClose={onClose} />);
    expect(shows('Who has the problem?')).toBe(false);
    manager = true;
    await open(<NewTicketSheet config={config} onClose={onClose} />);
    expect(shows('Who has the problem?')).toBe(true);
  });
});

describe('My tickets', () => {
  it('the manager gives a ticket to someone, and is called "Me"', async () => {
    manager = true;
    await open(<TicketsSheet me={BOSS} onClose={onClose} />);
    expect(shows('Give to someone (1)')).toBe(true);
    await press('No ink');
    expect(shows('Me')).toBe(true);
    expect(shows('Bo')).toBe(false);
    await press('Tess');
    expect(sent('assign')[0]).toMatchObject({name: 'IT-1', user: 'tech@x'});
    expect(shows('Move it to')).toBe(true);
  });

  it('a message needs words, and a retry of the same step keeps its id', async () => {
    await open(<TicketsSheet me="ann@x" onClose={onClose} />);
    await press('No ink');
    await press('Send message');
    expect(shows('Write your message first.')).toBe(true);
    expect(sent('reply')).toEqual([]);
    await type('Write a message…', 'Any news?');
    fail = 'reply';
    await press('Send message');
    fail = '';
    await press('Send message');
    await type('Write a message…', 'Thanks');
    await press('Send message');
    const ids = sent('reply').map(a => a.client_id);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).not.toBe(ids[1]);
  });

  it('shows only the steps ERP allows', async () => {
    mockErp.mockImplementation(async (_m, args) => ({
      message: args.action === 'list' ? {manager: 0, technicians: [], tickets: [row]} : {ticket: {...ticket, state: 'Solved', can: ['reopen']}},
    }));
    await open(<TicketsSheet me="ann@x" onClose={onClose} />);
    await press('No ink');
    expect(shows('Reopen')).toBe(true);
    for (const label of ['Send message', 'Start work', 'Cancel ticket', 'Give it to']) expect(shows(label)).toBe(false);
  });
});
