interface EmberDisplayPolicyBridge {
  setDisplayPolicy?: ((policyJson: string) => void) | undefined;
}

/**
 * Forwards the server-rendered display power policy JSON from
 * `<body data-power-policy="...">` to `window.EmberBridge.setDisplayPolicy`.
 * Safe no-op on standard browsers and Wayland kiosks.
 */
export function syncEmberPowerPolicy(doc: Document, win: Window): boolean {
  const rawJson = doc.body.dataset.powerPolicy?.trim();
  if (!rawJson) {
    return false;
  }
  const bridge = (win as unknown as { EmberBridge?: EmberDisplayPolicyBridge | undefined }).EmberBridge;
  if (typeof bridge?.setDisplayPolicy !== 'function') {
    return false;
  }
  try {
    bridge.setDisplayPolicy(rawJson);
    return true;
  } catch (err: unknown) {
    console.warn('[mirrormere] failed to sync EMBER display power policy:', err);
    return false;
  }
}
