import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert} from 'react-native';

// The New request form of the General requests bot.
const mockSend = jest.fn(async (_r: any) => ({name: 'GMR-26-00100', state: 'Pending Review'}));
jest.mock('../src/messenger/generalRequests', () => ({
  ...(jest.requireActual('../src/messenger/generalRequests') as object),
  sendGeneralRequest: (r: any) => mockSend(r),
}));
jest.mock('../src/messenger/session', () => ({currentSession: jest.fn(), erpCall: jest.fn()}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('expo-image-picker', () => ({}));

import {GeneralRequestSheet} from '../src/messenger/components/GeneralRequestSheet';
import {requestTotal, riyals} from '../src/messenger/generalRequests';

const config = {conversationId: 'c1', types: ['Materials Requests', 'General Requests'], units: ['Nos', 'Box']};
const onClose = jest.fn();
let r: ReactTestRenderer;
const by = (label: string, prop = 'onPress') =>
  r.root.findAll(n => n.props.accessibilityLabel === label && typeof n.props[prop] === 'function')[0];
const withText = (text: string) => {
  let n: any = r.root.findAll(x => x.props.children === text)[0];
  while (n && typeof n.props.onPress !== 'function') n = n.parent;
  return n;
};
const press = async (n: any) => {
  expect(n).toBeTruthy();
  await act(async () => n.props.onPress());
};
const type = async (label: string, value: string) => {
  const n = by(label, 'onChangeText');
  expect(n).toBeTruthy();
  await act(async () => n.props.onChangeText(value));
};
const shows = (text: string) => r.root.findAll(n => n.props.children === text).length > 0;

describe('the New request form', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await act(async () => {
      r = create(<GeneralRequestSheet config={config} open onClose={onClose} />);
    });
  });

  it('sends the type, unit, quantity and price chosen, and shows the total', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    expect(shows('Materials Requests')).toBe(false); // folded until tapped
    await press(by('Request type: General Requests'));
    await press(withText('Materials Requests'));
    await type('What is it for?', 'Oil change');
    await type('Item 1', 'Engine oil');
    await press(by('One more'));
    await press(by('Unit: Nos'));
    await press(withText('Box'));
    await type('Price per unit, SAR (optional)', '750.5');
    expect(shows('1,501.00 SAR')).toBe(true);
    await press(withText('Send request'));
    expect(mockSend).toHaveBeenCalledWith(
      expect.objectContaining({type: 'Materials Requests', description: 'Oil change', items: [{name: 'Engine oil', qty: 2, unit: 'Box', price: 750.5}]}),
    );
    expect(onClose).toHaveBeenCalled();
    alert.mockRestore();
  });

  it('says what is missing and sends nothing', async () => {
    await press(withText('Send request'));
    expect(shows('Write what the request is for.')).toBe(true);
    await type('What is it for?', 'Oil change');
    await press(withText('Send request'));
    expect(shows('Every item needs a name and a quantity.')).toBe(true);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it('keeps the form and the same client id when sending fails', async () => {
    mockSend.mockRejectedValueOnce(new Error('No connection'));
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await type('What is it for?', 'Oil change');
    await type('Item 1', 'Engine oil');
    await press(withText('Send request'));
    expect(shows('No connection')).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
    await press(withText('Send request'));
    const ids = mockSend.mock.calls.map(c => c[0].clientId);
    expect(ids[0]).toBe(ids[1]);
    alert.mockRestore();
  });

  it('asks before throwing away what was typed; an empty form just closes', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    await press(by('Close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    await type('What is it for?', 'Oil change');
    await press(by('Close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    const buttons = alert.mock.calls.at(-1)![2] as any[];
    expect(buttons.map(b => b.text)).toEqual(['Keep writing', 'Discard']);
    await act(async () => buttons[1].onPress());
    expect(onClose).toHaveBeenCalledTimes(2);
    alert.mockRestore();
  });

  it('quantity never goes below one, and amounts are added per item', async () => {
    await press(by('One less'));
    expect(by('Quantity', 'onChangeText').props.value).toBe('1');
    expect(requestTotal([{name: 'a', qty: 2, unit: 'Nos', price: 10.25}, {name: 'b', qty: 3, unit: 'Nos', price: 0}])).toBe(20.5);
    expect(riyals(1234567.5)).toBe('1,234,567.50');
  });
});
