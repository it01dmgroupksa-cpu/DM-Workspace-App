import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create} from 'react-test-renderer';
import {Linking, Text} from 'react-native';
import * as Location from 'expo-location';
import {
  accuracyText,
  addressOf,
  coordsText,
  currentFix,
  locationPayload,
  mapsUrls,
} from '../src/messenger/location';
import {LocationCard} from '../src/messenger/components/LocationCard';
import {replyThumbKind} from '../src/messenger/components/ReplyThumb';
import {preview} from '../src/messenger/format';

const loc = jest.mocked(Location) as any;

describe('sharing a location', () => {
  it('the payload is rounded, finite and carries the address only when there is one', () => {
    expect(locationPayload({latitude: 24.7135517, longitude: 46.6752957, accuracy: 12.6}, '  King Fahd Rd,\n Olaya ')).toEqual({
      lat: 24.713552,
      lng: 46.675296,
      accuracy: 13,
      address: 'King Fahd Rd, Olaya',
    });
    expect(locationPayload({latitude: 1, longitude: 2, accuracy: null}, '')).toEqual({lat: 1, lng: 2});
    expect(locationPayload({latitude: Number.NaN, longitude: 2})).toBeNull();
    expect(locationPayload({latitude: 91, longitude: 2})).toBeNull();
    expect(locationPayload({latitude: 1, longitude: 2}, 'x'.repeat(400))?.address).toHaveLength(300);
  });

  it('builds one address line from what the geocoder found', () => {
    expect(addressOf({formattedAddress: 'King Fahd Rd, Olaya, Riyadh 12211, Saudi Arabia'})).toBe(
      'King Fahd Rd, Olaya, Riyadh 12211, Saudi Arabia',
    );
    // iOS: the parts, without saying the street twice.
    expect(
      addressOf({name: '12 Olaya St', streetNumber: '12', street: 'Olaya St', district: 'Olaya', city: 'Riyadh', region: 'Riyadh', country: 'Saudi Arabia'}),
    ).toBe('12 Olaya St, Olaya, Riyadh, Saudi Arabia');
    expect(addressOf(null)).toBe('');
    expect(addressOf({})).toBe('');
  });

  it('says how accurate the fix is, and the coordinates', () => {
    expect(accuracyText(12.4)).toBe('Accurate to 12 m');
    expect(accuracyText(1500)).toBe('Accurate to 1.5 km');
    expect(accuracyText(2000)).toBe('Accurate to 2 km');
    expect(accuracyText(undefined)).toBe('');
    expect(coordsText({lat: 24.7, lng: -46.123})).toBe('24.700000, -46.123000');
  });

  it('opens Google Maps on Android and Apple Maps on an iPhone, with a web fallback', () => {
    const place = {lat: 24.713552, lng: 46.675296, address: 'Olaya & Co'};
    expect(mapsUrls(place, 'android')).toEqual([
      'geo:24.713552,46.675296?q=24.713552,46.675296(Olaya%20%26%20Co)',
      'https://maps.google.com/?q=24.713552,46.675296',
    ]);
    expect(mapsUrls(place, 'ios')).toEqual([
      'maps://?q=Olaya%20%26%20Co&ll=24.713552,46.675296',
      'https://maps.apple.com/?q=Olaya%20%26%20Co&ll=24.713552,46.675296',
    ]);
  });

  it('the chat list and the reply bar call it a Location', () => {
    const c: any = {kind: 'direct', last: {id: 'x', sender: 'me', kind: 'location', body: 'Olaya', at: '2026-12-01T00:00:00Z'}};
    expect(preview(c, 'me', new Map())).toBe('📍 Location');
    expect(replyThumbKind({kind: 'location', location: {lat: 1, lng: 2}} as any)).toBe('location');
    expect(replyThumbKind({kind: 'image', file: {name: 'a.jpg', size: 1}} as any)).toBe('photo');
    expect(replyThumbKind({kind: 'file', file: {name: 'a.mp4', mime: 'video/mp4', size: 1}} as any)).toBe('video');
    expect(replyThumbKind({kind: 'file', file: {name: 'a.pdf', mime: 'application/pdf', size: 1}} as any)).toBeNull();
    expect(replyThumbKind({kind: 'image', deleted: true} as any)).toBeNull();
  });
});

describe('finding the current position', () => {
  beforeEach(() => {
    loc.Accuracy = {High: 6, Balanced: 3};
    loc.hasServicesEnabledAsync = jest.fn(async () => true);
    loc.reverseGeocodeAsync = jest.fn(async () => [{formattedAddress: 'Olaya, Riyadh'}]);
    loc.requestForegroundPermissionsAsync.mockResolvedValue({status: 'granted'});
    loc.getCurrentPositionAsync.mockResolvedValue({coords: {latitude: 24.71, longitude: 46.67, accuracy: 20}});
  });

  it('asks for balanced accuracy and adds the address', async () => {
    await expect(currentFix()).resolves.toEqual({
      location: {lat: 24.71, lng: 46.67, accuracy: 20, address: 'Olaya, Riyadh'},
      geocoded: true,
    });
    expect(loc.getCurrentPositionAsync).toHaveBeenCalledWith({accuracy: 3});
  });

  it('a refused permission says so clearly', async () => {
    loc.requestForegroundPermissionsAsync.mockResolvedValue({status: 'denied'});
    await expect(currentFix()).rejects.toThrow('Location permission denied');
  });

  it('without an address (offline) the coordinates still go', async () => {
    loc.reverseGeocodeAsync = jest.fn(async () => {
      throw new Error('offline');
    });
    await expect(currentFix()).resolves.toEqual({location: {lat: 24.71, lng: 46.67, accuracy: 20}, geocoded: false});
  });

  it('location services off', async () => {
    loc.getCurrentPositionAsync.mockRejectedValue(new Error('no fix'));
    loc.hasServicesEnabledAsync = jest.fn(async () => false);
    await expect(currentFix()).rejects.toThrow('Location services are off');
  });
});

describe('the location card', () => {
  it('shows the address, coordinates and accuracy, and opens the maps app', async () => {
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true as never);
    let view!: ReturnType<typeof create>;
    await act(async () => {
      view = create(<LocationCard location={{lat: 24.713552, lng: 46.675296, accuracy: 9, address: 'Olaya St'}} />);
    });
    const texts = view.root.findAllByType(Text).map(t => [].concat(t.props.children).join(''));
    expect(texts).toEqual(expect.arrayContaining(['Olaya St', '24.713552, 46.675296', 'Accurate to 9 m', 'Open in Maps']));
    const card = view.root.find(n => typeof n.props.onPress === 'function' && /Open in Maps/.test(n.props.accessibilityLabel || ''));
    await act(async () => {
      card.props.onPress();
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(String(open.mock.calls[0][0])).toMatch(/^(geo:|maps:)/);
    open.mockRestore();
  });

  it('without an address it says Location', async () => {
    let view!: ReturnType<typeof create>;
    await act(async () => {
      view = create(<LocationCard location={{lat: 1, lng: 2}} />);
    });
    const texts = view.root.findAllByType(Text).map(t => [].concat(t.props.children).join(''));
    expect(texts).toContain('Location');
    expect(texts.some(t => t.startsWith('Accurate'))).toBe(false);
  });
});
