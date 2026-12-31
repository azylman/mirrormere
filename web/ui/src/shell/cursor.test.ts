import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyCursorSuppression } from './cursor';

describe('applyCursorSuppression', () => {
  let root: HTMLHtmlElement;

  beforeEach(() => {
    root = document.createElement('html');
  });

  afterEach(() => {
    root.removeAttribute('data-cursor');
  });

  it('sets data-cursor="none" when hide_cursor=true', () => {
    applyCursorSuppression('?hide_cursor=true', root);
    expect(root.getAttribute('data-cursor')).toBe('none');
  });

  it('removes data-cursor when hide_cursor=false', () => {
    root.setAttribute('data-cursor', 'none');
    applyCursorSuppression('?hide_cursor=false', root);
    expect(root.getAttribute('data-cursor')).toBeNull();
  });

  it('leaves root unchanged on unrelated query parameters', () => {
    applyCursorSuppression('?foo=bar', root);
    expect(root.getAttribute('data-cursor')).toBeNull();
    applyCursorSuppression('?cursor=none', root);
    expect(root.getAttribute('data-cursor')).toBeNull();
    applyCursorSuppression('?cursor=visible', root);
    expect(root.getAttribute('data-cursor')).toBeNull();
  });
});
