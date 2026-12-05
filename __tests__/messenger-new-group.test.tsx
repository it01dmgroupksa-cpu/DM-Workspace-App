import {beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert, TextInput} from 'react-native';

// A new group can get a picture and a description at creation: both are set right after the
// group is made, with the existing groups.image and groups.update.

const mockMessenger: any = {
  me: 'me@dm.sa',
  people: new Map(),
  peopleVersion: () => 0,
  loadDirectory: jest.fn(async () => {}),
  createGroup: jest.fn(async () => 'g9'),
  groupAction: jest.fn(async () => ({})),
  openDirect: jest.fn(async () => 'd1'),
};
jest.mock('../src/messenger/store', () => ({
  useMessenger: () => ({messenger: mockMessenger, version: 1}),
}));
const mockUpload = jest.fn(async () => ({id: 'file9'}));
jest.mock('../src/messenger/api', () => ({
  relay: jest.fn(async () => ({members: []})),
  uploadGroupImage: (...args: any[]) => (mockUpload as any)(...args),
}));
const mockPick = jest.fn(async () => ({uri: 'file:///g.jpg', name: 'g.jpg', mime: 'image/jpeg'}));
jest.mock('../src/messenger/groupPhoto', () => ({pickGroupPhoto: () => mockPick()}));
// The people picker: one button per test person.
jest.mock('../src/messenger/components/Picker', () => {
  const {Pressable} = require('react-native');
  return {
    Picker: ({onToggle}: any) => (
      <Pressable accessibilityLabel="pick ali" onPress={() => onToggle({user: 'ali@dm.sa', name: 'Ali'})} />
    ),
  };
});

import {NewChatScreen} from '../src/messenger/screens/NewChatScreen';

const nav = (): any => ({replace: jest.fn(), goBack: jest.fn(), navigate: jest.fn()});
const pressable = (r: ReactTestRenderer, label: string) =>
  r.root.findAll(n => typeof n.props.onPress === 'function' && n.props.accessibilityLabel === label)[0];
const input = (r: ReactTestRenderer, match: (p: any) => boolean) =>
  r.root.findAll(n => n.type === TextInput && match(n.props))[0];
async function make(navigation: any, {photo, description}: {photo?: boolean; description?: string}) {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<NewChatScreen navigation={navigation} route={{key: 'n', name: 'NewChat', params: {group: true}} as any} />);
  });
  await act(async () => input(r, p => p.placeholder === 'Group name').props.onChangeText('Drivers'));
  if (description !== undefined)
    await act(async () => input(r, p => p.accessibilityLabel === 'Group description').props.onChangeText(description));
  if (photo) await act(async () => pressable(r, 'Add group picture').props.onPress());
  await act(async () => pressable(r, 'pick ali').props.onPress());
  await act(async () => pressable(r, 'Done').props.onPress());
  return r;
}
beforeEach(() => {
  jest.clearAllMocks();
  mockMessenger.groupAction.mockImplementation(async () => ({}));
});

describe('new group', () => {
  it('with a picture and a description: made, then both set, then the chat opens', async () => {
    const navigation = nav();
    const r = await make(navigation, {photo: true, description: '  Night shift  '});
    expect(mockMessenger.createGroup).toHaveBeenCalledWith('Drivers', ['ali@dm.sa']);
    expect(mockUpload).toHaveBeenCalledWith('g9', {uri: 'file:///g.jpg', name: 'g.jpg', mime: 'image/jpeg'});
    expect(mockMessenger.groupAction).toHaveBeenCalledWith('groups.image', {conversationId: 'g9', fileId: 'file9'});
    expect(mockMessenger.groupAction).toHaveBeenCalledWith('groups.update', {conversationId: 'g9', description: 'Night shift'});
    expect(navigation.replace).toHaveBeenCalledWith('Chat', {id: 'g9'});
    await act(async () => r.unmount());
  });

  it('without them: only the group is made', async () => {
    const navigation = nav();
    const r = await make(navigation, {});
    expect(mockUpload).not.toHaveBeenCalled();
    expect(mockMessenger.groupAction).not.toHaveBeenCalled();
    expect(navigation.replace).toHaveBeenCalledWith('Chat', {id: 'g9'});
    await act(async () => r.unmount());
  });

  it('a picture that fails still opens the new group and says so', async () => {
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    mockMessenger.groupAction.mockImplementation(async (op: string) => {
      if (op === 'groups.image') throw new Error('upload failed');
      return {};
    });
    const navigation = nav();
    const r = await make(navigation, {photo: true, description: 'x'});
    expect(navigation.replace).toHaveBeenCalledWith('Chat', {id: 'g9'});
    expect(alert).toHaveBeenCalledWith('New group', expect.stringContaining('picture could not be set'));
    alert.mockRestore();
    await act(async () => r.unmount());
  });
});
