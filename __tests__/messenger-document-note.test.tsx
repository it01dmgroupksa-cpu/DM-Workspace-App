import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals';
import React from 'react';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';
import {Alert, Text, TextInput} from 'react-native';

// Approval cards in a chat (DocumentCard): Forward, and Approve with an optional note.

jest.mock('../src/messenger/session', () => ({currentSession: () => ({sid: 's1', user: 'info@dm.sa'}), erpCall: jest.fn()}));
jest.mock('../src/messenger/errorLog', () => ({logError: jest.fn()}));
jest.mock('../src/messenger/components/MediaViewer', () => ({Pdf: () => null}));
jest.mock('../src/messenger/downloads', () => ({
  canShareFiles: () => false,
  dropErpPdf: jest.fn(),
  loadErpPdfViewer: jest.fn(),
  saveLocalPdf: jest.fn(),
  shareLocal: jest.fn(),
}));
jest.mock('../src/messenger/whatsapp', () => ({shareErpPdf: jest.fn()}));
jest.mock('../src/twoFactor', () => ({deviceLang: () => 'en'}));

import {DocumentCard} from '../src/messenger/components/DocumentCard';
import {erpCall} from '../src/messenger/session';
import type {Message} from '../src/messenger/types';

const card = (approval: Record<string, unknown>, id = 'm1'): Message =>
  ({
    id,
    conversationId: 'c1',
    sender: 'durar-assistant',
    kind: 'text',
    body: 'card',
    createdAt: '2026-12-17T05:00:00.000Z',
    approval: {
      kind: 'document',
      doctype: 'Sales Order',
      name: 'SO-1',
      state: 'Pending CEO Approval',
      modified: '2026-12-17 09:00:00',
      currency: 'SAR',
      total: 1150,
      netTotal: 1000,
      partyName: 'Acme Trading',
      actors: {Approve: ['info@dm.sa'], Reject: ['info@dm.sa']},
      history: [
        {state: 'Created', at: '2026-12-17 08:00:00'},
        {state: 'Pending CEO Approval', at: '2026-12-17 09:00:00'},
      ],
      ...approval,
    },
  }) as unknown as Message;

const texts = (r: ReactTestRenderer) => r.root.findAllByType(Text).map(t => [t.props.children].flat().join(''));
const press = (r: ReactTestRenderer, match: (props: any) => boolean) =>
  act(() => {
    r.root.find(n => typeof n.props.onPress === 'function' && match(n.props)).props.onPress();
  });

describe('approval cards in a chat', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-12-17T11:30:00.000Z')); // 14:30 Riyadh
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('Forward hands the card to the forward screen; not on a salary change', () => {
    const onForward = jest.fn();
    const m = card({doctype: 'Quotation', name: 'Q-1'}, 'm-fwd');
    let r!: ReactTestRenderer;
    act(() => {
      r = create(<DocumentCard m={m} onForward={onForward} />);
    });
    press(r, p => p.testID === 'approval-forward');
    expect(onForward).toHaveBeenCalledWith(m);
    act(() => {
      r = create(<DocumentCard m={card({doctype: 'Salary Change'}, 'm-salary')} onForward={onForward} />);
    });
    expect(texts(r)).not.toContain('Forward');
  });

  describe('Approve with an optional note (quotations)', () => {
    const says = (label: string) => (p: any) => p.children && [p.children].flat().some((c: any) => c?.props?.children === label);
    const erp = erpCall as unknown as jest.Mock<any>;
    beforeEach(() => {
      erp.mockReset();
      erp.mockResolvedValue({message: {}});
    });
    const quotation = (over = {}, id = 'm-note') => card({doctype: 'Quotation', name: 'Q-1', canNote: true, ...over}, id);
    const open = (m: Message) => {
      let r!: ReactTestRenderer;
      act(() => {
        r = create(<DocumentCard m={m} />);
      });
      return r;
    };
    const sent = () => erp.mock.calls.filter(c => c[0] === 'durar_doc_approval_decide').map(c => c[1]);
    const settle = () => act(async () => {});

    it('sends the note with the approval', async () => {
      const r = open(quotation());
      press(r, says('Approve'));
      const box = r.root.findByType(TextInput);
      expect(box.props.placeholder).toBe('Note for the sales staff (optional)');
      expect(box.props.autoFocus).toBe(false);
      expect(texts(r)).not.toContain('Margin too low'); // reasons are for Reject
      expect(sent()).toEqual([]); // nothing is approved by the first tap
      act(() => box.props.onChangeText('Deliver before the 30th'));
      press(r, says('Approve'));
      await settle();
      expect(sent()).toEqual([{doctype: 'Quotation', name: 'Q-1', action: 'Approve', reason: 'Deliver before the 30th'}]);
    });

    it('approves without one, and a reason typed for Reject and cancelled does not become the note', async () => {
      const r = open(quotation());
      press(r, says('Reject'));
      act(() => r.root.findByType(TextInput).props.onChangeText('Margin too low'));
      press(r, says('Cancel'));
      press(r, says('Approve'));
      expect(r.root.findByType(TextInput).props.value).toBe('');
      press(r, says('Approve'));
      await settle();
      expect(sent()).toEqual([{doctype: 'Quotation', name: 'Q-1', action: 'Approve', reason: ''}]);
    });

    it('a document without notes only asks to confirm', () => {
      const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
      const r = open(quotation({canNote: false}));
      press(r, says('Approve'));
      expect(r.root.findAllByType(TextInput)).toHaveLength(0);
      expect(alert).toHaveBeenCalledWith('Approve Q-1?', expect.any(String), expect.any(Array));
      alert.mockRestore();
    });

    it("shows the approver's note on the card", () => {
      const r = open(quotation({approverNote: 'Safwan Ameer: Special price'}));
      expect(texts(r)).toEqual(expect.arrayContaining(['Note', 'Safwan Ameer: Special price']));
    });
  });
});
