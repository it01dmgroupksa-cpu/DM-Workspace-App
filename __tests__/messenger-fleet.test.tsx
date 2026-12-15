import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create} from 'react-test-renderer';
import {Linking, Text, TextInput} from 'react-native';

const mockErpCall = jest.fn<(...args: any[]) => Promise<any>>();
jest.mock('../src/messenger/session', () => ({
  currentSession: () => ({sid: 's1', user: 'monitor@dm.sa'}),
  erpCall: (...args: any[]) => mockErpCall(...args),
}));
import {fleetDuration, fleetLink, fleetRow, loadFleetStatus, resetFleet, reviewFleet, stateText} from '../src/messenger/fleet';
import {FleetCard} from '../src/messenger/components/FleetCard';
import {selectable} from '../src/messenger/selection';

const idle = {
  name: 'FA-1',
  type: 'Idle',
  plate: '1234 ABD',
  vehicle: 'VH-9',
  driver: 'Imran',
  model: 'Hilux',
  phone: '+966 50-123 4567',
  minutes: 75.4,
  since: '2026-12-06 09:15:00',
  lat: 24.7,
  lng: 46.6,
  place: 'Imran home',
  placeType: 'Home',
  address: 'Olaya, Riyadh',
};
const off = {name: 'FA-2', type: 'Engine off', vehicle: 'VH-3', minutes: 20, since: '2026-12-06 10:00:00'};
const message = (alerts: any[], link = 'https://dmgroup.frappe.cloud/app/vehicle-tracking#alerts') =>
  ({
    id: 'm1',
    conversationId: 'c1',
    sender: 'fleet-alerts@dmgroupksa.com',
    kind: 'text',
    body: 'Fleet alerts',
    createdAt: '2026-12-06T10:05:00Z',
    approval: {doctype: 'Fleet Alert Batch', at: '2026-12-06 10:05:00', link, alerts},
  }) as any;
const texts = (r: any) => r.root.findAllByType(Text).map((n: any) => [].concat(n.props.children).join(''));
// The pressable that carries the label and the press handler (the outermost match).
const pressables = (node: any) => node.findAll((n: any) => typeof n.props.onPress === 'function' && n.props.accessibilityLabel, {deep: false});
const button = (r: any, label: string) => pressables(r.root).find((n: any) => n.props.accessibilityLabel === label);

beforeEach(() => {
  mockErpCall.mockReset();
  resetFleet();
});

describe('fleet alert rows', () => {
  it('lays out a row as the web card does', () => {
    const v = fleetRow(idle);
    expect(v).toMatchObject({
      colour: '#d97706',
      label: 'Idle, engine on',
      when: '1 h 15 min · since 09:15',
      plate: '1234 ABD',
      place: 'Home · Imran home',
      home: true,
      phone: '+966501234567',
      at: {lat: 24.7, lng: 46.6, address: 'Olaya, Riyadh'},
    });
    // No plate: the vehicle; no saved place, no driver, no position.
    expect(fleetRow(off)).toMatchObject({plate: 'VH-3', place: 'Not a saved place', home: false, driver: 'No driver assigned', at: null, phone: ''});
    // Out of duty shows only since when; an unknown type keeps its own name.
    expect(fleetRow({name: 'x', type: 'Out of duty', minutes: 30, since: '2026-12-06 07:00:00'}).when).toBe('since 07:00');
    expect(fleetRow({name: 'x', type: 'Speeding'})).toMatchObject({label: 'Speeding', colour: '#2563eb'});
    expect(fleetRow(idle, 'ar').label).toBe('متوقف والمحرك يعمل');
  });

  it('durations and the ERP link', () => {
    expect(fleetDuration(45)).toBe('45 min');
    expect(fleetDuration(60)).toBe('1 h');
    expect(fleetDuration(130)).toBe('2 h 10 min');
    expect(fleetLink({link: 'https://erp/x'})).toBe('https://erp/x');
    expect(fleetLink({link: 'javascript:alert(1)'})).toBe('');
    expect(stateText({review_status: 'Excused', review_note: 'At the workshop'})).toBe('Excused: At the workshop');
  });

  it('is not selectable (it has its own buttons)', () => {
    expect(selectable(message([idle]))).toBe(false);
  });
});

describe("ERP's fleet_tracking", () => {
  it('Reviewed and Excuse run ERP with Messenger\'s session; an excuse needs a reason', async () => {
    mockErpCall.mockResolvedValue({message: {}});
    await reviewFleet('FA-1', 'Reviewed');
    expect(mockErpCall).toHaveBeenLastCalledWith('fleet_tracking', {action: 'review', name: 'FA-1', status: 'Reviewed', note: ''}, 's1');
    await expect(reviewFleet('FA-2', 'Excused', ' ok ')).rejects.toThrow('short reason');
    expect(mockErpCall).toHaveBeenCalledTimes(1);
    await reviewFleet('FA-2', 'Excused', ' Fuel stop ');
    expect(mockErpCall).toHaveBeenLastCalledWith('fleet_tracking', {action: 'review', name: 'FA-2', status: 'Excused', note: 'Fuel stop'}, 's1');
  });

  it("ERP's refusal reaches the person as ERP worded it", async () => {
    mockErpCall.mockRejectedValueOnce(Object.assign(new Error('Vehicle Tracking is limited to fleet monitors'), {status: 403}));
    await expect(reviewFleet('FA-1', 'Reviewed')).rejects.toThrow('fleet monitors');
  });

  it('asks the state of each row once, and stays quiet when ERP refuses', async () => {
    mockErpCall.mockRejectedValueOnce(new Error('no role'));
    await loadFleetStatus(['FA-1', 'FA-2', 'FA-1']);
    expect(mockErpCall).toHaveBeenCalledWith('fleet_tracking', {action: 'status', names: JSON.stringify(['FA-1', 'FA-2'])}, 's1');
    await loadFleetStatus(['FA-1', 'FA-2']);
    expect(mockErpCall).toHaveBeenCalledTimes(1);
  });
});

describe('the card', () => {
  it('shows each row with its buttons; a row ERP says is reviewed loses Reviewed / Excuse', async () => {
    mockErpCall.mockResolvedValueOnce({message: {'FA-2': {review_status: 'Reviewed', review_note: ''}}});
    let r: any;
    await act(async () => {
      r = create(<FleetCard m={message([idle, off])} />);
    });
    const all = texts(r);
    expect(all).toEqual(expect.arrayContaining(['🚗 Fleet Alerts', '2 new · 10:05', '1234 ABD', 'KSA', 'Idle, engine on', 'Engine off', 'Reviewed', 'Open all in Vehicle Tracking']));
    const row2 = r.root.findByProps({testID: 'fleet-row-FA-2'});
    expect(pressables(row2).map((n: any) => n.props.accessibilityLabel)).not.toContain('Reviewed');
    const row1 = r.root.findByProps({testID: 'fleet-row-FA-1'});
    expect(pressables(row1).map((n: any) => n.props.accessibilityLabel)).toEqual(['Call driver', 'Map', 'Reviewed', 'Excuse…']);
  });

  it('Excuse asks for a reason in the card, then saves it and shows it', async () => {
    mockErpCall.mockResolvedValueOnce({message: {}}).mockResolvedValueOnce({message: {}});
    let r: any;
    await act(async () => {
      r = create(<FleetCard m={message([idle])} />);
    });
    await act(async () => button(r, 'Excuse…').props.onPress());
    expect(button(r, 'Excuse').props.disabled).toBe(true);
    await act(async () => r.root.findByType(TextInput).props.onChangeText('Waiting for loading'));
    await act(async () => button(r, 'Excuse').props.onPress());
    expect(mockErpCall).toHaveBeenLastCalledWith('fleet_tracking', {action: 'review', name: 'FA-1', status: 'Excused', note: 'Waiting for loading'}, 's1');
    expect(texts(r)).toContain('Excused: Waiting for loading');
    expect(button(r, 'Reviewed')).toBeUndefined();
  });

  it('Call driver dials the number', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as any);
    let r: any;
    mockErpCall.mockResolvedValue({message: {}});
    await act(async () => {
      r = create(<FleetCard m={message([idle])} />);
    });
    await act(async () => button(r, 'Call driver').props.onPress());
    expect(open).toHaveBeenCalledWith('tel:+966501234567');
  });
});
