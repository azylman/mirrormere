/**
 * Cursor suppression query overrides (?hide_cursor=true/false).
 * Ported from web/static/js/display.js.
 */
export function applyCursorSuppression(search?: string, root?: HTMLElement | null): void {
  const target = root !== undefined ? root : (typeof document !== 'undefined' ? document.documentElement : null);
  if (!target) return;

  const searchStr = search !== undefined ? search : (typeof window !== 'undefined' ? window.location.search : '');
  if (!searchStr) return;

  const urlParams = new URLSearchParams(searchStr);
  const hideCursor = urlParams.get('hide_cursor');

  if (hideCursor === 'true') {
    target.setAttribute('data-cursor', 'none');
  } else if (hideCursor === 'false') {
    target.removeAttribute('data-cursor');
  }
}
