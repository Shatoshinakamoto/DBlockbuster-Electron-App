const { contextBridge, ipcRenderer } = require('electron/renderer');
const fs = require('node:fs');
const os = require('os');
const path = require('node:path');
const { DBr, DB, getDB, getDBr } = require('./lib/db.js');
const { isElementEmpty, toggleVisibility, removePath, refreshManageList, guiDoubleCheck } = require('./lib/utils.js');
const { populateStatus } = require('./lib/status.js');
const { readConfig, updateConfig } = require('./lib/settings.js');

window.db = DB;
window.dbr = DBr;
window.getDbr = getDBr();

const homeDirectory = os.homedir();
const destinationDirectory = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp');
const destinationConfigPath = path.join(destinationDirectory, 'config.json');
const configContent = fs.existsSync(destinationConfigPath)
  ? fs.readFileSync(destinationConfigPath, 'utf-8')
  : fs.readFileSync(path.join(__dirname, 'config.json'), 'utf-8');
const configJSON = JSON.parse(configContent);

window.manageId = undefined;
window.manageType = undefined;

const ALLOWED_SEND_CHANNELS = new Set([
  'asynchronous-message',
  'counter-value',
  'update:addFile',
  'update:providerCount',
  'update:viewerCount',
  'content:refresh'
]);

let cachedApiPort = configJSON.http_port || 2097;
async function getApiBaseUrl() {
  try {
    const p = await ipcRenderer.invoke('api:port');
    if (p && Number.isFinite(p)) cachedApiPort = p;
  } catch (_) {}
  return `http://127.0.0.1:${cachedApiPort}`;
}

function showToast(message, type = 'info') {
  try {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = `dbb-toast dbb-toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add('is-visible'));
    setTimeout(() => {
      toast.classList.remove('is-visible');
      setTimeout(() => { if (toast.parentElement) toast.remove(); }, 260);
    }, 3800);
  } catch (_) {}
}

contextBridge.exposeInMainWorld('toastApi', {
  show: (message, type) => showToast(message, type)
});

contextBridge.exposeInMainWorld('electronAPI', {
  onUpdateCounter: (callback) => ipcRenderer.on('update-counter', (_event, value) => callback(value)),
  counterValue: (value) => ipcRenderer.send('counter-value', value),
  ipc: {
    send: (channel, ...args) => {
      if (ALLOWED_SEND_CHANNELS.has(channel)) {
        ipcRenderer.send(channel, ...args);
      }
    }
  },
  config: configJSON,
  onAddFile: (value) => ipcRenderer.send('update:addFile', value),
  onAddFileResponse: (callback) => ipcRenderer.on('response:addFile', (_event, payload) => callback(payload)),
  pickVideoFiles: () => ipcRenderer.invoke('dialog:pickVideoFiles'),
  getProviderStats: () => ipcRenderer.invoke('get:providerStats'),
  updateProviderCount: (count) => ipcRenderer.send('update:providerCount', count),
  updateViewerCount: (count) => ipcRenderer.send('update:viewerCount', count)
});

contextBridge.exposeInMainWorld('api', {
  cardClicked: (id, type, obj) => manageCardClicked(id, type, obj),
  removePath: (value, t, id, index) => removePath(value, t, id, index),
  refresh_manage: () => populateManage(),
  refresh_status: () => { populateStatus(); loadDatabaseStats(); },
  refresh_episode: (season) => populateManageEpisode(season),
  refresh_season: () => populateManageSeason(),
});

ipcRenderer.on('asynchronous-reply', () => {});
ipcRenderer.send('asynchronous-message', 'ping');

ipcRenderer.on('response:addFile', (_event, arg) => {
  if (!arg) return;
  if (arg.type === 'success') {
    const label = arg.title ? `${arg.title} (${arg.quality || 'HD'})` : (arg.path || 'Video file');
    showToast(`Added to decentralized library: ${label}`, 'success');
    trackNotification('Media Added', `${label} — ${arg.path || ''}`);
    const logList = document.getElementById('activeFilesList');
    if (logList) {
      const li = document.createElement('li');
      li.className = 'upload-log-item upload-log-ok';
      li.textContent = `[${new Date().toLocaleTimeString()}] Added ${label} -> ${arg.path || ''}`;
      logList.prepend(li);
    }
    loadDatabaseStats();
    populateStatus();
  } else if (arg.type === 'failed') {
    const reason = arg.reason === 'axios'
      ? 'TMDB lookup failed — check internet or TMDB token'
      : arg.reason === 'missing_file'
        ? 'Selected file could not be read from disk'
        : `Database error${arg.message ? ': ' + arg.message : ''}`;
    showToast(`Could not add file: ${reason}`, 'error');
    const logList = document.getElementById('activeFilesList');
    if (logList) {
      const li = document.createElement('li');
      li.className = 'upload-log-item upload-log-err';
      li.textContent = `[${new Date().toLocaleTimeString()}] Failed: ${reason}`;
      logList.prepend(li);
    }
  }
});

// ============================================
// MANAGE LIBRARY
// ============================================
function manageCardClicked(id, type, obj) {
  window.manageId = id;
  window.manageType = type;
  const listElement = document.getElementById('manageList');
  const tvselector = document.getElementById('administrationContainerTV');
  const container2 = document.getElementById('administrationContainer2');
  if (!listElement || !container2) return;
  container2.style.display = '';
  listElement.innerHTML = '';
  switch (type) {
    case 'movie': {
      if (tvselector) tvselector.style.display = 'none';
      const movieresults = getDBr().prepare('SELECT * FROM "Movies" WHERE Id=?').all(id);
      listElement.innerHTML = '';
      for (const item of movieresults) {
        const element = document.createElement('li');
        const cleanPath = item.FilePath.toString().replace(/^"(.*)"$/, '$1');
        const span = document.createElement('span');
        span.className = 'manage-path-text';
        span.textContent = `#${item.FileIndex} [${item.Quality || 'HD'}] ${cleanPath}`;
        const button = document.createElement('button');
        button.className = 'btn-danger-sm';
        button.textContent = 'Remove';
        button.onclick = function () {
          removePath(item.FilePath, this, item.Id, item.FileIndex);
        };
        element.appendChild(span);
        element.appendChild(button);
        listElement.append(element);
      }
      break;
    }
    case 'tv': {
      const loadSE = getDBr().prepare('SELECT * FROM "Providable" WHERE Id=?').all(id);
      if (loadSE.length) {
        window.manageSeason = loadSE[0].Season;
        window.manageEpisode = loadSE[0].Episode;
        populateManageSeason();
        if (tvselector) tvselector.style.display = '';
        const tvresults = getDBr().prepare('SELECT * FROM "TVShows" WHERE Id=? AND Season=? AND Episode=?').all(id, window.manageSeason, window.manageEpisode);
        listElement.innerHTML = '';
        for (const item of tvresults) {
          const element = document.createElement('li');
          const cleanPath = item.FilePath.toString().replace(/^"(.*)"$/, '$1');
          const span = document.createElement('span');
          span.className = 'manage-path-text';
          span.textContent = `S${item.Season}E${item.Episode} #${item.FileIndex} [${item.Quality || 'HD'}] ${cleanPath}`;
          const button = document.createElement('button');
          button.className = 'btn-danger-sm';
          button.textContent = 'Remove';
          button.onclick = function () {
            removePath(item.FilePath, this, item.Id, item.FileIndex);
          };
          element.appendChild(span);
          element.appendChild(button);
          listElement.append(element);
        }
      }
      break;
    }
  }
  guiDoubleCheck(true, obj);
}

function populateManage() {
  const mainElement = document.getElementById('administrationList');
  if (!mainElement) return;
  mainElement.innerHTML = '';
  const populateResults = getDBr().prepare('SELECT Id,Type,Name,Info,Date,BackgroundImageUrl,MAX(Season) AS Season,MAX(Episode) AS Episode,MAX(AmountOfFiles) AS AmountOfFiles FROM Providable GROUP BY Id, Type, Name, Info, Date, BackgroundImageUrl').all();
  if (populateResults.length === 0) {
    mainElement.innerHTML = '<li class="empty-state-card">No titles in your shared library yet. Browse Movies, TV Shows, or Search TMDB to add your first video file.</li>';
    return;
  }
  for (const obj of populateResults) {
    const newelement = document.createElement('li');
    newelement.innerHTML = `<figure class="card__thumbnail"></figure>
      <h3 class="card-title">${escHtml(obj.Name)}</h3>
      <div class="card-content">
        <h3>${obj.Type === 'tv' ? 'TV Series' : 'Movie'}</h3>
        <p>${escHtml(String(obj.Info || '').substring(0, 180))}</p>
      </div>
      <div class="card-link-wrapper">
        <p class="card-link">${escHtml(obj.Date || '')}</p>
      </div>`;
    if (obj.BackgroundImageUrl) {
      newelement.setAttribute('style', `background:url('${obj.BackgroundImageUrl}'); background-repeat: no-repeat; background-size: cover; background-position: center;`);
    }
    newelement.setAttribute('id', 'manage-' + obj.Id);
    newelement.setAttribute('class', 'card');
    newelement.onclick = function () {
      manageCardClicked(obj.Id, obj.Type, this);
    };
    mainElement.append(newelement);
  }
}

function populateManageSeason() {
  const result = getDBr().prepare('SELECT * FROM ( SELECT Id,Type,Name,Info,Date,BackgroundImageUrl,Season,Episode,AmountOfFiles,ROW_NUMBER() OVER (PARTITION BY Season ORDER BY Episode DESC) AS row_num FROM Providable WHERE Id=? ) AS ranked WHERE row_num=1').all(window.manageId);
  const seasonList = document.getElementById('seasonSelector');
  if (seasonList && result.length) {
    seasonList.innerHTML = '';
    for (const obj of result) {
      const element = document.createElement('option');
      element.value = obj.Season;
      element.innerText = obj.Season;
      seasonList.appendChild(element);
    }
    populateManageEpisodes(window.manageId, window.manageSeason);
  }
}

function populateManageEpisodes(id, season) {
  const result = getDBr().prepare('SELECT * FROM Providable WHERE Id=? AND Season=?').all(id, season);
  const episodeList = document.getElementById('episodeSelector');
  if (episodeList && result.length) {
    episodeList.innerHTML = '';
    for (const obj of result) {
      const element = document.createElement('option');
      element.value = obj.Episode;
      element.innerText = obj.Episode;
      episodeList.appendChild(element);
    }
  }
  refreshManageList();
}

function populateManageEpisode(season) {
  const result = getDBr().prepare('SELECT * FROM Providable WHERE Id=? AND Season=?').all(window.manageId, season);
  if (!result.length) return;
  window.manageEpisode = result[0].Episode;
  const episodeList = document.getElementById('episodeSelector');
  if (episodeList) {
    episodeList.innerHTML = '';
    for (const obj of result) {
      const element = document.createElement('option');
      element.value = obj.Episode;
      element.innerText = obj.Episode;
      episodeList.appendChild(element);
    }
  }
  refreshManageList();
}

// ============================================
// NOTIFICATION HISTORY
// ============================================
const notificationHistory = [];

function trackNotification(title, body) {
  notificationHistory.unshift({
    title,
    body,
    time: new Date().toISOString()
  });
  if (notificationHistory.length > 50) notificationHistory.pop();
  renderNotificationHistory();
}

function renderNotificationHistory() {
  const container = document.getElementById('notification-history');
  if (!container) return;
  if (notificationHistory.length === 0) {
    container.innerHTML = '<p class="muted-placeholder">No recent activity notifications yet.</p>';
    return;
  }
  container.innerHTML = notificationHistory.map(n => {
    const ago = getTimeAgo(new Date(n.time));
    return `<div class="notif-item">
      <div><span class="notif-title">${escHtml(n.title)}</span><br><span class="notif-body">${escHtml(n.body)}</span></div>
      <span class="notif-time">${ago}</span>
    </div>`;
  }).join('');
}

function getTimeAgo(date) {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return Math.floor(seconds / 60) + 'm ago';
  if (seconds < 86400) return Math.floor(seconds / 3600) + 'h ago';
  return Math.floor(seconds / 86400) + 'd ago';
}

// ============================================
// SECURITY DASHBOARD, ADVISOR & MODERATION
// ============================================
let securityRefreshTimer = null;

contextBridge.exposeInMainWorld('securityApi', {
  refresh: () => refreshSecurityDashboard(),
  startAutoRefresh: () => startSecurityAutoRefresh(),
  stopAutoRefresh: () => stopSecurityAutoRefresh(),
  autoHarden: () => runAutoHarden(),
  refreshModeration: () => refreshModerationPanel()
});

async function fetchSecurityData() {
  try {
    return await ipcRenderer.invoke('security:dashboard');
  } catch (_) {
    const base = await getApiBaseUrl();
    const res = await fetch(`${base}/api/v1/security`);
    return res.json();
  }
}

async function runAutoHarden() {
  const btn = document.getElementById('sec-harden-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Hardening...'; }
  try {
    let result;
    try {
      result = await ipcRenderer.invoke('security:harden');
    } catch (_) {
      const base = await getApiBaseUrl();
      const res = await fetch(`${base}/api/v1/security/harden`, { method: 'POST' });
      result = await res.json();
    }
    const count = (result && result.actions ? result.actions.length : 0);
    if (count > 0) {
      showToast(`Applied ${count} security hardening fix${count === 1 ? '' : 'es'}`, 'success');
      trackNotification('Security Auto-Harden', result.actions.join(' · '));
    } else {
      showToast('All auto-fixable security controls are already hardened', 'info');
    }
    loadSettingsUI();
    await refreshSecurityDashboard();
  } catch (err) {
    showToast('Auto-harden error: ' + err.message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Auto-Harden Node'; }
  }
}

function renderSecurityAdvisor(advisor) {
  if (!advisor) return;
  setText('sec-advisor-score', advisor.score);
  setText('sec-advisor-grade', `Grade ${advisor.grade}`);
  const ring = document.getElementById('sec-advisor-ring');
  if (ring) {
    ring.className = 'advisor-score-ring ' + (advisor.score >= 88 ? 'score-good' : advisor.score >= 70 ? 'score-warn' : 'score-bad');
  }
  const sub = document.getElementById('sec-advisor-summary');
  if (sub) {
    const passing = (advisor.checks || []).filter(c => c.status === 'pass').length;
    const total = (advisor.checks || []).length;
    sub.textContent = `${passing}/${total} security controls passing` + (advisor.fixableCount > 0 ? ` · ${advisor.fixableCount} auto-fixable` : ' · Hardened posture');
  }
  const list = document.getElementById('sec-advisor-checks');
  if (list && Array.isArray(advisor.checks)) {
    list.innerHTML = advisor.checks.map(c => {
      const pillCls = c.status === 'pass' ? 'pill-pass' : c.status === 'warn' ? 'pill-warn' : 'pill-fail';
      const pillLabel = c.status === 'pass' ? 'PASS' : c.status === 'warn' ? 'WARN' : 'FAIL';
      return `<div class="advisor-check-row">
        <span class="advisor-pill ${pillCls}">${pillLabel}</span>
        <div class="advisor-check-main">
          <div class="advisor-check-title">${escHtml(c.title)}</div>
          <div class="advisor-check-detail">${escHtml(c.detail)}</div>
        </div>
      </div>`;
    }).join('');
  }
}

async function refreshModerationPanel(prefetchedState) {
  try {
    const s = prefetchedState || await ipcRenderer.invoke('moderation:state');
    if (!s) return;
    setText('mod-node-fp', s.fingerprint || '—');
    const summary = document.getElementById('mod-summary');
    if (summary) {
      summary.textContent = `Banned peers: ${s.bannedPeers.length} · Blocked content: ${s.blockedContent.length} · Flagged nodes: ${s.blockedNodes.length} · Open reports: ${s.reports.length} · Trusted moderators: ${s.moderators.length}`;
    }

    const listEl = document.getElementById('mod-active-rules');
    if (!listEl) return;
    const rows = [];
    for (const p of (s.bannedPeers || [])) {
      rows.push(`<div class="mod-rule-item">
        <span class="advisor-pill pill-fail">PEER BAN</span>
        <span class="mod-rule-target">${escHtml(p.target)}</span>
        <span class="mod-rule-reason">${escHtml(p.reason || '')}</span>
        <button class="btn-ghost-sm" data-mod-unban="${escHtml(p.target)}">Unban</button>
      </div>`);
    }
    for (const c of (s.blockedContent || [])) {
      rows.push(`<div class="mod-rule-item">
        <span class="advisor-pill pill-warn">CONTENT BLOCK</span>
        <span class="mod-rule-target">${escHtml(c.target)}</span>
        <span class="mod-rule-reason">${escHtml(c.reason || '')}</span>
        <button class="btn-ghost-sm" data-mod-unblock="${escHtml(c.target)}">Unblock</button>
      </div>`);
    }
    for (const n of (s.blockedNodes || [])) {
      rows.push(`<div class="mod-rule-item">
        <span class="advisor-pill pill-warn">NODE FLAG</span>
        <span class="mod-rule-target">${escHtml(n.target)}</span>
        <span class="mod-rule-reason">${escHtml(n.reason || '')}</span>
        <button class="btn-ghost-sm" data-mod-unflag="${escHtml(n.target)}">Unflag</button>
      </div>`);
    }
    for (const r of (s.reports || [])) {
      rows.push(`<div class="mod-rule-item">
        <span class="advisor-pill pill-warn">P2P REPORT</span>
        <span class="mod-rule-target">${escHtml(r.targetType || 'item')}: ${escHtml(r.target)}</span>
        <span class="mod-rule-reason">${escHtml(r.reason || '')}</span>
        <button class="btn-ghost-sm" data-mod-dismiss="${escHtml(r.id)}">Dismiss</button>
      </div>`);
    }
    listEl.innerHTML = rows.length
      ? rows.join('')
      : '<p class="muted-placeholder">No active peer bans, content blocks, or flagged nodes.</p>';

    listEl.querySelectorAll('[data-mod-unban]').forEach(btn => {
      btn.onclick = async () => {
        await ipcRenderer.invoke('moderation:unbanPeer', btn.getAttribute('data-mod-unban'), 'Unbanned in GUI');
        showToast('Peer unbanned', 'info');
        refreshModerationPanel();
      };
    });
    listEl.querySelectorAll('[data-mod-unblock]').forEach(btn => {
      btn.onclick = async () => {
        await ipcRenderer.invoke('moderation:unblockContent', btn.getAttribute('data-mod-unblock'), 'Unblocked in GUI');
        showToast('Content unblocked', 'info');
        refreshModerationPanel();
      };
    });
    listEl.querySelectorAll('[data-mod-unflag]').forEach(btn => {
      btn.onclick = async () => {
        await ipcRenderer.invoke('moderation:unflagNode', btn.getAttribute('data-mod-unflag'), 'Unflagged in GUI');
        showToast('Node unflagged', 'info');
        refreshModerationPanel();
      };
    });
    listEl.querySelectorAll('[data-mod-dismiss]').forEach(btn => {
      btn.onclick = async () => {
        await ipcRenderer.invoke('moderation:dismissReport', btn.getAttribute('data-mod-dismiss'));
        showToast('Report dismissed', 'info');
        refreshModerationPanel();
      };
    });
  } catch (err) {
    console.log('Moderation panel error:', err);
  }
}

async function refreshSecurityDashboard() {
  try {
    const data = await fetchSecurityData();

    const badge = document.getElementById('security-pkg-status');
    if (badge) {
      const chainText = data.chainValid ? ' · SHA-256 Chain Verified' : '';
      badge.textContent = data.package
        ? `@dblockbuster/security Active (${(data.modules || []).length} modules${chainText})`
        : 'Built-in Crypto Fallback Active';
      badge.className = 'security-badge ' + (data.package ? 'security-badge-active' : 'security-badge-inactive');
    }

    const refreshTime = document.getElementById('security-last-refresh');
    if (refreshTime) refreshTime.textContent = 'Updated ' + new Date().toLocaleTimeString();

    setText('sec-total-events', data.totalEntries || 0);
    setText('sec-violations', data.violations || 0);
    setText('sec-streams', (data.categoryCounts && data.categoryCounts.stream) || 0);
    setText('sec-connections', (data.categoryCounts && data.categoryCounts.connection) || 0);

    renderSecurityAdvisor(data.advisor);
    renderBarChart('sec-category-bars', data.categoryCounts);
    renderBarChart('sec-action-bars', data.actionCounts);
    renderEventTable(data.recentEvents || []);

    if (data.integrity) {
      setText('sec-integrity-status', data.integrity.enabled ? 'Active' : 'Standby');
      setText('sec-integrity-scanned', data.integrity.scanned || 0);
      setText('sec-integrity-removed', data.integrity.removed || 0);
      setText('sec-integrity-last', data.integrity.lastRun ? new Date(data.integrity.lastRun).toLocaleTimeString() : 'Ready');
    }

    if (data.auth) {
      const authData = data.auth;
      setText('sec-auth-fingerprint', authData.fingerprint || '-');
      setText('sec-auth-peers-count', (authData.authenticatedPeers || []).length);
      setText('sec-auth-success', (authData.stats || {}).handshakeSuccess || 0);
      setText('sec-auth-failure', (authData.stats || {}).handshakeFailure || 0);
      const peerListEl = document.getElementById('sec-auth-peer-list');
      if (peerListEl && authData.authenticatedPeers && authData.authenticatedPeers.length > 0) {
        peerListEl.innerHTML = '<table class="security-table"><thead><tr><th>Peer ID</th><th>Fingerprint</th><th>Since</th></tr></thead><tbody>' +
          authData.authenticatedPeers.map(function (p) {
            return '<tr><td>' + escHtml(p.peerId || '-') + '</td><td class="mono-cell">' + escHtml(p.fingerprint || '-') + '</td><td>' + new Date(p.authenticatedAt).toLocaleTimeString() + '</td></tr>';
          }).join('') + '</tbody></table>';
      } else if (peerListEl) {
        peerListEl.innerHTML = '';
      }
    }

    await refreshModerationPanel(data.moderation);
  } catch (e) {
    const badge = document.getElementById('security-pkg-status');
    if (badge) {
      badge.textContent = 'Security Service Initializing...';
      badge.className = 'security-badge security-badge-inactive';
    }
  }
}

function setText(id, value) {
  const el = document.getElementById(id);
  if (el) el.textContent = value;
}

function renderBarChart(containerId, counts) {
  const container = document.getElementById(containerId);
  if (!container) return;
  const entries = Object.entries(counts || {}).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) {
    container.innerHTML = '<p class="muted-placeholder">No events recorded yet.</p>';
    return;
  }
  const max = entries[0][1] || 1;
  const colors = {
    stream: '#22d3ee',
    connection: '#34d399',
    security: '#f59e0b',
    integrity: '#38bdf8',
    system: '#94a3b8',
    start: '#22d3ee',
    complete: '#34d399',
    error: '#ef4444',
    open: '#34d399',
    close: '#64748b',
    oversized_message: '#f97316',
    violation: '#ef4444'
  };
  container.innerHTML = entries.map(([key, count]) => {
    const pct = Math.round((count / max) * 100);
    const color = colors[key] || '#f59e0b';
    return `<div class="quality-bar-item">
      <div class="quality-bar-label">${escHtml(key)}</div>
      <div class="quality-bar-track">
        <div class="quality-bar-fill" style="width:${pct}%;background:${color};"></div>
      </div>
      <div class="quality-bar-count">${count}</div>
    </div>`;
  }).join('');
}

function renderEventTable(events) {
  const tbody = document.getElementById('sec-event-body');
  if (!tbody) return;
  if (events.length === 0) {
    tbody.innerHTML = '<tr><td colspan="4" class="table-empty-cell">No security events logged yet</td></tr>';
    return;
  }
  tbody.innerHTML = events.map(e => {
    const time = e.timestamp ? new Date(e.timestamp).toLocaleTimeString() : '-';
    const catClass = e.category === 'security' ? 'cat-security' : e.category === 'stream' ? 'cat-stream' : e.category === 'connection' ? 'cat-connection' : '';
    const actClass = e.action === 'error' ? 'act-error' : (e.action === 'oversized_message' || e.action === 'violation') ? 'act-violation' : '';
    const detailsObj = e.details && typeof e.details === 'object' ? e.details : (e.detail ? { detail: e.detail } : null);
    const details = detailsObj ? Object.entries(detailsObj).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ') : '';
    return `<tr>
      <td>${time}</td>
      <td class="${catClass}">${escHtml(e.category || '-')}</td>
      <td class="${actClass}">${escHtml(e.action || '-')}</td>
      <td class="detail-cell" title="${escHtml(details)}">${escHtml(details || '-')}</td>
    </tr>`;
  }).join('');
}

function startSecurityAutoRefresh() {
  refreshSecurityDashboard();
  if (securityRefreshTimer) return;
  securityRefreshTimer = setInterval(refreshSecurityDashboard, 10000);
}

function stopSecurityAutoRefresh() {
  if (securityRefreshTimer) {
    clearInterval(securityRefreshTimer);
    securityRefreshTimer = null;
  }
}

// ============================================
// NETWORK OVERVIEW & ZERO-CONFIG EASY CONNECT
// ============================================
contextBridge.exposeInMainWorld('networkApi', {
  refresh: () => { refreshNetworkOverview(); refreshEasyConnect(); },
  diagnose: () => refreshEasyConnect(),
  toggleQuickTunnel: (action) => toggleQuickTunnel(action)
});

async function refreshEasyConnect() {
  const statusEl = document.getElementById('ec-plain-summary');
  if (statusEl) statusEl.textContent = 'Running zero-port-forwarding NAT & mesh diagnostics...';
  try {
    let diag;
    try {
      diag = await ipcRenderer.invoke('network:diagnose');
    } catch (_) {
      const base = await getApiBaseUrl();
      const res = await fetch(`${base}/api/v1/easy-connect`);
      diag = await res.json();
    }
    if (!diag) return;
    setText('ec-nat-tier', diag.natTier || 'Zero-Config Outbound Mesh');
    setText('ec-plain-summary', diag.plainSummary || '');
    setText('ec-public-ip', diag.publicIpDetected || 'Outbound-only (Hidden / Behind NAT)');

    const tr = diag.transports || {};
    setText('ec-stun-count', tr.publicStun ? `${tr.publicStun.servers} public STUN` : '10 public STUN');
    setText('ec-tracker-count', tr.webtorrentTrackers ? `${tr.webtorrentTrackers.connected} connected` : 'Standby');
    setText('ec-mqtt-count', tr.mqttWebSocketMesh ? `${tr.mqttWebSocketMesh.connected} broker(s)` : 'Standby');
    setText('ec-libp2p-state', tr.libp2pRelayDht && tr.libp2pRelayDht.active ? 'Active (Circuit Relay + DHT)' : 'Standby');
    const upnp = tr.autoPortMapping || {};
    setText('ec-portmap-state', upnp.protocol
      ? `${upnp.protocol} (${upnp.trulyPublic ? 'Public IP' : 'CGNAT detected'})`
      : (upnp.enabled ? 'Enabled (UPnP + NAT-PMP)' : 'Optional (Not required)'));

    const qt = tr.quickTunnel || {};
    const qtBtn = document.getElementById('ec-tunnel-btn');
    const qtUrl = document.getElementById('ec-tunnel-url');
    if (qtUrl) {
      qtUrl.textContent = qt.running && qt.url
        ? qt.url
        : qt.available
          ? 'Ready — host a public wss:// volunteer gateway behind NAT with zero port forwarding'
          : 'cloudflared not installed (optional — media sharing works without it via trackers, MQTT & libp2p)';
    }
    if (qtBtn) {
      qtBtn.style.display = qt.available ? '' : 'none';
      qtBtn.textContent = qt.running ? 'Stop Quick Tunnel' : 'Start Zero-Config Gateway Tunnel';
      qtBtn.setAttribute('data-running', qt.running ? '1' : '0');
    }
  } catch (err) {
    if (statusEl) statusEl.textContent = 'Outbound WebRTC, STUN, WebTorrent trackers, and MQTT mesh ready.';
  }
}

async function toggleQuickTunnel(explicitAction) {
  const qtBtn = document.getElementById('ec-tunnel-btn');
  const isRunning = qtBtn && qtBtn.getAttribute('data-running') === '1';
  const action = explicitAction || (isRunning ? 'stop' : 'start');
  if (qtBtn) {
    qtBtn.disabled = true;
    qtBtn.textContent = action === 'stop' ? 'Stopping...' : 'Starting Quick Tunnel...';
  }
  try {
    const res = await ipcRenderer.invoke('network:quickTunnel', action);
    if (res && res.ok) {
      showToast(action === 'stop' ? 'Stopped Quick Tunnel' : `Volunteer gateway live at ${res.url}`, 'success');
    } else if (res && res.error) {
      showToast(res.error, 'error');
    }
    await refreshEasyConnect();
    await refreshNetworkOverview();
  } catch (err) {
    showToast('Quick Tunnel failed: ' + err.message, 'error');
  } finally {
    if (qtBtn) qtBtn.disabled = false;
  }
}

async function refreshNetworkOverview() {
  try {
    let d;
    try {
      d = await ipcRenderer.invoke('network:overview');
    } catch (_) {
      const base = await getApiBaseUrl();
      const res = await fetch(`${base}/api/v1/network-overview`);
      d = await res.json();
    }

    setText('net-provider', d.provider || 'Provider');
    setText('net-uptime', formatUptime(d.uptime));
    setText('net-memory', d.memory + ' MB');
    setText('net-ice-mode', (d.iceMode || 'auto').toUpperCase());

    const apiEl = document.getElementById('net-api');
    if (apiEl) {
      const disc = d.discovery;
      const meshActive = d.p2pRunning || (disc && (disc.trackers > 0 || disc.mqttBrokers > 0));
      apiEl.textContent = meshActive
        ? `Decentralized Mesh (${disc ? `${disc.trackers} trackers · ${disc.mqttBrokers || 0} MQTT` : 'Active'})`
        : (d.apiConnected ? 'Optional Gateway' : 'Standby');
      apiEl.className = 'health-indicator ' + (meshActive ? 'health-good' : 'health-unknown');
    }

    const roles = d.roles || {};
    setRoleStatus('provider', roles.provider);
    setRoleStatus('stun', roles.stun);
    setRoleStatus('turn', roles.turn);
    setRoleStatus('signaling', roles.signaling);
    setRoleStatus('tracker', roles.tracker);
    setRoleStatus('libp2p-relay', roles.libp2p_relay);
    setRoleStatus('mqtt-broker', roles.mqtt_broker);

    setText('net-peers', d.connections ? d.connections.totalPeers : 0);
    setText('net-content', d.contentCount || 0);
    setText('net-streams', d.activeStreams || 0);
    setText('net-p2p-mode', d.p2pRunning ? 'ONLINE' : 'STANDBY');

    const p2pEl = document.getElementById('net-p2p-mode');
    if (p2pEl) p2pEl.style.color = d.p2pRunning ? 'var(--accent-ok)' : 'var(--text-muted)';

    const nodesTbody = document.getElementById('net-known-nodes-body');
    if (nodesTbody) {
      const nodes = Array.isArray(d.knownNodes) ? d.knownNodes : [];
      if (nodes.length === 0) {
        nodesTbody.innerHTML = '<tr><td colspan="3" class="table-empty-cell">Pre-bundled public STUN, WebTorrent trackers &amp; MQTT brokers active. Discovered volunteer nodes appear here automatically.</td></tr>';
      } else {
        nodesTbody.innerHTML = nodes.slice(0, 30).map(n => `<tr>
          <td><span class="cat-stream">${escHtml((n.kind || 'node').toUpperCase())}</span></td>
          <td class="mono-cell">${escHtml(n.url || '-')}</td>
          <td>${n.lastSeen ? new Date(n.lastSeen).toLocaleTimeString() : 'Verified'}</td>
        </tr>`).join('');
      }
    }

    const modeBars = document.getElementById('net-mode-bars');
    if (modeBars && d.connections && d.connections.byMode) {
      const modes = d.connections.byMode;
      const entries = Object.entries(modes).filter(([, v]) => v > 0);
      if (entries.length === 0) {
        modeBars.innerHTML = '<p class="muted-placeholder">No active viewer streams right now.</p>';
      } else {
        const max = Math.max(...entries.map(([, v]) => v)) || 1;
        const colors = { p2p: '#34d399', stun: '#22d3ee', turn: '#f59e0b' };
        modeBars.innerHTML = entries.map(([key, count]) => {
          const pct = Math.round((count / max) * 100);
          return `<div class="quality-bar-item">
            <div class="quality-bar-label">${escHtml(key.toUpperCase())}</div>
            <div class="quality-bar-track"><div class="quality-bar-fill" style="width:${pct}%;background:${colors[key] || '#f59e0b'};"></div></div>
            <div class="quality-bar-count">${count}</div>
          </div>`;
        }).join('');
      }
    }
  } catch (e) {
    console.log('Network overview error:', e);
  }
}

function setRoleStatus(role, active) {
  const icon = document.getElementById(`role-${role}-icon`);
  const status = document.getElementById(`role-${role}-status`);
  if (icon) icon.className = 'net-role-icon ' + (active ? 'active' : 'inactive');
  if (status) {
    status.textContent = active ? 'Running' : 'Off';
    status.className = 'health-indicator ' + (active ? 'health-good' : 'health-unknown');
  }
}

function formatUptime(seconds) {
  if (!seconds) return '-';
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  if (h > 0) return `${h}h ${m}m ${s}s`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

// ============================================
// CONTENT MANAGEMENT API
// ============================================
let contentMgmtData = [];

contextBridge.exposeInMainWorld('contentMgmtApi', {
  refresh: () => refreshContentMgmt(),
  filter: (q) => filterContentTable(q),
});

async function refreshContentMgmt() {
  try {
    const base = await getApiBaseUrl();
    const res = await fetch(`${base}/api/v1/content-details`);
    const d = await res.json();
    contentMgmtData = d.content || [];

    const movies = contentMgmtData.filter(c => c.type === 'movie');
    const tv = contentMgmtData.filter(c => c.type === 'tv');
    const totalSize = contentMgmtData.reduce((s, c) => s + (c.size || 0), 0);

    setText('cm-total', contentMgmtData.length);
    setText('cm-movies', movies.length);
    setText('cm-tv', tv.length);
    setText('cm-size', formatBytes(totalSize));

    renderContentTable(contentMgmtData);
  } catch (e) {
    console.log('Content management error:', e);
  }
}

function filterContentTable(query) {
  const q = (query || '').toLowerCase();
  if (!q) return renderContentTable(contentMgmtData);
  const filtered = contentMgmtData.filter(c =>
    (c.name || '').toLowerCase().includes(q) || String(c.tmdbId).includes(q)
  );
  renderContentTable(filtered);
}

function renderContentTable(items) {
  const tbody = document.getElementById('cm-tbody');
  if (!tbody) return;
  if (items.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="table-empty-cell">No shared media files registered yet</td></tr>';
    return;
  }
  tbody.innerHTML = items.map(c => {
    const typeLabel = c.type === 'tv' ? `TV S${c.season}E${c.episode}` : 'Movie';
    const statusClass = c.exists ? 'health-good' : 'health-bad';
    const statusText = c.exists ? 'Ready' : 'Missing';
    return `<tr>
      <td><span class="${c.type === 'movie' ? 'cat-stream' : 'cat-connection'}">${typeLabel}</span></td>
      <td>${escHtml(c.name || 'Unknown')}</td>
      <td class="mono-cell">${c.tmdbId}</td>
      <td>${escHtml(c.quality || '-')}</td>
      <td>${formatBytes(c.size)}</td>
      <td><span class="health-indicator ${statusClass}">${statusText}</span></td>
    </tr>`;
  }).join('');
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return (bytes / Math.pow(1024, i)).toFixed(i > 0 ? 1 : 0) + ' ' + units[i];
}

function escHtml(str) {
  return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ============================================
// CONNECTION LOG API
// ============================================
let connLogData = [];

contextBridge.exposeInMainWorld('connLogApi', {
  refresh: () => refreshConnLog(),
  filter: (type) => filterConnLog(type),
});

async function refreshConnLog() {
  try {
    const base = await getApiBaseUrl();
    const res = await fetch(`${base}/api/v1/connection-log?limit=100`);
    const d = await res.json();
    connLogData = d.entries || [];

    setText('cl-total', d.total || 0);
    setText('cl-webrtc', connLogData.filter(e => e.type === 'webrtc').length);
    setText('cl-ws', connLogData.filter(e => e.type === 'websocket').length);
    setText('cl-streams', connLogData.filter(e => e.type === 'stream').length);

    const filterVal = document.getElementById('cl-filter');
    renderConnLogTable(filterVal ? filterVal.value : 'all');
  } catch (e) {
    console.log('Connection log error:', e);
  }
}

function filterConnLog(type) {
  renderConnLogTable(type);
}

function renderConnLogTable(type) {
  const tbody = document.getElementById('cl-tbody');
  if (!tbody) return;
  const items = type === 'all' ? connLogData : connLogData.filter(e => e.type === type);
  if (items.length === 0) {
    tbody.innerHTML = '<tr><td colspan="6" class="table-empty-cell">No peer connections logged yet</td></tr>';
    return;
  }
  const typeColors = { webrtc: 'cat-connection', websocket: 'cat-stream', stream: 'cat-security' };
  tbody.innerHTML = items.map(e => {
    const time = e.timestamp ? new Date(e.timestamp).toLocaleTimeString() : '-';
    const bytes = e.bytes ? formatBytes(e.bytes) : '-';
    return `<tr>
      <td>${time}</td>
      <td><span class="${typeColors[e.type] || ''}">${escHtml(e.type || '-')}</span></td>
      <td>${escHtml(e.action || '-')}</td>
      <td class="mono-cell">${escHtml(e.peer || '-')}</td>
      <td class="detail-cell" title="${escHtml(e.detail || '')}">${escHtml(e.detail || '-')}</td>
      <td>${bytes}</td>
    </tr>`;
  }).join('');
}

// ============================================
// UPDATER API
// ============================================
contextBridge.exposeInMainWorld('updaterApi', {
  refresh: () => refreshUpdater(),
  checkNow: () => checkForUpdates(),
});

async function refreshUpdater() {
  try {
    const base = await getApiBaseUrl();
    const res = await fetch(`${base}/api/v1/updates`);
    const d = await res.json();
    setText('upd-current', d.currentVersion || '-');
    setText('upd-latest', d.latestVersion || 'Not checked');
    const badge = document.getElementById('upd-badge');
    if (badge) {
      badge.textContent = d.updateAvailable ? 'Update Available' : 'Up to date';
      badge.className = d.updateAvailable ? 'stat-value cat-violation' : 'stat-value cat-system';
    }
    setText('upd-checking', d.checking ? 'Active' : 'Standby');
  } catch (e) {
    console.log('Updater refresh error:', e);
  }
}

async function checkForUpdates() {
  const btn = document.getElementById('upd-check-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Checking...'; }
  try {
    const base = await getApiBaseUrl();
    await fetch(`${base}/api/v1/updates/check`, { method: 'POST' });
    await refreshUpdater();
    showToast('Checked GitHub releases for updates', 'info');
  } catch (e) {
    showToast('Update check could not reach release feed', 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Check Now'; }
  }
}

// ============================================
// SETTINGS INFO API
// ============================================
contextBridge.exposeInMainWorld('settingsInfoApi', {
  refresh: () => refreshSettingsInfo(),
});

async function refreshSettingsInfo() {
  try {
    const base = await getApiBaseUrl();
    const res = await fetch(`${base}/api/v1/settings`);
    const d = await res.json();
    const roles = d.nodeRoles || {};
    const rolesList = document.getElementById('si-roles');
    if (rolesList) {
      const entries = Object.entries(roles);
      if (entries.length === 0) {
        rolesList.innerHTML = '<span class="muted-placeholder">Default</span>';
      } else {
        rolesList.innerHTML = entries.map(([name, cfg]) => {
          const on = typeof cfg === 'object' ? !!cfg.enabled : !!cfg;
          return `<span class="role-chip ${on ? 'is-on' : ''}">${escHtml(name)}</span>`;
        }).join(' ');
      }
    }
    setText('si-bandwidth', d.bandwidthLimit ? formatBytes(d.bandwidthLimit) + '/s' : 'Guarded');
    setText('si-port', cachedApiPort || d.httpPort);
    setText('si-ice', (d.iceMode || 'auto').toUpperCase());
    setText('si-scan-interval', Math.round((d.scanInterval || 1800000) / 60000) + ' min');
    setText('si-update-interval', Math.round((d.updateCheckInterval || 3600000) / 60000) + ' min');
  } catch (e) {
    console.log('Settings info error:', e);
  }
}

// ============================================
// STATISTICS & FILE INTEGRITY API
// ============================================
contextBridge.exposeInMainWorld('statsApi', {
  loadStats: () => loadDatabaseStats(),
  runIntegrityCheck: () => runIntegrityCheck(),
  exportDatabase: () => exportDatabase(),
  importDatabase: () => importDatabase(),
});

function loadDatabaseStats() {
  try {
    const dbr = getDBr();
    const movieCount = dbr.prepare('SELECT COUNT(DISTINCT Id) as count FROM Movies').get();
    const tvCount = dbr.prepare('SELECT COUNT(DISTINCT Id) as count FROM TVShows').get();
    const totalMovieFiles = dbr.prepare('SELECT COUNT(*) as count FROM Movies').get();
    const totalTvFiles = dbr.prepare('SELECT COUNT(*) as count FROM TVShows').get();
    const uniqueContent = dbr.prepare('SELECT COUNT(*) as count FROM Providable').get();

    setText('stat-total-movies', movieCount.count);
    setText('stat-total-tv', tvCount.count);
    setText('stat-total-files', totalMovieFiles.count + totalTvFiles.count);
    setText('stat-unique-content', uniqueContent.count);
    setText('overview-library-count', uniqueContent.count);

    const qualityCounts = dbr.prepare(
      'SELECT Quality, COUNT(*) as count FROM Providable GROUP BY Quality'
    ).all();

    const qualityContainer = document.getElementById('quality-distribution');
    if (qualityContainer) {
      if (qualityCounts.length === 0) {
        qualityContainer.innerHTML = '<p class="muted-placeholder">Add movies or TV episodes to see quality distribution.</p>';
      } else {
        const total = qualityCounts.reduce((s, q) => s + q.count, 0) || 1;
        qualityContainer.innerHTML = qualityCounts.map(q => {
          const pct = Math.round((q.count / total) * 100);
          const cls = q.Quality === 'CAM' ? 'cam' : q.Quality === 'SD' ? 'sd' : 'hd';
          return `<div class="quality-bar-item">
            <div class="quality-bar-label">${escHtml(q.Quality)}</div>
            <div class="quality-bar-track">
              <div class="quality-bar-fill ${cls}" style="width:${pct}%"></div>
            </div>
            <div class="quality-bar-count">${q.count} (${pct}%)</div>
          </div>`;
        }).join('');
      }
    }
  } catch (e) {
    console.log('Error loading stats:', e);
  }
}

async function runIntegrityCheck() {
  const resultsDiv = document.getElementById('integrity-results');
  const summaryDiv = document.getElementById('integrity-summary');
  const listEl = document.getElementById('integrity-list');
  if (!resultsDiv || !summaryDiv || !listEl) return;

  try {
    summaryDiv.className = 'integrity-summary';
    summaryDiv.textContent = 'Scanning media headers and verifying file paths...';
    resultsDiv.style.display = '';

    let data;
    try {
      data = await ipcRenderer.invoke('integrity:scan');
    } catch (_) {
      const base = await getApiBaseUrl();
      const res = await fetch(`${base}/api/v1/file-integrity/scan`, { method: 'POST' });
      data = await res.json();
    }

    if (data.removed === 0) {
      summaryDiv.className = 'integrity-summary all-good';
      summaryDiv.textContent = `All ${data.scanned} media files verified intact. Zero malformed containers found.`;
      listEl.innerHTML = '';
      showToast(`Verified ${data.scanned} file(s) — all healthy`, 'success');
    } else {
      summaryDiv.className = 'integrity-summary has-issues';
      summaryDiv.textContent = `${data.removed} malformed or missing file(s) cleaned up out of ${data.scanned} scanned.`;
      listEl.innerHTML = (data.errors || []).map(e => `<li class="missing">${escHtml(e)}</li>`).join('');
      showToast(`Cleaned up ${data.removed} malformed/missing file(s)`, 'info');
    }
    trackNotification('Integrity Scan', `${data.scanned} scanned, ${data.removed} malformed removed`);
  } catch (e) {
    summaryDiv.className = 'integrity-summary has-issues';
    summaryDiv.textContent = 'Integrity check failed: ' + e.message;
  }
}

function exportDatabase() {
  try {
    const sourcePath = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp', 'database.sqlite3');
    const exportPath = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp', 'database_backup_' + Date.now() + '.sqlite3');
    fs.copyFileSync(sourcePath, exportPath);
    setText('backup-status', 'Saved to ' + exportPath);
    trackNotification('Database Export', 'Backup saved to ' + exportPath);
    showToast('Database backup exported', 'success');
  } catch (e) {
    setText('backup-status', 'Export failed: ' + e.message);
    showToast('Export failed: ' + e.message, 'error');
  }
}

function importDatabase() {
  try {
    const backupDir = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp');
    const files = fs.readdirSync(backupDir).filter(f => f.startsWith('database_backup_') && f.endsWith('.sqlite3'));
    if (files.length === 0) {
      setText('backup-status', 'No backup files found in ' + backupDir);
      showToast('No backup files found', 'info');
      return;
    }
    files.sort().reverse();
    const latestBackup = path.join(backupDir, files[0]);
    const targetPath = path.join(backupDir, 'database.sqlite3');
    fs.copyFileSync(latestBackup, targetPath);
    setText('backup-status', 'Restored ' + files[0] + ' (restart app to reload)');
    trackNotification('Database Import', 'Restored from ' + files[0]);
    showToast('Restored latest backup: ' + files[0], 'success');
  } catch (e) {
    setText('backup-status', 'Import failed: ' + e.message);
    showToast('Import failed: ' + e.message, 'error');
  }
}

// ============================================
// SETTINGS & SERVICES CONTROL
// ============================================
contextBridge.exposeInMainWorld('settingsApi', {
  saveSettings: () => saveSettings(),
  resetSettings: () => resetSettings(),
  loadSettings: () => loadSettingsUI(),
  checkHealth: () => checkConnectionHealth(),
  setTheme: (theme) => applyTheme(theme),
});

const lines = text => String(text || '').split(/[\s,]+/).filter(Boolean);
const portValue = (id, fallback) => {
  const el = document.getElementById(id);
  const n = el ? parseInt(el.value, 10) : NaN;
  return n > 0 && n < 65536 ? n : fallback;
};

function loadNetworkSettings() {
  const roles = configJSON.node_roles || {};
  const network = configJSON.network || {};
  const advanced = configJSON.advanced || {};
  const field = id => document.getElementById(id);
  if (field('setting-notifications')) field('setting-notifications').checked = configJSON.notifications !== false;
  if (field('setting-public-discovery')) field('setting-public-discovery').checked = configJSON.public_discovery !== false;
  if (field('setting-libp2p')) field('setting-libp2p').checked = configJSON.libp2p !== false;
  if (field('setting-mqtt-discovery')) field('setting-mqtt-discovery').checked = configJSON.mqtt_discovery !== false;
  if (field('setting-port-mapping')) field('setting-port-mapping').checked = configJSON.auto_port_mapping === true;
  if (field('setting-gateway-url')) field('setting-gateway-url').value = (roles.signaling || {}).public_url || '';
  if (field('setting-media-autostart')) field('setting-media-autostart').checked = configJSON.media_autostart === true;
  if (field('setting-public-address')) field('setting-public-address').value = network.public_address || '';
  if (field('setting-seed-gateways')) field('setting-seed-gateways').value = (configJSON.signaling_gateways || []).join('\n');
  if (field('setting-stun-servers')) field('setting-stun-servers').value = (configJSON.stun_servers || []).join('\n');
  if (field('setting-turn-servers')) field('setting-turn-servers').value = (configJSON.turn_servers || []).map(t => [t.urls || t.url, t.username || '', t.credential || ''].filter(Boolean).join('|')).join('\n');
  if (field('setting-trackers')) field('setting-trackers').value = (configJSON.trackers || []).join('\n');
  if (field('setting-mqtt-brokers')) field('setting-mqtt-brokers').value = (configJSON.mqtt_brokers || []).join('\n');
  if (field('setting-signaling-port')) field('setting-signaling-port').value = (roles.signaling || {}).port || 8787;
  if (field('setting-stun-port')) field('setting-stun-port').value = (roles.stun || {}).port || 3478;
  if (field('setting-turn-port')) field('setting-turn-port').value = (roles.turn || {}).port || 3479;
  if (field('setting-tracker-port')) field('setting-tracker-port').value = (roles.tracker || {}).port || 8000;
  if (field('setting-tracker-url')) field('setting-tracker-url').value = (roles.tracker || {}).public_url || '';
  if (field('setting-libp2p-relay-port')) field('setting-libp2p-relay-port').value = (roles.libp2p_relay || {}).port || 9090;
  if (field('setting-libp2p-relay-reservations')) field('setting-libp2p-relay-reservations').value = (roles.libp2p_relay || {}).maxReservations || 15;
  if (field('setting-mqtt-broker-port')) field('setting-mqtt-broker-port').value = (roles.mqtt_broker || {}).port || 8083;
  if (field('setting-mqtt-broker-max-connections')) field('setting-mqtt-broker-max-connections').value = (roles.mqtt_broker || {}).maxConnections || 100;
  if (field('setting-turn-advertise')) field('setting-turn-advertise').checked = (roles.turn || {}).advertise !== false;
  if (field('setting-turn-limit')) field('setting-turn-limit').value = Math.round(((roles.turn || {}).max_bytes_per_second || 4194304) / 1048576);
  if (field('setting-port-forwarding-rule')) field('setting-port-forwarding-rule').value = advanced.port_forwarding_rule || '';
  if (field('setting-tunnel-command')) field('setting-tunnel-command').value = advanced.tunnel_command || '';
  if (field('setting-relay-mode')) field('setting-relay-mode').value = configJSON.relay_mode || 'auto';
}

function collectNetworkSettings(config) {
  const field = id => document.getElementById(id);
  const roles = (config.node_roles = config.node_roles || {});
  if (field('setting-notifications')) config.notifications = field('setting-notifications').checked;
  if (field('setting-public-discovery')) config.public_discovery = field('setting-public-discovery').checked;
  if (field('setting-libp2p')) config.libp2p = field('setting-libp2p').checked;
  if (field('setting-mqtt-discovery')) config.mqtt_discovery = field('setting-mqtt-discovery').checked;
  if (field('setting-port-mapping')) config.auto_port_mapping = field('setting-port-mapping').checked;
  if (field('setting-media-autostart')) config.media_autostart = field('setting-media-autostart').checked;
  if (field('setting-public-address')) {
    config.network = { ...(config.network || {}), public_address: field('setting-public-address').value.trim() };
  }
  if (field('setting-seed-gateways')) {
    config.signaling_gateways = lines(field('setting-seed-gateways').value).filter(u => /^wss?:\/\//.test(u));
  }
  // Custom ICE servers: advanced users may list their own STUN/TURN. Lines are
  // `stun:host:port` or `turn:host:port|username|credential`; unknown lines are
  // ignored so a stray comment cannot break ICE configuration.
  // SECURITY (CWE-20): allow-list URL schemes; reject unknown lines.
  if (field('setting-stun-servers')) {
    config.stun_servers = lines(field('setting-stun-servers').value)
      .filter(u => /^stuns?:/i.test(u))
      .map(u => u.trim());
  }
  if (field('setting-turn-servers')) {
    config.turn_servers = lines(field('setting-turn-servers').value).map(line => {
      const [url, username, credential] = line.split('|').map(v => String(v || '').trim());
      if (!/^turns?:/i.test(url)) return null;
      const entry = { urls: url };
      // SECURITY: credentials are user-supplied TURN auth; never invent or log
      // secrets. Only include username/credential when explicitly provided.
      if (username) entry.username = username;
      if (credential) entry.credential = credential;
      return entry;
    }).filter(Boolean);
  }
  // Advanced: custom trackers / MQTT brokers. Only ws/wss URLs accepted.
  if (field('setting-trackers')) {
    config.trackers = lines(field('setting-trackers').value).filter(u => /^wss?:\/\//.test(u));
  }
  if (field('setting-mqtt-brokers')) {
    config.mqtt_brokers = lines(field('setting-mqtt-brokers').value).filter(u => /^wss?:\/\//.test(u));
  }
  const gatewayUrl = field('setting-gateway-url') ? field('setting-gateway-url').value.trim() : '';
  roles.signaling = {
    ...(roles.signaling || {}),
    port: portValue('setting-signaling-port', 8787),
    public_url: /^wss?:\/\//.test(gatewayUrl) ? gatewayUrl : ''
  };
  roles.stun = { ...(roles.stun || {}), port: portValue('setting-stun-port', 3478) };
  roles.turn = {
    ...(roles.turn || {}),
    port: portValue('setting-turn-port', 3479),
    advertise: field('setting-turn-advertise') ? field('setting-turn-advertise').checked : true,
    max_bytes_per_second: Math.max(1, parseInt(field('setting-turn-limit') ? field('setting-turn-limit').value : '4', 10) || 4) * 1048576
  };
  roles.tracker = {
    ...(roles.tracker || {}),
    port: portValue('setting-tracker-port', 8000),
    // SECURITY: only ws/wss URLs accepted for public tracker advertisement.
    public_url: (() => {
      const v = field('setting-tracker-url') ? field('setting-tracker-url').value.trim() : '';
      return /^wss?:\/\//.test(v) ? v : '';
    })()
  };
  roles.libp2p_relay = {
    ...(roles.libp2p_relay || {}),
    port: portValue('setting-libp2p-relay-port', 9090),
    // SECURITY: bound reservations to limit resource usage (CWE-400).
    maxReservations: Math.max(1, Math.min(150, parseInt(field('setting-libp2p-relay-reservations') ? field('setting-libp2p-relay-reservations').value : '15', 10) || 15))
  };
  roles.mqtt_broker = {
    ...(roles.mqtt_broker || {}),
    port: portValue('setting-mqtt-broker-port', 8083),
    // SECURITY: bound broker connections to limit resource usage (CWE-400).
    maxConnections: Math.max(1, Math.min(1000, parseInt(field('setting-mqtt-broker-max-connections') ? field('setting-mqtt-broker-max-connections').value : '100', 10) || 100))
  };
  if (field('setting-relay-mode')) config.relay_mode = field('setting-relay-mode').value || 'auto';
  const advanced = {
    port_forwarding_rule: field('setting-port-forwarding-rule') ? field('setting-port-forwarding-rule').value.trim() : '',
    tunnel_command: field('setting-tunnel-command') ? field('setting-tunnel-command').value.trim() : ''
  };
  config.advanced = { ...(config.advanced || {}), ...Object.fromEntries(Object.entries(advanced).filter(([, v]) => v !== '')) };
}

function renderServices(status) {
  if (!status) return;
  for (const name of ['media', 'webrtc', 'signaling', 'stun', 'turn', 'tracker', 'libp2p_relay', 'mqtt_broker']) {
    const box = document.getElementById('service-' + name);
    if (box) box.checked = !!status[name];
  }

  // Update top-bar live status pill & primary share toggle
  const topBtn = document.getElementById('topbar-share-btn');
  if (topBtn) {
    topBtn.textContent = status.media ? 'Stop Sharing' : 'Start Sharing';
    topBtn.className = 'btn-share-toggle ' + (status.media ? 'is-running' : '');
    topBtn.setAttribute('data-running', status.media ? '1' : '0');
  }
  const topPill = document.getElementById('topbar-status-pill');
  if (topPill) {
    const disc = status.discovery;
    const meshParts = [];
    if (disc && disc.trackers > 0) meshParts.push(`${disc.trackers} Trackers`);
    if (disc && disc.mqttBrokers > 0) meshParts.push(`${disc.mqttBrokers} MQTT`);
    if (status.knownNodes > 0) meshParts.push(`${status.knownNodes} Nodes`);
    topPill.className = 'status-pill ' + (status.media ? 'is-online' : 'is-standby');
    topPill.textContent = status.media
      ? `Sharing Live${meshParts.length ? ' · ' + meshParts.join(' · ') : ' · Zero-Port Mesh'}`
      : 'Standby · Ready to Share';
  }

  const domainLoc = document.getElementById('domainLocation');
  if (domainLoc) {
    const disc = status.discovery;
    domainLoc.textContent = status.media
      ? `Decentralized Mesh Active — Findable with zero port forwarding (${disc ? `${disc.trackers} trackers, ${disc.mqttBrokers || 0} MQTT brokers` : 'starting discovery'})`
      : 'Node in standby — Click "Start Sharing" in the top bar to publish your library over WebRTC, trackers, MQTT & libp2p.';
  }

  const summary = document.getElementById('service-summary');
  if (summary) {
    const disc = status.discovery;
    const found = disc
      ? `Findable across ${disc.trackers} public tracker(s) and ${disc.mqttBrokers || 0} MQTT broker(s) — zero open router ports required. `
      : 'Not currently advertising on public discovery. ';
    summary.textContent = found + ((status.advertised && status.advertised.length)
      ? 'Volunteering ' + status.advertised.join(', ') + '.'
      : '');
  }
}

ipcRenderer.on('services:changed', (_event, status) => {
  Object.assign(configJSON, readConfig());
  renderServices(status);
});

contextBridge.exposeInMainWorld('servicesApi', {
  set: async (target, on) => {
    const next = await ipcRenderer.invoke('services:set', target, on);
    renderServices(next);
    showToast(`${target.toUpperCase()} ${on ? 'enabled' : 'stopped'}`, 'info');
    return next;
  },
  toggleMedia: async () => {
    const cur = await ipcRenderer.invoke('services:get');
    const nextState = !(cur && cur.media);
    const next = await ipcRenderer.invoke('services:set', 'media', nextState);
    renderServices(next);
    showToast(nextState ? 'Decentralized media sharing started' : 'Media sharing paused', nextState ? 'success' : 'info');
    return next;
  }
});

function loadSettingsUI() {
  Object.assign(configJSON, readConfig());
  loadNetworkSettings();
  ipcRenderer.invoke('services:get').then(renderServices).catch(() => {});
  const field = id => document.getElementById(id);
  if (field('setting-gateway')) field('setting-gateway').value = configJSON.websocket_gateway || '';
  if (field('setting-provider-name')) field('setting-provider-name').value = configJSON.providerUsername || '';
  if (field('setting-auto-connect')) field('setting-auto-connect').checked = configJSON.websocket || false;
  if (field('setting-max-files')) field('setting-max-files').value = configJSON.maximumAmountOfFilesAndFoldersToSearchThroughOnDragAndDrops || 20;
  if (field('setting-ice-mode')) field('setting-ice-mode').value = configJSON.ice_mode || 'auto';
  const bw = configJSON.bandwidth || {};
  const conn = configJSON.connections || {};
  if (field('setting-per-peer-limit')) field('setting-per-peer-limit').value = (bw.perPeerLimit || 0) / 1048576;
  if (field('setting-total-limit')) field('setting-total-limit').value = (bw.totalLimit || 0) / 1048576;
  if (field('setting-max-peers')) field('setting-max-peers').value = conn.maxPeers || 15;
  if (field('setting-queue-size')) field('setting-queue-size').value = conn.queueSize || 5;
  const rawSavedTheme = localStorage.getItem('db_theme') || 'dark';
  const savedTheme = rawSavedTheme === 'purple' ? 'midnight' : rawSavedTheme;
  if (field('setting-theme')) field('setting-theme').value = savedTheme;
  applyTheme(savedTheme);
}

function saveSettings() {
  try {
    Object.assign(configJSON, updateConfig(config => {
      config.websocket_gateway = document.getElementById('setting-gateway').value.trim();
      config.providerUsername = document.getElementById('setting-provider-name').value.trim() || 'Provider';
      config.websocket = document.getElementById('setting-auto-connect').checked;
      config.maximumAmountOfFilesAndFoldersToSearchThroughOnDragAndDrops = parseInt(document.getElementById('setting-max-files').value, 10) || 20;
      config.ice_mode = document.getElementById('setting-ice-mode').value;
      const perPeer = parseFloat(document.getElementById('setting-per-peer-limit').value) || 0;
      const total = parseFloat(document.getElementById('setting-total-limit').value) || 0;
      config.bandwidth = {
        perPeerLimit: Math.round(perPeer * 1048576),
        totalLimit: Math.round(total * 1048576)
      };
      config.connections = {
        maxPeers: parseInt(document.getElementById('setting-max-peers').value, 10) || 15,
        queueSize: parseInt(document.getElementById('setting-queue-size').value, 10) || 5
      };
      collectNetworkSettings(config);
    }));
    ipcRenderer.invoke('settings:apply');
    trackNotification('Settings Saved', 'Configuration updated and applied');
    showToast('Settings saved and applied', 'success');
  } catch (e) {
    console.log('Save settings error:', e);
    showToast('Failed to save settings: ' + e.message, 'error');
  }
}

function resetSettings() {
  const defaults = {
    debug: false,
    providerUsername: 'Provider',
    websocket: false,
    websocket_gateway: '',
    public_discovery: true,
    libp2p: true,
    mqtt_discovery: true,
    maximumAmountOfFilesAndFoldersToSearchThroughOnDragAndDrops: 20,
    relay_mode: 'auto',
    ice_mode: 'auto',
    offline_mode: false,
    api_base_url: '',
    api_enabled: false,
    stun_servers: [],
    turn_servers: [],
    signaling_gateways: [],
    trackers: [],
    mqtt_brokers: [],
    node_roles: { stun: { enabled: false, port: 3478 }, signaling: { enabled: false, port: 8787 }, turn: { enabled: false, port: 3479 }, tracker: { enabled: false, port: 8000 }, libp2p_relay: { enabled: false, port: 9090, maxReservations: 15 }, mqtt_broker: { enabled: false, port: 8083, maxConnections: 100 } }
  };
  Object.assign(configJSON, updateConfig(config => Object.assign(config, defaults)));
  ipcRenderer.invoke('settings:apply');
  loadSettingsUI();
  trackNotification('Settings Reset', 'All settings restored to defaults');
  showToast('Settings restored to decentralized defaults', 'info');
}

contextBridge.exposeInMainWorld('moderationApi', {
  getState: () => ipcRenderer.invoke('moderation:state'),
  banPeer: async (peerId, reason, ttlMs) => {
    const r = await ipcRenderer.invoke('moderation:banPeer', peerId, reason, ttlMs);
    showToast(`Banned peer ${peerId} (signed & gossiped)`, 'success');
    refreshModerationPanel();
    return r;
  },
  unbanPeer: (peerId, reason) => ipcRenderer.invoke('moderation:unbanPeer', peerId, reason),
  blockContent: async (contentKey, reason) => {
    const r = await ipcRenderer.invoke('moderation:blockContent', contentKey, reason);
    showToast(`Blocked content ${contentKey} (signed & gossiped)`, 'success');
    refreshModerationPanel();
    return r;
  },
  unblockContent: (contentKey, reason) => ipcRenderer.invoke('moderation:unblockContent', contentKey, reason),
  flagNode: async (url, reason) => {
    const r = await ipcRenderer.invoke('moderation:flagNode', url, reason);
    showToast(`Flagged node ${url}`, 'success');
    refreshModerationPanel();
    return r;
  },
  unflagNode: (url, reason) => ipcRenderer.invoke('moderation:unflagNode', url, reason),
  addModerator: (publicKey, meta) => ipcRenderer.invoke('moderation:addModerator', publicKey, meta),
  removeModerator: (fingerprint) => ipcRenderer.invoke('moderation:removeModerator', fingerprint),
  dismissReport: (reportId) => ipcRenderer.invoke('moderation:dismissReport', reportId),
  exportPolicy: () => ipcRenderer.invoke('moderation:export'),
  importPolicy: (policy, opts) => ipcRenderer.invoke('moderation:import', policy, opts)
});

function applyTheme(theme) {
  const normalized = theme === 'purple' ? 'midnight' : (theme || 'dark');
  document.body.className = document.body.className.replace(/theme-\w+/g, '').trim();
  if (normalized !== 'dark') {
    document.body.classList.add('theme-' + normalized);
  }
  localStorage.setItem('db_theme', normalized);
}

async function checkConnectionHealth() {
  const setHealth = (id, status, text) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = 'health-indicator health-' + status;
    el.textContent = text;
  };

  setHealth('health-gateway', 'checking', 'Checking...');
  setHealth('health-p2p', 'checking', 'Checking...');
  setHealth('health-tmdb', 'checking', 'Checking...');
  setHealth('health-db', 'checking', 'Checking...');

  try {
    getDBr().prepare('SELECT 1').get();
    setHealth('health-db', 'good', 'Healthy (SQLite)');
  } catch (_) {
    setHealth('health-db', 'bad', 'Error');
  }

  try {
    const svc = await ipcRenderer.invoke('services:get');
    setHealth('health-p2p', svc && svc.media ? 'good' : 'unknown', svc && svc.media ? 'Sharing Active' : 'Standby');
  } catch (_) {
    setHealth('health-p2p', 'unknown', 'Standby');
  }

  try {
    const response = await fetch('https://api.themoviedb.org/3/configuration', {
      method: 'GET',
      headers: {
        authorization: 'Bearer ' + configJSON.tmdbApiToken,
        'content-type': 'application/json'
      }
    });
    setHealth('health-tmdb', response.ok ? 'good' : 'bad', response.ok ? 'Connected' : 'Error ' + response.status);
  } catch (_) {
    setHealth('health-tmdb', 'bad', 'Offline');
  }

  const gw = (configJSON.websocket_gateway || '').trim();
  if (!gw) {
    setHealth('health-gateway', 'good', 'Pure Decentralized Mode');
  } else {
    try {
      const gwUrl = gw.replace('wss://', 'https://').replace('ws://', 'http://');
      await fetch(gwUrl, { method: 'GET', signal: AbortSignal.timeout(5000) });
      setHealth('health-gateway', 'good', 'Reachable');
    } catch (_) {
      setHealth('health-gateway', 'unknown', 'Unreachable (P2P active)');
    }
  }

  trackNotification('Health Check', 'System & mesh health verified');
  showToast('Health check complete', 'info');
}

window.addEventListener('DOMContentLoaded', () => {
  const seasonSelector = document.getElementById('seasonSelector');
  if (seasonSelector) {
    seasonSelector.addEventListener('change', () => {
      window.manageSeason = seasonSelector.value;
      populateManageEpisode(seasonSelector.value);
    });
  }

  const episodeSelector = document.getElementById('episodeSelector');
  if (episodeSelector) {
    episodeSelector.addEventListener('change', () => {
      window.manageEpisode = episodeSelector.value;
      refreshManageList();
    });
  }

  loadSettingsUI();
  loadDatabaseStats();
  renderNotificationHistory();
  refreshEasyConnect();

  document.querySelectorAll('input[name="mytabs"]').forEach(radio => {
    radio.addEventListener('change', () => {
      if (radio.id === 'tabsecurity') {
        startSecurityAutoRefresh();
      } else {
        stopSecurityAutoRefresh();
      }
      if (radio.id === 'tabnetwork') {
        refreshNetworkOverview();
        refreshEasyConnect();
      }
      if (radio.id === 'tabcontent') refreshContentMgmt();
      if (radio.id === 'tabconnlog') refreshConnLog();
      if (radio.id === 'tabstats') loadDatabaseStats();
      if (radio.id === 'tabsettings') {
        refreshSettingsInfo();
        refreshUpdater();
      }
    });
  });
});