'use strict';

document.addEventListener('DOMContentLoaded', () => {
  if (!window.api) return;

  window.api.on('status-update', (_event, data) => {
    const statusEl = document.getElementById('statusText');
    const tunnelEl = document.getElementById('tunnelStatus');
    if (statusEl && data.status) statusEl.textContent = data.status;
    if (tunnelEl && data.tunnel) tunnelEl.textContent = data.tunnel;
  });

  window.api.on('connection-count', (_event, count) => {
    const el = document.getElementById('connectionCount');
    if (el) el.textContent = count;
  });

  window.api.on('error', (_event, msg) => {
    console.error('[Renderer]', msg);
  });
});
