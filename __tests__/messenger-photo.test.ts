import {describe, expect, it} from '@jest/globals';
import {editedName, isPhoto} from '../src/messenger/photo/files';
import {EDITOR_HTML, MAX_SIDE} from '../src/messenger/photo/editorHtml';

describe('photo preview before sending', () => {
  it('opens the preview for photos only', () => {
    expect(isPhoto({mime: 'image/jpeg'})).toBe(true);
    expect(isPhoto({mime: 'image/heic'})).toBe(true);
    expect(isPhoto({mime: 'video/mp4'})).toBe(false);
    expect(isPhoto({mime: 'application/pdf'})).toBe(false);
  });

  it('names an edited photo as a JPEG next to the original name', () => {
    expect(editedName('IMG_0042.HEIC')).toBe('IMG_0042-edited.jpg');
    expect(editedName('photo-1.jpg')).toBe('photo-1-edited.jpg');
    expect(editedName('IMG_0042-edited.jpg')).toBe('IMG_0042-edited.jpg');
    expect(editedName('')).toBe('photo-edited.jpg');
  });

  it('the editor page crops, draws, undoes and answers the app', () => {
    for (const piece of ['cropApply', 'penBtn', 'cropTurn', 'undo', "type:'done'", "type:'cancel'", 'ReactNativeWebView.postMessage'])
      expect(EDITOR_HTML).toContain(piece);
    expect(EDITOR_HTML).toContain(`MAX=${MAX_SIDE}`);
    // The page's own script must parse: a broken editor would trap the photo.
    const script = EDITOR_HTML.split('<script>')[1].split('</script>')[0];
    // eslint-disable-next-line no-new-func -- only parses the script
    expect(() => new Function(script)).not.toThrow();
  });
});
