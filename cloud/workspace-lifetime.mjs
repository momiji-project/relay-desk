export function workspaceExpired(mode, expires, now=Date.now()) {
  return mode === 'demo' && Number.isFinite(expires) && expires <= now;
}
