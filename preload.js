const { contextBridge, ipcRenderer } = require('electron/renderer');
const { Notification } = require('electron');
const fs = require('node:fs');
const os = require('os');
const path = require('node:path');
const { DBr, DB, getDB, getDBr, updateMovieFileIndex, updateTVShowFileIndex } = require('./lib/db.js');
const { isElementEmpty, toggleVisibility, removePath, refreshManageList, guiDoubleCheck } = require('./lib/utils.js');
const { populateStatus } = require('./lib/status.js');
const { readConfig, updateConfig } = require('./lib/settings.js');
window.db = DB;
window.dbr = DBr;
window.getDbr = getDBr();
// Get the user's home directory
const homeDirectory = os.homedir();
// Define the destination directory for your files
const destinationDirectory = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp');
const destinationConfigPath = path.join(destinationDirectory, 'config.json');
// Read and parse the config.json file
const configContent = fs.readFileSync(destinationConfigPath, 'utf-8');
const configJSON = JSON.parse(configContent);
window.manageId;
window.manageType;
//console.log('Files and globalVariable set up successfully!');


//console.log('Testing our at db access!'); ///Success wahoo!
//Its a success

contextBridge.exposeInMainWorld('electronAPI', {
  onUpdateCounter: (callback) => ipcRenderer.on('update-counter', (_event, value) => callback(value)),
  counterValue: (value) => ipcRenderer.send('counter-value', value),
  ipc: ipcRenderer,
  config: configJSON,
  onAddFile: (value) => ipcRenderer.send('update:addFile', value),
  getProviderStats: () => ipcRenderer.invoke('get:providerStats'),
  updateProviderCount: (count) => ipcRenderer.send('update:providerCount', count),
  updateViewerCount: (count) => ipcRenderer.send('update:viewerCount', count)
});

contextBridge.exposeInMainWorld('api', {
  cardClicked: (id, type, obj) => manageCardClicked(id, type, obj),
  removePath: (value, t, id, index) => removePath(value, t, id, index),
  refresh_manage: () => populateManage(),
  refresh_status: () => populateStatus(),
  refresh_episode: (season) => populateManageEpisode(season),
  refresh_season: () => populateManageSeason(),
});


//Listeners can only be put in here!
ipcRenderer.on('asynchronous-reply', (_event, arg) => {
  console.log(arg) // prints "pong" in the DevTools console
})
ipcRenderer.send('asynchronous-message', 'ping');

ipcRenderer.on('response:addFile', (_event, arg) =>{
  if (arg.type === 'success'){

  }else if (arg.type === 'failed'){
    switch (arg.reason){
      case 'axios':
      
      break;
      case 'db':

      break;
    }
  }
  //console.log(arg);
})

window.onload = function(){
  const seasonSelector =  document.getElementById('seasonSelector');
  console.log("Did our seasonSelector Object even load in the dom,",seasonSelector);
  seasonSelector.onchange = function () {
    console.log('proper way to create listener with electron context bridge enabled!');
    window.manageSeason = seasonSelector.value;
    console.log("window manage season value is now: ",window.manageSeason);
    populateManageEpisode(seasonSelector.value);
  };

  const episodeSelector =  document.getElementById('episodeSelector');
  console.log("Did our episodeSelector Object even load in the dom,", episodeSelector);
  episodeSelector.onchange = function () {
    console.log('proper way to create listener with electron context bridge enabled!');
    window.manageEpisode = episodeSelector.value;
    console.log("window manage season value is now: ",window.manageEpisode);
    refreshManageList();
  };
}

//This will be our javascript handling for the manage tab! and responsible for our interactive interface!
function manageCardClicked(id, type, obj){
  window.manageId = id;
  window.manageType = type;
  const listElement = document.getElementById('manageList');
  const tvselector = document.getElementById('administrationContainerTV');
  document.getElementById('administrationContainer2').style.display = '';
  listElement.innerHTML = '';
  switch (type){
    case "movie":
      tvselector.style.display = 'none';//This will ensure the tv container is not visible! just incase they are coming from a tv object to a movie object it will handle properly dynamically!
      const movieresults = getDBr().prepare('SELECT * FROM "Movies" WHERE Id=?').all(id);
      console.log(movieresults);
      listElement.innerHTML = '';
      for (const obj of movieresults){
        const element = document.createElement("li");
        element.innerHTML = `FilePath:${obj.FilePath.toString().replace(/^"(.*)"$/, '$1')} FileIndex:${obj.FileIndex}`
        const button = document.createElement('button');
        button.innerHTML="Remove"
        button.onclick=function(){
          removePath(obj.FilePath, this, obj.Id, obj.FileIndex);
        };
        element.appendChild(button);
        listElement.append(element);
        console.log(obj);
      }
    break;
    case "tv":
      const loadSE = getDBr().prepare('SELECT * FROM "Providable" WHERE Id=?').all(id);
      if (loadSE.length){
      window.manageSeason = loadSE[0].Season;//Go by the first object we find they are providing by that Id and use its season and episode values!
      window.manageEpisode = loadSE[0].Episode;
      populateManageSeason();//Make these functions update season and episode drop down also add event listener to call this populateManageSeason from when the event listener is triggered in the window.onload of the season or episode changing!
      tvselector.style.display = '';//This will ensure the tv container is visible!
      const tvresults = getDBr().prepare('SELECT * FROM "TVShows" WHERE Id=? AND Season=? AND Episode=?').all(id,window.manageSeason,window.manageEpisode);
      console.log(tvresults);
      listElement.innerHTML = '';
      for (const obj of tvresults){
        const element = document.createElement("li");
        element.innerHTML = `FilePath:${obj.FilePath.toString().replace(/^"(.*)"$/, '$1')} FileIndex:${obj.FileIndex}`
        const button = document.createElement('button');
        button.innerHTML="Remove"
        button.onclick=function(){
          removePath(obj.FilePath, this, obj.Id, obj.FileIndex);
        };
        element.appendChild(button);
        listElement.append(element);
        console.log(obj);
      }
    }
    break;
  }
  guiDoubleCheck(true, obj);
}

function populateManage(){
  console.log('Repopulating the manage tab');
  document.getElementById("administrationList").innerHTML = '';
  const mainElement = document.getElementById("administrationList");
  const populateResults = getDBr().prepare('SELECT Id,Type,Name,Info,Date,BackgroundImageUrl,MAX(Season) AS Season,MAX(Episode) AS Episode,MAX(AmountOfFiles) AS AmountOfFiles FROM Providable GROUP BY Id, Type, Name, Info, Date, BackgroundImageUrl').all();
  console.log(populateResults);
  for (const obj of populateResults){
    const newelement = document.createElement("li");
    newelement.innerHTML = `<figure class="card__thumbnail"></figure> \
          <h3 class="card-title">${obj.Name}</h3> \
          <div class="card-content"> \
            <h3>Description</h3> \
            <p>${String(obj.Info).substring(0, 200)}</p> \
          </div> \
          <div class="card-link-wrapper"> \
            <p class="card-link">${obj.Date}</p> \
          </div>`
    newelement.setAttribute("style", `background:url('${obj.BackgroundImageUrl}'); background-repeat: no-repeat; background-size: cover; background-position: center;`);
    newelement.setAttribute("id", "manage-"+obj.Id);
    newelement.setAttribute("class", "card");
    newelement.onclick = function() {
      manageCardClicked(obj.Id, obj.Type, this);
    };
    mainElement.append(newelement);
    /*const element = document.createElement('div');
    element.className = "card";
    element.id = 'manage-'+obj.Id;
    const img = document.createElement('img');
    img.src = obj.BackgroundImageUrl;
    const footer = document.createElement('footer');
    footer.innerHTML = 'Click me to display File Paths for:'+obj.Name;
    element.innerHTML = `${obj.Type}`
    element.append(img);
    element.append(footer);
    element.onclick = function() {
      manageCardClicked(obj.Id, obj.Type, this);
    };
    //console.log('element onclick is:', element.onclick);
    mainElement.append(element);*/
  }
}

function populateManageSeason(){
  //This special sql command below thanks to chatgpt allows us to filter out duplicates and get only the needed seasons for this tv show!
  const result = getDBr().prepare('SELECT * FROM ( SELECT Id,Type,Name,Info,Date,BackgroundImageUrl,Season,Episode,AmountOfFiles,ROW_NUMBER() OVER (PARTITION BY Season ORDER BY Episode DESC) AS row_num FROM Providable WHERE Id=? ) AS ranked WHERE row_num=1').all(window.manageId);
  const seasonList = document.getElementById('seasonSelector');
  if (result.length){
    seasonList.innerHTML='';
    for (const obj of result){
      const element = document.createElement('option');
      element.value=obj.Season;
      element.innerText=obj.Season;
      seasonList.appendChild(element);
    }
    populateManageEpisodes(window.manageId,window.manageSeason);
  }
}

function populateManageEpisodes(id, season){  
  const result = getDBr().prepare('SELECT * FROM Providable WHERE Id=? AND Season=?').all(id, season);
  const episodeList = document.getElementById('episodeSelector');
  if (result.length){
    episodeList.innerHTML='';
    for (const obj of result){
      const element = document.createElement('option');
      element.value=obj.Episode;
      element.innerText=obj.Episode;
      episodeList.appendChild(element);
    }
  }
  refreshManageList();//Last but bot but or bot bot not least we will refresh the manageList() to ensure proper paths and such!
}

function populateManageEpisode(season){
  const result = getDBr().prepare('SELECT * FROM Providable WHERE Id=? AND Season=?').all(window.manageId, season);
  window.manageEpisode = result[0].Episode;
  const episodeList = document.getElementById('episodeSelector');
  if (result.length){
    episodeList.innerHTML='';
    for (const obj of result){
      const element = document.createElement('option');
      element.value=obj.Episode;
      element.innerText=obj.Episode;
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
    container.innerHTML = '<p style="color:#888;">No notifications yet.</p>';
    return;
  }
  container.innerHTML = notificationHistory.map(n => {
    const ago = getTimeAgo(new Date(n.time));
    return `<div class="notif-item">
      <div><span class="notif-title">${n.title}</span><br><span class="notif-body">${n.body}</span></div>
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
// SECURITY DASHBOARD API
// ============================================
let securityRefreshTimer = null;

contextBridge.exposeInMainWorld('securityApi', {
  refresh: () => refreshSecurityDashboard(),
  startAutoRefresh: () => startSecurityAutoRefresh(),
  stopAutoRefresh: () => stopSecurityAutoRefresh(),
});

async function refreshSecurityDashboard() {
  const port = configJSON.http_port || 2097;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/security`);
    const data = await res.json();

    const badge = document.getElementById('security-pkg-status');
    if (badge) {
      badge.textContent = data.package ? 'Security Package Active' : 'Security Package Not Loaded';
      badge.className = 'security-badge ' + (data.package ? 'security-badge-active' : 'security-badge-inactive');
    }

    const refreshTime = document.getElementById('security-last-refresh');
    if (refreshTime) refreshTime.textContent = 'Updated ' + new Date().toLocaleTimeString();

    setText('sec-total-events', data.totalEntries || 0);
    setText('sec-violations', data.violations || 0);
    setText('sec-streams', data.categoryCounts.stream || 0);
    setText('sec-connections', data.categoryCounts.connection || 0);

    renderBarChart('sec-category-bars', data.categoryCounts);
    renderBarChart('sec-action-bars', data.actionCounts);
    renderEventTable(data.recentEvents || []);

    try {
      const intRes = await fetch(`http://127.0.0.1:${port}/api/v1/file-integrity`);
      const intData = await intRes.json();
      setText('sec-integrity-status', intData.enabled ? 'Active' : 'Disabled');
      setText('sec-integrity-scanned', intData.scanned || 0);
      setText('sec-integrity-removed', intData.removed || 0);
      setText('sec-integrity-last', intData.lastRun ? new Date(intData.lastRun).toLocaleTimeString() : 'Never');
    } catch (_) {}

    try {
      const authRes = await fetch(`http://127.0.0.1:${port}/api/v1/auth/status`);
      const authData = await authRes.json();
      setText('sec-auth-fingerprint', authData.fingerprint || '-');
      setText('sec-auth-peers-count', (authData.authenticatedPeers || []).length);
      setText('sec-auth-success', (authData.stats || {}).handshakeSuccess || 0);
      setText('sec-auth-failure', (authData.stats || {}).handshakeFailure || 0);
      const peerListEl = document.getElementById('sec-auth-peer-list');
      if (peerListEl && authData.authenticatedPeers && authData.authenticatedPeers.length > 0) {
        peerListEl.innerHTML = '<table class="security-table"><thead><tr><th>Peer ID</th><th>Fingerprint</th><th>Since</th></tr></thead><tbody>' +
          authData.authenticatedPeers.map(function(p) {
            return '<tr><td>' + (p.peerId || '-') + '</td><td style="font-family:monospace;font-size:0.85em;">' + (p.fingerprint || '-') + '</td><td>' + new Date(p.authenticatedAt).toLocaleTimeString() + '</td></tr>';
          }).join('') + '</tbody></table>';
      } else if (peerListEl) {
        peerListEl.innerHTML = '';
      }
    } catch (_) {}
  } catch (e) {
    const badge = document.getElementById('security-pkg-status');
    if (badge) {
      badge.textContent = 'Server Unreachable';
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
    container.innerHTML = '<p style="color:#888;margin:0.5em 0;">No data yet</p>';
    return;
  }
  const max = entries[0][1] || 1;
  const colors = { stream: '#58a6ff', connection: '#3fb950', security: '#f85149', start: '#58a6ff', complete: '#3fb950', error: '#f85149', open: '#3fb950', close: '#888', oversized_message: '#f0883e', violation: '#f0883e' };
  container.innerHTML = entries.map(([key, count]) => {
    const pct = Math.round((count / max) * 100);
    const color = colors[key] || '#8128ee';
    return `<div class="quality-bar-item">
      <div class="quality-bar-label">${key}</div>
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
    tbody.innerHTML = '<tr><td colspan="4" style="color:#888;text-align:center;">No events yet</td></tr>';
    return;
  }
  tbody.innerHTML = events.map(e => {
    const time = e.timestamp ? new Date(e.timestamp).toLocaleTimeString() : '-';
    const catClass = e.category === 'security' ? 'cat-security' : e.category === 'stream' ? 'cat-stream' : e.category === 'connection' ? 'cat-connection' : '';
    const actClass = e.action === 'error' ? 'act-error' : e.action === 'oversized_message' || e.action === 'violation' ? 'act-violation' : '';
    const details = e.details ? Object.entries(e.details).map(([k, v]) => `${k}: ${v}`).join(', ') : '';
    return `<tr>
      <td>${time}</td>
      <td class="${catClass}">${e.category || '-'}</td>
      <td class="${actClass}">${e.action || '-'}</td>
      <td class="detail-cell" title="${details.replace(/"/g, '&quot;')}">${details || '-'}</td>
    </tr>`;
  }).join('');
}

function startSecurityAutoRefresh() {
  if (securityRefreshTimer) return;
  refreshSecurityDashboard();
  securityRefreshTimer = setInterval(refreshSecurityDashboard, 10000);
}

function stopSecurityAutoRefresh() {
  if (securityRefreshTimer) {
    clearInterval(securityRefreshTimer);
    securityRefreshTimer = null;
  }
}

// ============================================
// NETWORK OVERVIEW API
// ============================================
contextBridge.exposeInMainWorld('networkApi', {
  refresh: () => refreshNetworkOverview(),
});

async function refreshNetworkOverview() {
  const port = configJSON.http_port || 2097;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/network-overview`);
    const d = await res.json();

    setText('net-provider', d.provider || 'Unknown');
    setText('net-uptime', formatUptime(d.uptime));
    setText('net-memory', d.memory + ' MB');
    setText('net-ice-mode', (d.iceMode || 'auto').toUpperCase());

    const apiEl = document.getElementById('net-api');
    if (apiEl) {
      apiEl.textContent = d.apiConnected ? 'Yes' : 'No';
      apiEl.className = 'health-indicator ' + (d.apiConnected ? 'health-good' : 'health-bad');
    }

    const roles = d.roles || {};
    setRoleStatus('provider', roles.provider);
    setRoleStatus('stun', roles.stun);
    setRoleStatus('turn', roles.turn);
    setRoleStatus('signaling', roles.signaling);

    setText('net-peers', d.connections ? d.connections.totalPeers : 0);
    setText('net-content', d.contentCount || 0);
    setText('net-streams', d.activeStreams || 0);
    setText('net-p2p-mode', d.p2pRunning ? 'ON' : 'OFF');

    const p2pEl = document.getElementById('net-p2p-mode');
    if (p2pEl) p2pEl.style.color = d.p2pRunning ? '#3fb950' : '#f85149';

    const modeBars = document.getElementById('net-mode-bars');
    if (modeBars && d.connections && d.connections.byMode) {
      const modes = d.connections.byMode;
      const entries = Object.entries(modes).filter(([, v]) => v > 0);
      if (entries.length === 0) {
        modeBars.innerHTML = '<p style="color:#888;margin:0.5em 0;">No active connections</p>';
      } else {
        const max = Math.max(...entries.map(([, v]) => v)) || 1;
        const colors = { p2p: '#3fb950', stun: '#58a6ff', turn: '#f0883e' };
        modeBars.innerHTML = entries.map(([key, count]) => {
          const pct = Math.round((count / max) * 100);
          return `<div class="quality-bar-item">
            <div class="quality-bar-label">${key.toUpperCase()}</div>
            <div class="quality-bar-track"><div class="quality-bar-fill" style="width:${pct}%;background:${colors[key] || '#8128ee'};"></div></div>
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
  const port = configJSON.http_port || 2097;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/content-details`);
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
    tbody.innerHTML = '<tr><td colspan="6" style="color:#888;text-align:center;">No content found</td></tr>';
    return;
  }
  tbody.innerHTML = items.map(c => {
    const typeLabel = c.type === 'tv' ? `TV S${c.season}E${c.episode}` : 'Movie';
    const statusClass = c.exists ? 'health-good' : 'health-bad';
    const statusText = c.exists ? 'OK' : 'Missing';
    return `<tr>
      <td><span class="${c.type === 'movie' ? 'cat-stream' : 'cat-connection'}">${typeLabel}</span></td>
      <td>${escHtml(c.name || 'Unknown')}</td>
      <td>${c.tmdbId}</td>
      <td>${c.quality || '-'}</td>
      <td>${formatBytes(c.size)}</td>
      <td><span class="health-indicator ${statusClass}" style="font-size:0.8em;">${statusText}</span></td>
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
  const port = configJSON.http_port || 2097;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/connection-log?limit=100`);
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
    tbody.innerHTML = '<tr><td colspan="6" style="color:#888;text-align:center;">No connections logged</td></tr>';
    return;
  }
  const typeColors = { webrtc: 'cat-connection', websocket: 'cat-stream', stream: 'cat-security' };
  tbody.innerHTML = items.map(e => {
    const time = e.timestamp ? new Date(e.timestamp).toLocaleTimeString() : '-';
    const bytes = e.bytes ? formatBytes(e.bytes) : '-';
    return `<tr>
      <td>${time}</td>
      <td><span class="${typeColors[e.type] || ''}">${e.type || '-'}</span></td>
      <td>${e.action || '-'}</td>
      <td>${escHtml(e.peer || '-')}</td>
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
  const port = configJSON.http_port || 2097;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/updates`);
    const d = await res.json();
    setText('upd-current', d.currentVersion || '-');
    setText('upd-latest', d.latestVersion || 'Not checked');
    const badge = document.getElementById('upd-badge');
    if (badge) {
      badge.textContent = d.updateAvailable ? 'Update Available' : 'Up to date';
      badge.className = d.updateAvailable ? 'stat-value cat-violation' : 'stat-value cat-system';
    }
    setText('upd-checking', d.checking ? 'Active' : 'Stopped');
  } catch (e) {
    console.log('Updater refresh error:', e);
  }
}

async function checkForUpdates() {
  const port = configJSON.http_port || 2097;
  const btn = document.getElementById('upd-check-btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Checking...'; }
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/updates/check`, { method: 'POST' });
    const d = await res.json();
    await refreshUpdater();
  } catch (e) {
    console.log('Update check error:', e);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Check Now'; }
  }
}

// ============================================
// SETTINGS API
// ============================================
contextBridge.exposeInMainWorld('settingsInfoApi', {
  refresh: () => refreshSettingsInfo(),
});

async function refreshSettingsInfo() {
  const port = configJSON.http_port || 2097;
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/settings`);
    const d = await res.json();
    const roles = d.nodeRoles || {};
    const rolesList = document.getElementById('si-roles');
    if (rolesList) {
      const entries = Object.entries(roles);
      if (entries.length === 0) {
        rolesList.innerHTML = '<span style="color:#888;">No roles configured</span>';
      } else {
        rolesList.innerHTML = entries.map(([name, enabled]) =>
          `<span class="net-role-icon ${enabled ? 'active' : 'inactive'}" title="${name}">${name}</span>`
        ).join(' ');
      }
    }
    setText('si-bandwidth', d.bandwidthLimit ? formatBytes(d.bandwidthLimit) + '/s' : 'Unlimited');
    setText('si-port', d.httpPort);
    setText('si-ice', d.iceMode);
    setText('si-scan-interval', Math.round((d.scanInterval || 1800000) / 60000) + ' min');
    setText('si-update-interval', Math.round((d.updateCheckInterval || 3600000) / 60000) + ' min');
  } catch (e) {
    console.log('Settings info error:', e);
  }
}

// ============================================
// STATISTICS API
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

    document.getElementById('stat-total-movies').textContent = movieCount.count;
    document.getElementById('stat-total-tv').textContent = tvCount.count;
    document.getElementById('stat-total-files').textContent = totalMovieFiles.count + totalTvFiles.count;
    document.getElementById('stat-unique-content').textContent = uniqueContent.count;

    const qualityCounts = dbr.prepare(
      'SELECT Quality, COUNT(*) as count FROM Providable GROUP BY Quality'
    ).all();

    const qualityContainer = document.getElementById('quality-distribution');
    if (qualityContainer) {
      const total = qualityCounts.reduce((s, q) => s + q.count, 0) || 1;
      qualityContainer.innerHTML = qualityCounts.map(q => {
        const pct = Math.round((q.count / total) * 100);
        const cls = q.Quality === 'CAM' ? 'cam' : q.Quality === 'SD' ? 'sd' : 'hd';
        return `<div class="quality-bar-item">
          <div class="quality-bar-label">${q.Quality}</div>
          <div class="quality-bar-track">
            <div class="quality-bar-fill ${cls}" style="width:${pct}%"></div>
          </div>
          <div class="quality-bar-count">${q.count} (${pct}%)</div>
        </div>`;
      }).join('');
    }
  } catch (e) {
    console.log('Error loading stats:', e);
  }
}

async function runIntegrityCheck() {
  const port = configJSON.http_port || 2097;
  const resultsDiv = document.getElementById('integrity-results');
  const summaryDiv = document.getElementById('integrity-summary');
  const listEl = document.getElementById('integrity-list');

  try {
    summaryDiv.className = 'integrity-summary';
    summaryDiv.textContent = 'Scanning files for malformation...';
    resultsDiv.style.display = '';

    const res = await fetch(`http://127.0.0.1:${port}/api/v1/file-integrity/scan`, { method: 'POST' });
    const data = await res.json();

    if (data.removed === 0) {
      summaryDiv.className = 'integrity-summary all-good';
      summaryDiv.textContent = `All ${data.scanned} files verified. No malformed files found.`;
      listEl.innerHTML = '';
    } else {
      summaryDiv.className = 'integrity-summary has-issues';
      summaryDiv.textContent = `${data.removed} malformed file(s) removed out of ${data.scanned} scanned.`;
      listEl.innerHTML = (data.errors || []).map(e =>
        `<li class="missing">${e}</li>`
      ).join('');
    }

    trackNotification('Integrity Scan', `${data.scanned} scanned, ${data.removed} malformed removed`);
  } catch (e) {
    try {
      const dbr = getDBr();
      const movieFiles = dbr.prepare('SELECT Id, FilePath, Quality FROM Movies').all();
      const tvFiles = dbr.prepare('SELECT Id, FilePath, Season, Episode, Quality FROM TVShows').all();
      const allFiles = [...movieFiles.map(f => ({ ...f, type: 'movie' })), ...tvFiles.map(f => ({ ...f, type: 'tv' }))];
      let valid = 0, missing = 0;
      const results = [];
      for (const file of allFiles) {
        const filePath = file.FilePath.toString().replace(/^"(.*)"$/, '$1');
        if (fs.existsSync(filePath)) { valid++; } else {
          missing++;
          results.push({ path: filePath, type: file.type, id: file.Id, quality: file.Quality });
        }
      }
      resultsDiv.style.display = '';
      if (missing === 0) {
        summaryDiv.className = 'integrity-summary all-good';
        summaryDiv.textContent = `All ${valid} file paths verified successfully.`;
        listEl.innerHTML = '';
      } else {
        summaryDiv.className = 'integrity-summary has-issues';
        summaryDiv.textContent = `${missing} missing file(s) out of ${valid + missing} total.`;
        listEl.innerHTML = results.map(r =>
          `<li class="missing">[${r.type.toUpperCase()}] ID:${r.id} ${r.quality} - ${r.path}</li>`
        ).join('');
      }
      trackNotification('Integrity Check', `${valid} valid, ${missing} missing out of ${valid + missing} files`);
    } catch (err) {
      console.log('Integrity check error:', err);
    }
  }
}

function exportDatabase() {
  try {
    const sourcePath = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp', 'database.sqlite3');
    const exportPath = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp', 'database_backup_' + Date.now() + '.sqlite3');
    fs.copyFileSync(sourcePath, exportPath);
    const statusEl = document.getElementById('backup-status');
    if (statusEl) statusEl.textContent = 'Exported to: ' + exportPath;
    trackNotification('Database Export', 'Backup saved to ' + exportPath);
  } catch (e) {
    console.log('Export error:', e);
    const statusEl = document.getElementById('backup-status');
    if (statusEl) statusEl.textContent = 'Export failed: ' + e.message;
  }
}

function importDatabase() {
  try {
    const backupDir = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp');
    const files = fs.readdirSync(backupDir).filter(f => f.startsWith('database_backup_') && f.endsWith('.sqlite3'));
    if (files.length === 0) {
      const statusEl = document.getElementById('backup-status');
      if (statusEl) statusEl.textContent = 'No backup files found in ' + backupDir;
      return;
    }
    files.sort().reverse();
    const latestBackup = path.join(backupDir, files[0]);
    const targetPath = path.join(backupDir, 'database.sqlite3');
    fs.copyFileSync(latestBackup, targetPath);
    const statusEl = document.getElementById('backup-status');
    if (statusEl) statusEl.textContent = 'Imported from: ' + files[0] + ' (restart app to apply)';
    trackNotification('Database Import', 'Restored from ' + files[0]);
  } catch (e) {
    console.log('Import error:', e);
    const statusEl = document.getElementById('backup-status');
    if (statusEl) statusEl.textContent = 'Import failed: ' + e.message;
  }
}

// ============================================
// SETTINGS API
// ============================================
contextBridge.exposeInMainWorld('settingsApi', {
  saveSettings: () => saveSettings(),
  resetSettings: () => resetSettings(),
  loadSettings: () => loadSettingsUI(),
  checkHealth: () => checkConnectionHealth(),
  setTheme: (theme) => applyTheme(theme),
});

const lines = text => text.split(/[\s,]+/).filter(Boolean);
const portValue = (id, fallback) => {
  const n = parseInt(document.getElementById(id).value, 10);
  return n > 0 && n < 65536 ? n : fallback;
};

function loadNetworkSettings() {
  const roles = configJSON.node_roles || {};
  const network = configJSON.network || {};
  const field = id => document.getElementById(id);
  field('setting-notifications').checked = configJSON.notifications !== false;
  field('setting-public-discovery').checked = configJSON.public_discovery !== false;
  field('setting-port-mapping').checked = configJSON.auto_port_mapping === true;
  field('setting-gateway-url').value = (roles.signaling || {}).public_url || '';
  field('setting-media-autostart').checked = configJSON.media_autostart === true;
  field('setting-public-address').value = network.public_address || '';
  field('setting-seed-gateways').value = (configJSON.signaling_gateways || []).join('\n');
  field('setting-signaling-port').value = (roles.signaling || {}).port || 8787;
  field('setting-stun-port').value = (roles.stun || {}).port || 3478;
  field('setting-turn-port').value = (roles.turn || {}).port || 3479;
  field('setting-turn-advertise').checked = (roles.turn || {}).advertise !== false;
  field('setting-turn-limit').value = Math.round(((roles.turn || {}).max_bytes_per_second || 4194304) / 1048576);
}

function collectNetworkSettings(config) {
  const field = id => document.getElementById(id);
  const roles = (config.node_roles = config.node_roles || {});
  config.notifications = field('setting-notifications').checked;
  config.public_discovery = field('setting-public-discovery').checked;
  config.auto_port_mapping = field('setting-port-mapping').checked;
  config.media_autostart = field('setting-media-autostart').checked;
  config.network = { ...(config.network || {}), public_address: field('setting-public-address').value.trim() };
  config.signaling_gateways = lines(field('setting-seed-gateways').value).filter(u => /^wss?:\/\//.test(u));
  const gatewayUrl = field('setting-gateway-url').value.trim();
  roles.signaling = {
    ...(roles.signaling || {}),
    port: portValue('setting-signaling-port', 8787),
    public_url: /^wss?:\/\//.test(gatewayUrl) ? gatewayUrl : ''
  };
  roles.stun = { ...(roles.stun || {}), port: portValue('setting-stun-port', 3478) };
  roles.turn = {
    ...(roles.turn || {}),
    port: portValue('setting-turn-port', 3479),
    advertise: field('setting-turn-advertise').checked,
    max_bytes_per_second: Math.max(1, parseInt(field('setting-turn-limit').value, 10) || 4) * 1048576
  };
}

function renderServices(status) {
  for (const name of ['media', 'webrtc', 'signaling', 'stun', 'turn']) {
    const box = document.getElementById('service-' + name);
    if (box) box.checked = status[name];
  }
  const summary = document.getElementById('service-summary');
  if (summary) {
    const found = status.discovery
      ? 'Findable through ' + status.discovery.trackers + ' public tracker(s), no open ports needed. '
      : 'Not on the public network. ';
    summary.textContent = found + (status.advertised.length
      ? 'Also offering ' + status.advertised.join(', ') + ' (others can use these only if the ports are open).'
      : '');
  }
}

ipcRenderer.on('services:changed', (_event, status) => {
  Object.assign(configJSON, readConfig());
  renderServices(status);
});

contextBridge.exposeInMainWorld('servicesApi', {
  set: async (target, on) => renderServices(await ipcRenderer.invoke('services:set', target, on)),
});

function loadSettingsUI() {
  Object.assign(configJSON, readConfig());
  loadNetworkSettings();
  ipcRenderer.invoke('services:get').then(renderServices).catch(() => {});
  document.getElementById('setting-gateway').value = configJSON.websocket_gateway || '';
  document.getElementById('setting-provider-name').value = configJSON.providerUsername || '';
  document.getElementById('setting-auto-connect').checked = configJSON.websocket || false;
  document.getElementById('setting-max-files').value = configJSON.maximumAmountOfFilesAndFoldersToSearchThroughOnDragAndDrops || 20;
  document.getElementById('setting-ice-mode').value = configJSON.ice_mode || 'auto';
  var bw = configJSON.bandwidth || {};
  var conn = configJSON.connections || {};
  document.getElementById('setting-per-peer-limit').value = (bw.perPeerLimit || 0) / 1048576;
  document.getElementById('setting-total-limit').value = (bw.totalLimit || 0) / 1048576;
  document.getElementById('setting-max-peers').value = conn.maxPeers || 10;
  document.getElementById('setting-queue-size').value = conn.queueSize || 5;
  const savedTheme = localStorage.getItem('db_theme') || 'dark';
  document.getElementById('setting-theme').value = savedTheme;
  applyTheme(savedTheme);
}

function saveSettings() {
  try {
    Object.assign(configJSON, updateConfig(config => {
      config.websocket_gateway = document.getElementById('setting-gateway').value;
      config.providerUsername = document.getElementById('setting-provider-name').value;
      config.websocket = document.getElementById('setting-auto-connect').checked;
      config.maximumAmountOfFilesAndFoldersToSearchThroughOnDragAndDrops = parseInt(document.getElementById('setting-max-files').value) || 20;
      config.ice_mode = document.getElementById('setting-ice-mode').value;
      var perPeer = parseFloat(document.getElementById('setting-per-peer-limit').value) || 0;
      var total = parseFloat(document.getElementById('setting-total-limit').value) || 0;
      config.bandwidth = {
        perPeerLimit: Math.round(perPeer * 1048576),
        totalLimit: Math.round(total * 1048576)
      };
      config.connections = {
        maxPeers: parseInt(document.getElementById('setting-max-peers').value) || 10,
        queueSize: parseInt(document.getElementById('setting-queue-size').value) || 5
      };
      collectNetworkSettings(config);
    }));
    ipcRenderer.invoke('settings:apply');

    trackNotification('Settings Saved', 'Configuration updated successfully');
    alert('Settings saved and applied.');
  } catch (e) {
    console.log('Save settings error:', e);
    alert('Failed to save settings: ' + e.message);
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
    maximumAmountOfFilesAndFoldersToSearchThroughOnDragAndDrops: 20,
    relay_mode: 'auto',
    ice_mode: 'auto',
    offline_mode: false,
    api_base_url: '',
    api_enabled: false
  };
  Object.assign(configJSON, updateConfig(config => Object.assign(config, defaults)));
  ipcRenderer.invoke('settings:apply');
  loadSettingsUI();
  trackNotification('Settings Reset', 'All settings restored to defaults');
}

contextBridge.exposeInMainWorld('moderationApi', {
  getState: () => ipcRenderer.invoke('moderation:state'),
  banPeer: (peerId, reason, ttlMs) => ipcRenderer.invoke('moderation:banPeer', peerId, reason, ttlMs),
  unbanPeer: (peerId, reason) => ipcRenderer.invoke('moderation:unbanPeer', peerId, reason),
  blockContent: (contentKey, reason) => ipcRenderer.invoke('moderation:blockContent', contentKey, reason),
  unblockContent: (contentKey, reason) => ipcRenderer.invoke('moderation:unblockContent', contentKey, reason),
  flagNode: (url, reason) => ipcRenderer.invoke('moderation:flagNode', url, reason),
  unflagNode: (url, reason) => ipcRenderer.invoke('moderation:unflagNode', url, reason),
  addModerator: (publicKey, meta) => ipcRenderer.invoke('moderation:addModerator', publicKey, meta),
  removeModerator: (fingerprint) => ipcRenderer.invoke('moderation:removeModerator', fingerprint),
  dismissReport: (reportId) => ipcRenderer.invoke('moderation:dismissReport', reportId),
  exportPolicy: () => ipcRenderer.invoke('moderation:export'),
  importPolicy: (policy, opts) => ipcRenderer.invoke('moderation:import', policy, opts)
});

function applyTheme(theme) {
  document.body.className = document.body.className.replace(/theme-\w+/g, '').trim();
  if (theme !== 'dark') {
    document.body.classList.add('theme-' + theme);
  }
  localStorage.setItem('db_theme', theme);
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
    setHealth('health-db', 'good', 'Connected');
  } catch (e) {
    setHealth('health-db', 'bad', 'Error');
  }

  if (configJSON.websocket) {
    setHealth('health-p2p', 'good', 'Enabled');
  } else {
    setHealth('health-p2p', 'unknown', 'Disabled');
  }

  try {
    const response = await fetch('https://api.themoviedb.org/3/configuration', {
      method: 'GET',
      headers: {
        'authorization': 'Bearer ' + configJSON.tmdbApiToken,
        'content-type': 'application/json'
      }
    });
    if (response.ok) {
      setHealth('health-tmdb', 'good', 'Connected');
    } else {
      setHealth('health-tmdb', 'bad', 'Error ' + response.status);
    }
  } catch (e) {
    setHealth('health-tmdb', 'bad', 'Unreachable');
  }

  try {
    const gwUrl = configJSON.websocket_gateway.replace('wss://', 'https://').replace('ws://', 'http://');
    const response = await fetch(gwUrl, { method: 'GET', signal: AbortSignal.timeout(5000) });
    setHealth('health-gateway', 'good', 'Reachable');
  } catch (e) {
    setHealth('health-gateway', 'unknown', 'Not checked');
  }

  trackNotification('Health Check', 'Connection health check completed');
}

// Load settings and stats on page load
const originalOnload = window.onload;
window.onload = function() {
  if (originalOnload) originalOnload.call(this);
  loadSettingsUI();
  loadDatabaseStats();
  renderNotificationHistory();

  document.querySelectorAll('input[name="mytabs"]').forEach(radio => {
    radio.addEventListener('change', () => {
      if (radio.id === 'tabsecurity') {
        startSecurityAutoRefresh();
      } else {
        stopSecurityAutoRefresh();
      }
      if (radio.id === 'tabnetwork') refreshNetworkOverview();
      if (radio.id === 'tabcontent') refreshContentMgmt();
      if (radio.id === 'tabconnlog') refreshConnLog();
      if (radio.id === 'tabsettings') { refreshSettingsInfo(); refreshUpdater(); }
    });
  });
};