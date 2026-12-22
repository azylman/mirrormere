/**
 * Reads the active display node ID from the URL query string (?node=<id>),
 * falling back to document.body.dataset.node rendered by the server.
 */
export function getDisplayNodeId(): string {
  if (typeof window !== 'undefined') {
    const param = new URLSearchParams(window.location.search).get('node')?.trim();
    if (param) return param;
  }
  if (typeof document !== 'undefined') {
    const datasetNode = document.body.dataset.node?.trim();
    if (datasetNode) return datasetNode;
  }
  return '';
}

/**
 * Appends `node=<encoded>` to a relative or absolute URL when a node ID is
 * active. Returns `url` unchanged when no node ID is set.
 */
export function withNodeParam(url: string, nodeId?: string): string {
  const effective = (nodeId ?? getDisplayNodeId()).trim();
  if (!effective) return url;

  const hashIndex = url.indexOf('#');
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url;
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : '';
  const sep = base.includes('?') ? '&' : '?';
  return `${base}${sep}node=${encodeURIComponent(effective)}${hash}`;
}
