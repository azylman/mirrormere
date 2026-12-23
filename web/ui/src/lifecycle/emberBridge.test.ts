import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncEmberPowerPolicy } from './emberBridge';

function clearBridge(): void {
  delete (window as unknown as { EmberBridge?: unknown }).EmberBridge;
}

function setBridge(bridge: unknown): void {
  (window as unknown as { EmberBridge?: unknown }).EmberBridge = bridge;
}

describe('syncEmberPowerPolicy', () => {
  afterEach(() => {
    delete document.body.dataset.powerPolicy;
    clearBridge();
  });

  it('forwards data-power-policy JSON to window.EmberBridge.setDisplayPolicy', () => {
    const policy = '{"mode":"dim","dim_brightness":0.15,"overlay_opacity":0}';
    document.body.dataset.powerPolicy = policy;
    const setDisplayPolicy = vi.fn();
    setBridge({ setDisplayPolicy });

    expect(syncEmberPowerPolicy(document, window)).toBe(true);
    expect(setDisplayPolicy).toHaveBeenCalledTimes(1);
    expect(setDisplayPolicy).toHaveBeenCalledWith(policy);
  });

  it('trims whitespace around data-power-policy before forwarding', () => {
    document.body.dataset.powerPolicy = '  {"mode":"none"}  ';
    const setDisplayPolicy = vi.fn();
    setBridge({ setDisplayPolicy });

    expect(syncEmberPowerPolicy(document, window)).toBe(true);
    expect(setDisplayPolicy).toHaveBeenCalledWith('{"mode":"none"}');
  });

  it('is a no-op when data-power-policy is absent or blank', () => {
    const setDisplayPolicy = vi.fn();
    setBridge({ setDisplayPolicy });

    expect(syncEmberPowerPolicy(document, window)).toBe(false);
    document.body.dataset.powerPolicy = '   ';
    expect(syncEmberPowerPolicy(document, window)).toBe(false);
    expect(setDisplayPolicy).not.toHaveBeenCalled();
  });

  it('is a no-op when window.EmberBridge or setDisplayPolicy is missing', () => {
    document.body.dataset.powerPolicy = '{"mode":"dim"}';

    expect(syncEmberPowerPolicy(document, window)).toBe(false);
    setBridge({});
    expect(syncEmberPowerPolicy(document, window)).toBe(false);
  });

  it('swallows and logs bridge errors without throwing', () => {
    document.body.dataset.powerPolicy = '{"mode":"dim"}';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    setBridge({
      setDisplayPolicy: () => {
        throw new Error('bridge unavailable');
      },
    });

    expect(syncEmberPowerPolicy(document, window)).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
