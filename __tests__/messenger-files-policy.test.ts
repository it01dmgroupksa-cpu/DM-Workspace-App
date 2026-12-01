import {describe, expect, it} from '@jest/globals';
import {pdfViewerUrl} from '../src/messenger/components/MediaViewer';

describe('Messenger PDF viewer link', () => {
  it('is the same signed file link with /view', () => {
    expect(pdfViewerUrl('https://panel.example/api/messenger/v1/files/f1?t=abc.def')).toBe(
      'https://panel.example/api/messenger/v1/files/f1/view?t=abc.def',
    );
    expect(pdfViewerUrl('https://panel.example/api/messenger/v1/files/f1')).toBe(
      'https://panel.example/api/messenger/v1/files/f1/view',
    );
  });
});
