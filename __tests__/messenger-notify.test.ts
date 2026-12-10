import {describe, expect, it} from '@jest/globals';
import {chatOf} from '../src/messenger/notify';

// Which chat a notification in the tray belongs to, whatever shape Android hands it back in.
const shown = (data: any) => ({request: {identifier: 'x', content: {data}}}) as any;

describe('the chat of a notification in the tray', () => {
  it("reads the push's data as sent", () => {
    expect(chatOf(shown({type: 'message', conversationId: 'c1', messageId: 'm1'}))).toBe('c1');
  });

  it("reads Android's raw extras, where the push's data is a JSON string under body", () => {
    const body = JSON.stringify({type: 'message', conversationId: 'c2'});
    expect(chatOf(shown({body, 'android.title': 'Omar'}))).toBe('c2');
  });

  it('reads the app\'s own Android chat notifications', () => {
    expect(chatOf(shown({type: 'message', conversationId: 'c3', 'android.messages': null}))).toBe('c3');
  });

  it('leaves everything else alone: calls, "reply not sent", other apps\' text', () => {
    expect(chatOf(shown({type: 'call', conversationId: 'c1', callId: 'k'}))).toBeNull();
    expect(chatOf(shown({type: 'reply-notice', conversationId: 'c1'}))).toBeNull();
    expect(chatOf(shown({body: 'not json'}))).toBeNull();
    expect(chatOf(shown(null))).toBeNull();
  });
});
