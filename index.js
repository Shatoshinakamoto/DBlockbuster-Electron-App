const debug = false;
const fs = require('node:fs');
const os = require('os');
const path = require('node:path');
const baseDir = __dirname;
const appDirectory = baseDir;
var configJSON;

function copyFile(source, destination) {
  fs.copyFileSync(source, destination);
}

function setupFiles() {
  const homeDirectory = os.homedir();
  const destinationDirectory = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp');
  if (!fs.existsSync(destinationDirectory)) {
    fs.mkdirSync(destinationDirectory, { recursive: true });
  }
  const sourceConfigPath = path.join(appDirectory, 'config.json');
  const destinationConfigPath = path.join(destinationDirectory, 'config.json');
  const sourceEulaPath = path.join(appDirectory, 'eula.json');
  const destinationEulaPath = path.join(destinationDirectory, 'eula.json');

  if (!fs.existsSync(destinationEulaPath) && fs.existsSync(sourceEulaPath)) {
    copyFile(sourceEulaPath, destinationEulaPath);
  }
  if (!fs.existsSync(destinationConfigPath) && fs.existsSync(sourceConfigPath)) {
    copyFile(sourceConfigPath, destinationConfigPath);
  }
  const configContent = fs.readFileSync(destinationConfigPath, 'utf-8');
  configJSON = JSON.parse(configContent);
}
setupFiles();

const services = require('./index2.js');
const { startStopP2P, s, startP2PService } = services;
const electron = require('electron');
const axios = require('axios');
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const Tray = electron.Tray;
const iconPath = path.join(baseDir, 'gui/assets/logos/TabLogo.png');
const logoIconPath = path.join(baseDir, 'gui/assets/logos/Logo.png');
const { DB, DBr, checkProvidable } = require(path.join(baseDir, 'lib/db.js'));
const Menu = electron.Menu;
const { readConfig, updateConfig, quietable } = require(path.join(baseDir, 'lib/settings.js'));
const Notification = quietable(electron.Notification);
var tray = null;
var mainWindow;
var prefix = process.platform === 'win32' ? '\\' : '/';
var isQuitting = false;
var providerCount = 0;
var viewerCount = 0;
const timer = ms => new Promise(res => setTimeout(res, ms));

function openGUI() {
  if (BrowserWindow.getAllWindows().length === 0) {
    const win = new BrowserWindow({
      width: 1280,
      height: 840,
      minWidth: 1024,
      minHeight: 680,
      backgroundColor: '#11151c',
      icon: iconPath,
      useContentSize: false,
      enableLargerThanScreen: false,
      webPreferences: {
        devTools: debug,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        sandbox: false,
        preload: path.join(baseDir, 'preload.js')
      }
    });
    win.loadFile(path.join(baseDir, 'gui', 'index.html'));
    if (debug) {
      win.webContents.openDevTools();
    }
  } else if (mainWindow) {
    mainWindow.show();
    mainWindow.focus();
  }
}

function addFile(obj){
  console.log(obj);
}

function quitProcess(){
  isQuitting = true;
  app.quit();
}

function toggleWindow() {
  if (mainWindow) {
    if (mainWindow.isVisible()) {
      mainWindow.hide();
    } else {
      mainWindow.show();
      mainWindow.focus();
    }
  }
}

function updateTrayTooltip() {
  if (tray) {
    const status = services.getServiceStatus();
    const roles = ['signaling', 'stun', 'turn', 'tracker', 'libp2p_relay', 'mqtt_broker'].filter(r => status[r]).length;
    tray.setToolTip(`DBlockbuster - Media: ${status.media ? 'on' : 'off'} | Network roles: ${roles} | Viewers: ${viewerCount}`);
  }
}

function buildTrayMenu() {
  const status = services.getServiceStatus();
  const roleItem = (role, label) => ({
    label, type: 'checkbox', checked: status[role],
    click: item => services.setRole(role, item.checked)
  });
  return Menu.buildFromTemplate([
    { label: 'Show/Hide Window', click: toggleWindow },
    { label: 'Open GUI', click: openGUI },
    { type: 'separator' },
    { label: status.media ? 'Stop media provider (movies & TV)' : 'Start media provider (movies & TV)', click: startStopP2P },
    {
      label: 'Network provider',
      submenu: [
        { label: 'Start all', click: () => services.setAllRoles(true) },
        { label: 'Stop all', click: () => services.setAllRoles(false) },
        { type: 'separator' },
        { label: 'WebRTC connections', type: 'checkbox', checked: status.webrtc, click: item => services.setWebRTC(item.checked) },
        roleItem('signaling', 'WebSocket gateway'),
        roleItem('stun', 'STUN server'),
        roleItem('turn', 'TURN relay'),
        roleItem('tracker', 'WebTorrent tracker'),
        roleItem('libp2p_relay', 'libp2p relay (DHT/circuit)'),
        roleItem('mqtt_broker', 'MQTT WebSocket broker')
      ]
    },
    { type: 'separator' },
    {
      label: 'Notifications', type: 'checkbox', checked: status.notifications,
      click: item => { updateConfig(c => { c.notifications = item.checked; }); refreshTray(); }
    },
    { type: 'separator' },
    { label: 'Quit', click: quitProcess }
  ]);
}

function refreshTray() {
  configJSON = readConfig();
  if (tray && !tray.isDestroyed()) {
    tray.setContextMenu(buildTrayMenu());
    updateTrayTooltip();
  }
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send('services:changed', services.getServiceStatus());
  }
}

function showErrorBox(title, content) {
  try {
  // Handle the error as needed (e.g., log it)
  console.error('Custom Error Handling:', title, content);

  // Show a custom notification box
  dialog.showErrorBox(title, content);
  }catch(e){
    console.log(e);
  }
}

function initializeMainGUI() {
  console.log('Initializing!');
  function createWindow() {
    const win = new BrowserWindow({
      width: 1280,
      height: 840,
      minWidth: 1024,
      minHeight: 680,
      backgroundColor: '#11151c',
      icon: iconPath,
      useContentSize: false,
      enableLargerThanScreen: false,
      webPreferences: {
        devTools: debug,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInWorker: false,
        sandbox: false,
        preload: path.join(baseDir, 'preload.js')
      }
    });
    mainWindow = win;
    win.on('close', (event) => {
      if (!isQuitting) {
        event.preventDefault();
        win.hide();
        if (process.platform === 'win32') {
          const minimizeNotif = new Notification();
          minimizeNotif.title = 'DBlockbuster';
          minimizeNotif.body = 'App minimized to system tray. Double-click the tray icon to restore.';
          minimizeNotif.show();
        }
      }
    });
    win.loadFile(path.join(baseDir, 'gui', 'index.html'));
    win.show();

    if (debug) {
      win.webContents.openDevTools();
    }
    process.on('uncaughtException', (error) => {
      console.error(`Unhandled Exception [${error.name}]:`, error.message);
      if (error.message && error.message.includes('Unexpected server response: 521')) {
        showErrorBox('Connection Error', 'Optional gateway unreachable; continuing on decentralized P2P mesh.');
      }
    });
  }

  app.whenReady().then(() => {
    services.ensureLocalApiServer();

    ipcMain.on('counter-value', (_event, value) => {
      console.log(value);
    });

    ipcMain.on('content:refresh', () => {
      services.refreshSharedContent();
    });

    ipcMain.on('update:addFile', (_event, value) => {
      console.log('Received:', value);
      if (!value || !value.path || !fs.existsSync(value.path)) {
        _event.reply('response:addFile', { type: 'failed', reason: 'missing_file', path: value && value.path });
        return;
      }
      const ext = (path.extname(value.path).slice(1).toLowerCase() || 'mp4');
      const quality = String(value.fileQuality || 'HD').toUpperCase();
      let options;
      switch (value.fileType) {
        case 'tv':
          options = {
            method: 'GET',
            url: 'https://api.themoviedb.org/3/tv/' + value.id + '?language=en-US',
            headers: {
              accept: 'application/json',
              Authorization: 'Bearer ' + configJSON.tmdbApiToken
            }
          };
          break;
        case 'movie':
          options = {
            method: 'GET',
            url: 'https://api.themoviedb.org/3/movie/' + value.id + '?language=en-US',
            headers: {
              accept: 'application/json',
              Authorization: 'Bearer ' + configJSON.tmdbApiToken
            }
          };
          break;
        default:
          return;
      }

      axios.request(options).then(function (response) {
        const json = response.data;
        const poster_path = json.poster_path ? ('https://image.tmdb.org/t/p/original' + json.poster_path) : '';
        const description = json.overview || '';

        switch (value.fileType) {
          case 'tv': {
            const date = json.first_air_date || '';
            try {
              if (checkProvidable(value.id, quality, value.season, value.episode)) {
                const a = DBr.prepare('SELECT * FROM "Providable" WHERE Id=? AND Season=? AND Episode=? AND Quality=?').get(value.id, value.season, value.episode, quality);
                const index = 1 + a.AmountOfFiles;
                DB.prepare('UPDATE "Providable" SET "AmountOfFiles"=? WHERE Id=? AND Season=? AND Episode=? AND Quality=?').run(index, value.id, value.season, value.episode, quality);
                DB.prepare('INSERT INTO "TVShows"("Id","Season","Episode","FileType","FilePath","FileIndex","Quality") VALUES (?,?,?,?,?,?,?)').run(value.id, value.season, value.episode, ext, value.path, index, quality);
              } else {
                DB.prepare('INSERT INTO "Providable"("Id","Type","Name","Info","Date","BackgroundImageUrl","Season","Episode","AmountOfFiles","Quality") VALUES (?,?,?,?,?,?,?,?,?,?)').run(value.id, 'tv', json.name, description, date, poster_path, value.season, value.episode, 1, quality);
                DB.prepare('INSERT INTO "TVShows"("Id","Season","Episode","FileType","FilePath","FileIndex","Quality") VALUES (?,?,?,?,?,?,?)').run(value.id, value.season, value.episode, ext, value.path, 1, quality);
              }
              services.refreshSharedContent();
              _event.reply('response:addFile', {
                type: 'success',
                mediaType: 'tv',
                title: `${json.name} S${value.season}E${value.episode}`,
                quality,
                path: value.path
              });
              const customAlert = new Notification();
              customAlert.title = 'Added TV Episode to Library';
              customAlert.body = `${json.name} (S${value.season}E${value.episode}, ${quality}) is now ready to share.`;
              customAlert.show();
            } catch (e) {
              console.log(e);
              _event.reply('response:addFile', { type: 'failed', reason: 'db', message: e.message });
            }
            break;
          }
          case 'movie': {
            const date = json.release_date || '';
            try {
              if (checkProvidable(value.id, quality)) {
                const a = DBr.prepare('SELECT * FROM "Providable" WHERE Id=? AND Quality=?').get(value.id, quality);
                const index = 1 + a.AmountOfFiles;
                DB.prepare('UPDATE "Providable" SET "AmountOfFiles"=? WHERE Id=? AND Quality=?').run(index, value.id, quality);
                DB.prepare('INSERT INTO "Movies"("Id","FileType","FilePath","FileIndex","Quality") VALUES (?,?,?,?,?)').run(value.id, ext, value.path, index, quality);
              } else {
                DB.prepare('INSERT INTO "Providable"("Id","Type","Name","Info","Date","BackgroundImageUrl","Season","Episode","AmountOfFiles","Quality") VALUES (?,?,?,?,?,?,?,?,?,?)').run(value.id, 'movie', json.title, description, date, poster_path, null, null, 1, quality);
                DB.prepare('INSERT INTO "Movies"("Id","FileType","FilePath","FileIndex","Quality") VALUES (?,?,?,?,?)').run(value.id, ext, value.path, 1, quality);
              }
              services.refreshSharedContent();
              _event.reply('response:addFile', {
                type: 'success',
                mediaType: 'movie',
                title: json.title,
                quality,
                path: value.path
              });
              const customAlert = new Notification();
              customAlert.title = 'Added Movie to Library';
              customAlert.body = `${json.title} (${quality}) is now ready to share.`;
              customAlert.show();
            } catch (e) {
              console.log(e);
              _event.reply('response:addFile', { type: 'failed', reason: 'db', message: e.message });
            }
            break;
          }
        }
      }).catch(function (error) {
        console.log(error);
        _event.reply('response:addFile', { type: 'failed', reason: 'axios', message: error.message });
        const customAlert = new Notification();
        customAlert.title = 'TMDB Metadata Lookup Failed';
        customAlert.body = 'Could not fetch title metadata from TMDB. Please verify your internet connection or TMDB token.';
        customAlert.show();
      });
    });

    ipcMain.handle('api:port', () => services.ensureLocalApiServer());
    ipcMain.handle('security:dashboard', () => services.getSecurityDashboardData());
    ipcMain.handle('security:advisor', () => services.runSecurityAudit());
    ipcMain.handle('security:harden', async () => {
      const res = await services.autoHardenSecurity();
      refreshTray();
      return res;
    });
    ipcMain.handle('network:overview', () => services.getNetworkOverviewData());
    ipcMain.handle('network:diagnose', () => services.diagnoseConnectivity());
    ipcMain.handle('network:quickTunnel', (_e, action) => {
      return action === 'stop' ? services.stopQuickTunnel() : services.startQuickTunnel();
    });
    ipcMain.handle('integrity:scan', () => services.runFileIntegrityScan());
    ipcMain.handle('dialog:pickVideoFiles', async () => {
      const res = await dialog.showOpenDialog(mainWindow || undefined, {
        title: 'Choose Video File(s) to Share on DBlockbuster',
        properties: ['openFile', 'multiSelections'],
        filters: [
          { name: 'Video Files', extensions: ['mp4', 'mkv', 'webm', 'mov', 'm4v', 'avi', 'ogv', 'ts'] },
          { name: 'All Files', extensions: ['*'] }
        ]
      });
      return res.canceled ? [] : (res.filePaths || []);
    });

    ipcMain.handle('get:providerStats', () => {
      return { providerCount, viewerCount, p2pEnabled: configJSON.websocket };
    });

    ipcMain.handle('services:get', () => services.getServiceStatus());
    ipcMain.handle('services:set', async (_event, target, on) => {
      if (target === 'media') {
        if (services.getServiceStatus().media !== !!on) startStopP2P();
      } else if (target === 'network') {
        await services.setAllRoles(!!on);
      } else if (target === 'webrtc') {
        services.setWebRTC(!!on);
      } else if (['signaling', 'stun', 'turn', 'tracker', 'libp2p_relay', 'mqtt_broker'].includes(target)) {
        await services.setRole(target, !!on);
      }
      return services.getServiceStatus();
    });
    ipcMain.handle('settings:apply', async () => {
      await services.applySettings();
      refreshTray();
    });

    ipcMain.handle('moderation:state', () => services.moderation.getState());
    ipcMain.handle('moderation:banPeer', (_e, peerId, reason, ttlMs) => services.moderation.banPeer(peerId, reason, ttlMs));
    ipcMain.handle('moderation:unbanPeer', (_e, peerId, reason) => services.moderation.unbanPeer(peerId, reason));
    ipcMain.handle('moderation:blockContent', (_e, contentKey, reason) => services.moderation.blockContent(contentKey, reason));
    ipcMain.handle('moderation:unblockContent', (_e, contentKey, reason) => services.moderation.unblockContent(contentKey, reason));
    ipcMain.handle('moderation:flagNode', (_e, url, reason) => services.moderation.flagNode(url, reason));
    ipcMain.handle('moderation:unflagNode', (_e, url, reason) => services.moderation.unflagNode(url, reason));
    ipcMain.handle('moderation:addModerator', (_e, publicKey, meta) => services.moderation.addTrustedModerator(publicKey, meta));
    ipcMain.handle('moderation:removeModerator', (_e, fingerprint) => services.moderation.removeTrustedModerator(fingerprint));
    ipcMain.handle('moderation:dismissReport', (_e, reportId) => services.moderation.dismissReport(reportId));
    ipcMain.handle('moderation:export', () => services.moderation.exportPolicy());
    ipcMain.handle('moderation:import', (_e, policy, opts) => services.moderation.importPolicy(policy, opts));

    ipcMain.on('update:providerCount', (_event, count) => {
      providerCount = count;
      updateTrayTooltip();
    });

    ipcMain.on('update:viewerCount', (_event, count) => {
      viewerCount = count;
      updateTrayTooltip();
    });

    ipcMain.on('asynchronous-message', (event, arg) => {
      if (typeof arg === 'string' && arg.startsWith('error:')) {
        const message = arg.split(':')[1];
        if (message === 'manageNoFilePathErrors') {
          const customAlert = new Notification();
          customAlert.title = 'Cleaned Up Missing Library Entry';
          customAlert.body = 'Removed an entry with no remaining local file paths from your database.';
          customAlert.show();
        }
      }
      event.reply('asynchronous-reply', 'pong');
    });

    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      services.onStateChange(refreshTray);
      services.startNetworkProvider();
      if (configJSON.websocket === true || configJSON.media_autostart === true) {
        startP2PService();
      }
      tray = new Tray(iconPath);
      tray.setContextMenu(buildTrayMenu());
      tray.on('double-click', toggleWindow);
      updateTrayTooltip();
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
        if (configJSON.websocket === true || configJSON.media_autostart === true) {
          startP2PService();
        }
      }
    });
  });

  app.on('window-all-closed', () => {});

  app.on('before-quit', () => {
    isQuitting = true;
  });
}

function checkEula() {
  var eulaWindow;
  var eulaTray;
  const homeDirectory = os.homedir();
  const destinationDirectory = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp');
  const destinationEulaPath = path.join(destinationDirectory, 'eula.json');

  const eulaContent = fs.readFileSync(destinationEulaPath, 'utf-8');
  const eulaJSON = JSON.parse(eulaContent);
  if (eulaJSON.IAgreeToTheEulaAgreementAndTermsOfServiceAndDisclaimers === false) {
    async function eulaAgree() {
      var json = eulaJSON;
      json.IAgreeToTheEulaAgreementAndTermsOfServiceAndDisclaimers = true;
      await fs.promises.writeFile(destinationEulaPath, JSON.stringify(json));
      if (eulaWindow && !eulaWindow.isDestroyed()) eulaWindow.close();
      if (eulaTray && !eulaTray.isDestroyed()) eulaTray.destroy();
      const test = new Notification();
      test.title = 'Terms Accepted';
      test.body = 'Starting DBlockbuster decentralized media studio...';
      test.show();
      await timer(600);
      initializeMainGUI();
    }

    function eulaDisagree() {
      process.exit(0);
    }

    function createWindow() {
      const win = new BrowserWindow({
        width: 960,
        height: 740,
        minWidth: 760,
        minHeight: 580,
        backgroundColor: '#11151c',
        icon: logoIconPath,
        useContentSize: false,
        enableLargerThanScreen: false,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInWorker: false,
          sandbox: false,
          preload: path.join(baseDir, 'eula_preload.js')
        }
      });
      win.loadFile(path.join(baseDir, 'gui', 'eula.html'));
      eulaWindow = win;
    }

  app.whenReady().then(() => {

    ipcMain.on('update:agreedToEula', (_event) =>{
      console.log('Recievied agree to eula!');
      eulaAgree();
      //_event.reply('response:addFile', ['Args', 'Args2']);
    });

    ipcMain.on('update:disagreedToEula', (_event) => {
      eulaDisagree();
      console.log('Recieved Disagree to Eula!');
    });

    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      tray = new Tray(iconPath);
      let template = [
        {
          id: '2',
          label: 'Quit',
          toolTip: 'Closes out the whole application this includes the Tray as well along with the GUI Window',
          click: quitProcess
        },
        { type: 'separator' },
        {
          id:'1',
          label: 'Agree',
          toolTip: 'Agree to the Eula, and accept the ToS!',
          click: eulaAgree
        },
        { type: 'separator' },
        {
          id:'0',
          label: 'Disagree',
          toolTip: 'Disagree with the Eula, and disagree with the ToS!',
          click: eulaDisagree
        }
      ]
      const ctxMenu = Menu.buildFromTemplate(template);
      tray.setContextMenu(ctxMenu);
      eulaTray = tray;
    }

    app.on('activate', () => {
      // On macOS it's common to re-create a window in the
      // app when the dock icon is clicked and there are no
      // other windows open.
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow()
      }
    });
  });

  // Quit when all windows are closed.
  app.on('window-all-closed', () => {
    // On macOS it is common for applications and their menu bar
    // to stay active until the user quits explicitly with Cmd + Q
    if (process.platform !== 'darwin') {
      //app.quit()
    }
  });
  }else{
    console.log('Eula already Agreed!');
    initializeMainGUI();
  }

}
checkEula();