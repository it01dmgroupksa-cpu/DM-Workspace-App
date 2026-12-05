import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert, Linking, Text} from 'react-native';

jest.mock('../src/messenger/recording', () => ({
  begin: jest.fn(async () => 'recording'),
  status: jest.fn(() => ({elapsed: 0, metering: -20})),
  pause: jest.fn(async () => {}),
  resume: jest.fn(async () => {}),
  finish: jest.fn(async () => ({uri: 'file:///v.m4a', duration: 3})),
  abort: jest.fn(async () => {}),
  remove: jest.fn(),
  sizeOf: jest.fn(async () => 1234),
}));
jest.mock('../src/messenger/voice', () => ({close: jest.fn(async () => {})}));
jest.mock('expo-audio', () => ({
  useAudioPlayer: () => ({play: jest.fn(), pause: jest.fn(), seekTo: jest.fn(async () => {})}),
  useAudioPlayerStatus: () => ({playing: false, currentTime: 0, duration: 3, didJustFinish: false}),
}));

import * as mic from '../src/messenger/recording';
import {clearDrafts, draftFor} from '../src/messenger/recorder';
import {
  VoiceRecorder,
  type VoiceRecorderHandle,
} from '../src/messenger/components/VoiceRecorder';

const recording = mic as jest.Mocked<typeof mic>;
jest.setTimeout(30000); // the first render loads the screen's modules
const flush = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

// A touch for PanResponder, at (x, y) from where it started.
function touch(x: number, y: number) {
  const t = Date.now();
  return {
    nativeEvent: {touches: [], changedTouches: [], timestamp: t},
    touchHistory: {
      numberActiveTouches: 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: t,
      touchBank: [
        {
          touchActive: true,
          startPageX: 0,
          startPageY: 0,
          startTimeStamp: t,
          currentPageX: x,
          currentPageY: y,
          currentTimeStamp: t,
          previousPageX: 0,
          previousPageY: 0,
          previousTimeStamp: t,
        },
      ],
    },
  };
}

let view: ReactTestRenderer;
let handle: React.RefObject<VoiceRecorderHandle | null>;
let onFiles: jest.Mock;

async function mount(chat = 'c1') {
  handle = React.createRef<VoiceRecorderHandle>();
  onFiles = jest.fn();
  await act(async () => {
    view = create(
      <VoiceRecorder ref={handle} conversationId={chat} inCall={false} showMic onFiles={onFiles}>
        <Text>message box</Text>
      </VoiceRecorder>,
    );
    await flush();
  });
}
const micButton = () =>
  view.root.findAll(
    n => n.props.accessibilityLabel === 'Record voice message' && !!n.props.onResponderGrant,
  )[0];
const button = (label: string) =>
  view.root.findAll(n => n.props.accessibilityLabel === label && !!n.props.onPress)[0];
const texts = () =>
  view.root.findAllByType(Text).map(t => [t.props.children].flat().join(''));

async function hold() {
  await act(async () => {
    micButton().props.onResponderGrant(touch(0, 0));
    await flush();
  });
}
async function wait(ms: number, elapsed: number) {
  recording.status.mockReturnValue({elapsed, metering: -20});
  await act(async () => {
    jest.advanceTimersByTime(ms);
    await flush();
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  recording.begin.mockResolvedValue('recording');
  recording.finish.mockResolvedValue({uri: 'file:///v.m4a', duration: 3});
});
afterEach(() => {
  clearDrafts();
  jest.useRealTimers();
});

describe('VoiceRecorder', () => {
  it('hold, then release: sends the voice note to the chat', async () => {
    await mount();
    await hold();
    expect(recording.begin).toHaveBeenCalledTimes(1);
    expect(texts()).toContain('Slide to cancel');
    await wait(3000, 3);
    await act(async () => {
      micButton().props.onResponderRelease(touch(0, 0));
      await flush();
    });
    expect(recording.finish).toHaveBeenCalledTimes(1);
    expect(onFiles).toHaveBeenCalledWith(
      [expect.objectContaining({uri: 'file:///v.m4a', mime: 'audio/mp4', size: 1234})],
      true,
      'c1',
    );
    expect(texts()).toContain('message box');
  });

  it('a quick tap does not send and shows the hint', async () => {
    await mount();
    await hold();
    await act(async () => {
      micButton().props.onResponderRelease(touch(0, 0));
      await flush();
    });
    expect(onFiles).not.toHaveBeenCalled();
    expect(recording.abort).toHaveBeenCalled();
    expect(texts()).toContain('Hold to record, release to send');
  });

  it('sliding left cancels', async () => {
    await mount();
    await hold();
    await wait(2000, 2);
    await act(async () => {
      micButton().props.onResponderMove(touch(-200, 0));
      micButton()?.props.onResponderRelease(touch(-200, 0));
      await flush();
    });
    expect(recording.abort).toHaveBeenCalled();
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('sliding up locks: then stop shows the preview, and send sends it', async () => {
    await mount();
    await hold();
    await wait(2000, 2);
    await act(async () => {
      micButton().props.onResponderMove(touch(0, -150));
      await flush();
    });
    expect(button('Pause recording')).toBeTruthy();
    await act(async () => {
      button('Stop and listen').props.onPress();
      await flush();
    });
    expect(onFiles).not.toHaveBeenCalled();
    expect(button('Listen to the voice message')).toBeTruthy();
    expect(draftFor('c1')).toMatchObject({uri: 'file:///v.m4a'});
    await act(async () => {
      button('Send voice message').props.onPress();
      await flush();
    });
    expect(onFiles).toHaveBeenCalledWith([expect.objectContaining({uri: 'file:///v.m4a'})], true, 'c1');
    expect(draftFor('c1')).toBeNull();
  });

  it('closing the chat while holding keeps a draft and sends nothing; it shows on coming back', async () => {
    await mount();
    await hold();
    await wait(4000, 4);
    expect(handle.current?.recording()).toBe(true);
    await act(async () => {
      view.unmount();
      await flush();
    });
    expect(recording.finish).toHaveBeenCalledTimes(1);
    expect(onFiles).not.toHaveBeenCalled();
    expect(draftFor('c1')).toMatchObject({chat: 'c1', uri: 'file:///v.m4a'});
    await mount();
    expect(button('Listen to the voice message')).toBeTruthy();
    await act(async () => {
      button('Delete voice message').props.onPress();
      await flush();
    });
    expect(recording.remove).toHaveBeenCalledWith('file:///v.m4a');
    expect(draftFor('c1')).toBeNull();
    expect(onFiles).not.toHaveBeenCalled();
  });

  it('leave() (the chat closing) while locked keeps a draft and sends nothing', async () => {
    await mount();
    await act(async () => {
      micButton().props.onAccessibilityTap(); // a screen reader's double tap: locked at once
      await flush();
    });
    expect(button('Stop and listen')).toBeTruthy();
    await wait(5000, 5);
    await act(async () => {
      handle.current?.leave();
      await flush();
    });
    expect(onFiles).not.toHaveBeenCalled();
    expect(draftFor('c1')).toMatchObject({chat: 'c1'});
    expect(button('Listen to the voice message')).toBeTruthy();
  });

  it('a too short recording left behind is thrown away, not kept or sent', async () => {
    recording.finish.mockResolvedValue({uri: 'file:///short.m4a', duration: 0.3});
    await mount();
    await hold();
    await act(async () => {
      handle.current?.leave();
      await flush();
    });
    expect(recording.remove).toHaveBeenCalledWith('file:///short.m4a');
    expect(onFiles).not.toHaveBeenCalled();
    expect(draftFor('c1')).toBeNull();
  });

  it('microphone denied: explains and offers Settings', async () => {
    recording.begin.mockResolvedValue('denied');
    const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    const settings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined as never);
    await mount();
    await hold();
    expect(alert).toHaveBeenCalled();
    const buttons = alert.mock.calls[0][2] as {text: string; onPress?: () => void}[];
    buttons.find(b => b.text === 'Open Settings')!.onPress!();
    expect(settings).toHaveBeenCalled();
    expect(texts()).toContain('message box');
  });

  it('warns near the limit', async () => {
    await mount();
    await hold();
    await wait(200, 15 * 60 - 20);
    expect(texts()).toContain('0:20 left');
  });
});
