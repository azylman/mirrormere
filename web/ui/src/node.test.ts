import { afterEach, describe, expect, it } from 'vitest';
import { getDisplayNodeId, withNodeParam } from './node';

describe('node helpers', () => {
  const originalPath = window.location.pathname + window.location.search + window.location.hash;

  afterEach(() => {
    window.history.replaceState({}, '', originalPath || '/');
    delete document.body.dataset.node;
  });

  it('returns empty string when neither query param nor dataset.node is set', () => {
    window.history.replaceState({}, '', '/display');
    expect(getDisplayNodeId()).toBe('');
  });

  it('reads and trims ?node= from window.location.search', () => {
    window.history.replaceState({}, '', '/display?node=%20apolosign%20');
    document.body.dataset.node = 'cockpit';
    expect(getDisplayNodeId()).toBe('apolosign');
  });

  it('falls back to document.body.dataset.node when query param is absent or blank', () => {
    window.history.replaceState({}, '', '/display?node=%20');
    document.body.dataset.node = 'cockpit';
    expect(getDisplayNodeId()).toBe('cockpit');
  });

  it('returns url unchanged when nodeId is empty', () => {
    window.history.replaceState({}, '', '/display');
    expect(withNodeParam('api/events')).toBe('api/events');
    expect(withNodeParam('api/events', '')).toBe('api/events');
    expect(withNodeParam('api/events', '   ')).toBe('api/events');
  });

  it('appends node query param using ? or & and preserves hashes', () => {
    expect(withNodeParam('api/events', 'apolosign')).toBe('api/events?node=apolosign');
    expect(withNodeParam('api/events?lastEventId=12', 'apolosign')).toBe(
      'api/events?lastEventId=12&node=apolosign',
    );
    expect(withNodeParam('api/events#stream', 'my node')).toBe(
      'api/events?node=my%20node#stream',
    );
    expect(withNodeParam('api/events?a=1#stream', 'cockpit')).toBe(
      'api/events?a=1&node=cockpit#stream',
    );
  });

  it('uses active display node from location or body dataset when nodeId is omitted', () => {
    window.history.replaceState({}, '', '/display?node=apolosign');
    expect(withNodeParam('api/screens')).toBe('api/screens?node=apolosign');

    window.history.replaceState({}, '', '/display');
    document.body.dataset.node = 'cockpit';
    expect(withNodeParam('api/widgets/clock')).toBe('api/widgets/clock?node=cockpit');
  });

  it('honors explicit empty nodeId over active display node', () => {
    window.history.replaceState({}, '', '/display?node=apolosign');
    expect(withNodeParam('api/events', '')).toBe('api/events');
  });
});
