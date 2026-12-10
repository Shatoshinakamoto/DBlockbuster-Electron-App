const debug = false;
const services = require('./index2.js');
const { startStopP2P, s, startP2PService } = services;
const ogCryptoConsole = console.log;
console.log = (...logs) => {
  if (logs.length === 1){
    if (typeof logs[0] === 'object'){
    ogCryptoConsole(JSON.stringify(logs[0], null, 2));//Then we need to sanitize by using JSON.stringify();
    }
    if (typeof logs[0] === 'string'){
    ogCryptoConsole(s(logs).toString());//Then we just sanitize the log with our regular string sanitizer!
    }
    if (typeof logs[0] === 'function'){
      return;//Block logging of functions! proper security practice!
    }
    if (typeof logs[0] === 'symbol'){
      return;//We dont use symbols block just incase!
    }
    if (typeof logs[0] === 'number'){
      if (typeof logs[0] >= Number.MAX_SAFE_INTEGER){
        return;
      }else{
        ogCryptoConsole(logs[0]);
      }
    }
    if (typeof logs[0] === 'bigint'){
      const maxSafeBigInt = BigInt(Number.MAX_SAFE_INTEGER);
      if (logs[0] >= maxSafeBigInt){
        return;
      }else{
        ogCryptoConsole(logs[0]);
      }
    }
  }
  if (logs.length > 1 && logs.length < 100){
    const temp = [];
    logs.forEach( (log, index) => {
      if (typeof log === 'object'){
        temp[index] = JSON.stringify(log, null, 2);//Then we need to sanitize by using JSON.stringify();
      }
      if (typeof log === 'string'){
        temp[index] = s(log).toString();
      }
      if (typeof log === 'function'){
        temp[index] = 'Redacted Function for security Reasons!';
        //return;//Block logging of functions! proper security practice!
      }
      if (typeof log === 'symbol'){
        temp[index] = 'Redacted Symbol for security Reasons!';
        //return;//We dont use symbols block just incase!
      }
      if (typeof log === 'number'){
        if (log >= Number.MAX_SAFE_INTEGER){
          //return;
          temp[index] = 'Redacted Unsafe Integer';
        }else{
          temp[index] = log;
        }
      }
      if (typeof log === 'bigint'){
        const maxSafeBigInt = BigInt(Number.MAX_SAFE_INTEGER);
        if (log >= maxSafeBigInt){
          temp[index] = 'Redacted Unsafe BigInt';
        }else{
          temp[index] = log;
        }
      }
      ogCryptoConsole(temp[index]);
    });
  }else{
    return;
  }
}
const fs = require('node:fs');
const os = require('os');
const electron = require('electron');
const axios = require('axios');
const { app, BrowserView, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('node:path');
const { config } = require('node:process');
const Tray = electron.Tray;
// Everything the app loads is packaged together, so its dependencies resolve.
const baseDir = __dirname;
const iconPath = path.join(baseDir, 'gui/assets/logos/TabLogo.png');
const logoIconPath = path.join(baseDir, 'gui/assets/logos/Logo.png');
const { DB, DBr, checkProvidable } = require(path.join(baseDir, 'lib/db.js'));
const Menu = electron.Menu;
const { readConfig, updateConfig, quietable } = require(path.join(baseDir, 'lib/settings.js'));
const Notification = quietable(electron.Notification);
var tray = null;
var mainWindow;
var prefix = "/"
var configJSON;
var isQuitting = false;
var providerCount = 0;
var viewerCount = 0;
const timer = ms => new Promise(res => setTimeout(res, ms));
if (process.platform === "win32") {
  prefix = "\\";
}
// Your bundled application directory
const appDirectory = baseDir;

// Function to copy files to a destination directory
function copyFile(source, destination) {
    fs.copyFileSync(source, destination);
}

// Function to set up the required files
function setupFiles() {
  // Get the user's home directory
  const homeDirectory = os.homedir();

  // Define the destination directory for your files
  const destinationDirectory = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp');

  // Ensure the destination directory exists
  if (!fs.existsSync(destinationDirectory)) {
      fs.mkdirSync(destinationDirectory, {recursive: true});
  }

  // Define paths for config.json and database.sqlite3 in the source and destination
  const sourceConfigPath = path.join(appDirectory, 'config.json');
  const destinationConfigPath = path.join(destinationDirectory, 'config.json');
  const sourceEulaPath = path.join(appDirectory, 'eula.json');
  const destinationEulaPath = path.join(destinationDirectory, 'eula.json');

  // Check if config.json already exists in the destination directory
  if (!fs.existsSync(destinationEulaPath)) {
    // Copy config.json to the destination directory
    copyFile(sourceEulaPath, destinationEulaPath);
    console.log('eula.json copied successfully!');
} else {
    console.log('eula.json already exists in the destination directory.');
}

  // Check if config.json already exists in the destination directory
  if (!fs.existsSync(destinationConfigPath)) {
      // Copy config.json to the destination directory
      copyFile(sourceConfigPath, destinationConfigPath);
      console.log('config.json copied successfully!');
  } else {
      console.log('config.json already exists in the destination directory.');
  }

  // Read and parse the config.json file
  const configContent = fs.readFileSync(destinationConfigPath, 'utf-8');
  configJSON = JSON.parse(configContent);
  console.log('Files and globalVariable set up successfully!');
}
setupFiles();



function openGUI() {
  if (BrowserWindow.getAllWindows().length === 0) {
    // Create the browser window.
    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      icon: iconPath,
      useContentSize: false,
      enableLargerThanScreen: false,
      webPreferences: {
        devTools: debug,//Disable For Production Release!
        nodeIntegration: true,
        nodeIntegrationInWorker: true,
        preload: path.join(baseDir, 'preload.js')
      }
    })
    win.loadFile(path.join(baseDir, 'gui','index.html'));
    if (debug){
      win.webContents.openDevTools();
    }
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
    const roles = ['signaling', 'stun', 'turn'].filter(r => status[r]).length;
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
        roleItem('turn', 'TURN relay')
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
    // Create the browser window.
    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      icon: iconPath,
      useContentSize: false,
      enableLargerThanScreen: false,
      sandbox: false,
      webPreferences: {
        devTools: debug, //Disable For Production Release!
        nodeIntegration: true,
        nodeIntegrationInWorker: true,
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
    win.loadFile(path.join(baseDir, 'gui','index.html'));
    win.show();

    // Open the DevTools.
    if (debug){
    win.webContents.openDevTools()
    }
    // Handle unhandled exceptions
    process.on('uncaughtException', (error) => {
    // Log the error type and message
    console.error(`Unhandled Exception [${error.name}]:`, error.message);

    // Show a custom notification box based on error message content
    if (error.message.includes('Unexpected server response: 521')) {
      showErrorBox('Connection Error', 'We are sorry. Please check your connection or the gateway server is currently down. We apologize for this inconvenience.');
    } else {
      showErrorBox('Custom Error', `An error occurred [${error.name}]:\n\n${error.message}`);
    }
    });
  }

  // This method will be called when Electron has finished
  // initialization and is ready to create browser windows.
  // Some APIs can only be used after this event occurs.
  // This method is equivalent to 'app.on('ready', function())'
  app.whenReady().then(() => {
    ipcMain.on('counter-value', (_event, value) => {
      console.log(value) // will print value to Node console
    })

    ipcMain.on('update:addFile', (_event, value) =>{
      console.log('Recievied:', value);
      let options;
      switch (value.fileType){
        case 'tv':
          console.log('Its a tv show');
          options = {
            method: 'GET',
            url: 'https://api.themoviedb.org/3/tv/'+value.id+'?language=en-US',
            headers: {
              accept: 'application/json',
              Authorization: 'Bearer ' + configJSON.tmdbApiToken
            }
          };
        break;
        case 'movie':
          console.log('Its a movie');
          options = {
            method: 'GET',
            url: 'https://api.themoviedb.org/3/movie/'+value.id+'?language=en-US',
            headers: {
              accept: 'application/json',
              Authorization: 'Bearer ' + configJSON.tmdbApiToken
            }
          };
        break
        default:
        break;
      }
      axios.request(options).then(function (response) {
        //console.log(response.data);
        const json = response.data;
        //console.log('JSON:', json);
        var poster_path = "https://image.tmdb.org/t/p/original/";
        var description;
        var date;
        switch (value.fileType){
          case 'tv':
            poster_path = poster_path+json.poster_path;
            description = json.overview;
            date = json.first_air_date;
            //Prepare to add to db now with all the proper variables!
            try {
            if (checkProvidable(value.id, String(value.fileQuality).toUpperCase(), value.season, value.episode)){
              console.log('Is already Providable!');
              //We just need to add this to the tv table thats it!
              const a = DBr.prepare('SELECT * FROM "Providable" WHERE Id=? AND Season=? AND Episode=? AND Quality=?').get(value.id, value.season, value.episode, String(value.fileQuality).toUpperCase());
              const index = 1+a.AmountOfFiles;
              const presult = DB.prepare('UPDATE "Providable" SET "AmountOfFiles"=? WHERE Id=? AND Season=? AND Episode=? AND Quality=?').run(index, value.id, value.season, value.episode, String(value.fileQuality).toUpperCase());
              console.log(presult);
              const result = DB.prepare('INSERT INTO "TVShows"("Id","Season","Episode","FileType","FilePath","FileIndex","Quality") VALUES (?,?,?,?,?,?,?)').run(value.id, value.season, value.episode, value.fileType, value.path,index, String(value.fileQuality).toUpperCase());
              console.log(result);
              _event.reply('response:addFile', {type: 'success'});
              const customAlert = new Notification();
              customAlert.title = 'Success';
              customAlert.body = 'Successfully added the file '+value.path+' to the db to TVShows Table for '+json.name+' With quality of '+String(value.fileQuality).toUpperCase();
              customAlert.show();
            }else{
              console.log('Its not in proviable lets add it to it!');
              //We need to initialize it to the providable table//Also need to add the initial file value
              const presult = DB.prepare('INSERT INTO "Providable"("Id","Type","Name","Info","Date","BackgroundImageUrl","Season","Episode","AmountOfFiles","Quality") VALUES (?,?,?,?,?,?,?,?,?,?)').run(value.id, value.fileType, json.name, description, date, poster_path,value.season,value.episode,1, String(value.fileQuality).toUpperCase());
              console.log(presult);
              const result = DB.prepare('INSERT INTO "TVShows"("Id","Season","Episode","FileType","FilePath","FileIndex","Quality") VALUES (?,?,?,?,?,?,?)').run(value.id, value.season, value.episode, value.fileType, value.path,1, String(value.fileQuality).toUpperCase());
              console.log(result);
              _event.reply('response:addFile', {type: 'success'});
              const customAlert = new Notification();
              customAlert.title = 'Success';
              customAlert.body = 'Successfully added the file '+value.path+' to the db to Providable Table for '+json.name+' With quality of '+String(value.fileQuality).toUpperCase();
              customAlert.show();
              const customAlert2 = new Notification();
              customAlert2.title = 'Success';
              customAlert2.body = 'Successfully added the file '+value.path+' to the db to TVShows Table for '+json.name+' With quality of '+String(value.fileQuality).toUpperCase();
              customAlert2.show();
            }

          }catch(e){
            console.log(e);
            _event.reply('response:addFile', {type: 'failed', reason: 'db'});
            const customAlert = new Notification();
            customAlert.title = 'Error SQLite Database';
            customAlert.body = 'Sorry the SQLite Database seems to have thrown a to busy error please try again in a little while!';
            customAlert.show();
            
          }
          break;
          case 'movie':
            poster_path = poster_path+json.poster_path;
            description = json.overview;
            date = json.release_date;
            //Prepare to add to db now with all the proper variables!
            try {
            if (checkProvidable(value.id, String(value.fileQuality).toUpperCase())){
              //We just need to add this to the movie table thats it!//We Need to increment the amountofFiles! and set this fileindex to the new value!
              const a = DBr.prepare('SELECT * FROM "Providable" WHERE Id=? AND Quality=?').get(value.id, String(value.fileQuality).toUpperCase());
              const index = 1+a.AmountOfFiles;
              const presult = DB.prepare('UPDATE "Providable" SET "AmountOfFiles"=? WHERE Id=? AND Quality=?').run(index, value.id, String(value.fileQuality).toUpperCase());
              console.log(presult);
              const result = DB.prepare('INSERT INTO "Movies"("Id","FileType","FilePath","FileIndex","Quality") VALUES (?,?,?,?,?)').run(value.id, value.fileType, value.path, index, String(value.fileQuality).toUpperCase());
              console.log(result);
              _event.reply('response:addFile', {type: 'success'});
              const customAlert = new Notification();
              customAlert.title = 'Success';
              customAlert.body = 'Successfully added the file '+value.path+' to the db to provide for '+json.title+' With quality of '+String(value.fileQuality).toUpperCase();
              customAlert.show();
            }else{
              //We need to initialize it to the providable table//Also need to add the initial file value
              const presult = DB.prepare('INSERT INTO "Providable"("Id","Type","Name","Info","Date","BackgroundImageUrl","Season","Episode","AmountOfFiles","Quality") VALUES (?,?,?,?,?,?,?,?,?,?)').run(value.id, value.fileType, json.title, description, date, poster_path,null,null,1,String(value.fileQuality).toUpperCase());
              console.log(presult);
              const result = DB.prepare('INSERT INTO "Movies"("Id","FileType","FilePath","FileIndex","Quality") VALUES (?,?,?,?,?)').run(value.id, value.fileType, value.path,1,String(value.fileQuality).toUpperCase());
              console.log(result);
              _event.reply('response:addFile', {type: 'success'});
              const customAlert = new Notification();
              customAlert.title = 'Success';
              customAlert.body = 'Successfully added the file '+value.path+' to the db to Provideable Table for '+json.title+' With quality of '+String(value.fileQuality).toUpperCase();
              customAlert.show();
              const customAlert2 = new Notification();
              customAlert2.title = 'Success';
              customAlert2.body = 'Successfully added the file '+value.path+' to the db to Movies Table for '+json.title+' With quality of '+String(value.fileQuality).toUpperCase();
              customAlert2.show();
            }
          }catch(e){
            console.log(e);
            _event.reply('response:addFile', {type: 'failed', reason: 'db'});
            const customAlert = new Notification();
            customAlert.title = 'Error SQLite Database';
            customAlert.body = 'Sorry the SQLite Database seems to have thrown a to busy error please try again in a little while!';
            customAlert.show();
          }
          break;
        }
        //console.log(response.data);
        //_event.reply('response:addFile', ['Args', 'Args2']);
      }).catch(function (error) {
        console.log(error);
        _event.reply('response:addFile', {type: 'failed', reason: 'axios'});
        const customAlert = new Notification();
        customAlert.title = 'Error TMDB API';
        customAlert.body = 'Sorry Fetch to TMDB API didnt return proper results please try again in a little while!';
        customAlert.show();
      });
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
      } else if (['signaling', 'stun', 'turn'].includes(target)) {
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
      if (arg.startsWith('error:')){
        const message = arg.split(':')[1];
        console.log('Recieived Error Message:', message);
        switch (message){
          case 'manageNoFilePathErrors':
            const customAlert = new Notification();
            customAlert.title = 'Error No File Paths Found In DB';
            customAlert.body = 'Sorry there werent any files paths found for this object so we have helped garbage collect it from the db for you! when you clicked it!';
            customAlert.show();
          break;

          default:
          break;
        }
      }
      console.log(arg) // prints "ping" in the Node console
      // works like `send`, but returning a message back
      // to the renderer that sent the original message
      event.reply('asynchronous-reply', 'pong')
    })

    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
      services.onStateChange(refreshTray);
      services.startNetworkProvider();
      if (configJSON.websocket === true || configJSON.media_autostart === true){
      startP2PService();
      }
      tray = new Tray(iconPath);
      tray.setContextMenu(buildTrayMenu());
      tray.on('double-click', toggleWindow);
      updateTrayTooltip();
    }

    app.on('activate', () => {
      // On macOS it's common to re-create a window in the
      // app when the dock icon is clicked and there are no
      // other windows open.
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
        if (configJSON.websocket === true){
          startP2PService();
        }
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

  app.on('before-quit', () => {
    isQuitting = true;
  });

  // In this file, you can include the rest of your
  // app's specific main process code. You can also
  // put them in separate files and require them here.
}
//initializeMainGUI();


function checkEula(){

  var eulaWindow;
  var eulaTray;
  // Get the user's home directory
  const homeDirectory = os.homedir();

  // Define the destination directory for your files
  const destinationDirectory = path.join(homeDirectory, 'DBlockbuster', 'ElectronApp');
  const destinationEulaPath = path.join(destinationDirectory, 'eula.json');

  // Read and parse the eula.json file
  const eulaContent = fs.readFileSync(destinationEulaPath, 'utf-8');
  const eulaJSON = JSON.parse(eulaContent);
  console.log(eulaJSON);
  if (eulaJSON.IAgreeToTheEulaAgreementAndTermsOfServiceAndDisclaimers === false) {
  console.log('Eula is false');

  async function eulaAgree(){
    var json = eulaJSON;
    json.IAgreeToTheEulaAgreementAndTermsOfServiceAndDisclaimers = true;
    await fs.promises.writeFile(destinationEulaPath, JSON.stringify(json));
    console.log('Successfully updated Eula:');
    console.log('Closing eula window out!');
    eulaWindow.close();
    eulaTray.destroy();
    const test = new Notification();
    test.title = "Disclaimer, ToS & Eula Agreed";
    test.body = "Please wait 5 seconds for the regular application to display thank you for agreeing to the Terms of Service and Eula Agreements!";
    test.show();
    await timer(5000);
    initializeMainGUI();
  } 

  function eulaDisagree(){
    process.exit(0);
  }

  function createWindow() {
    // Create the browser window.
    const win = new BrowserWindow({
      width: 1200,
      height: 800,
      icon: logoIconPath,
      useContentSize: false,
      enableLargerThanScreen: false,
      sandbox: false,
      webPreferences: {
        nodeIntegration: true,
        nodeIntegrationInWorker: true,
        preload: path.join(baseDir, 'eula_preload.js')
      }
    });
    win.loadFile(path.join(baseDir, 'gui','eula.html'));
    eulaWindow = win;
    // Open the DevTools.
    //win.webContents.openDevTools()
    // Handle unhandled exceptions
    process.on('uncaughtException', (error) => {
    // Log the error type and message
    console.error(`Unhandled Exception [${error.name}]:`, error.message);

    // Show a custom notification box based on error message content
    if (error.message.includes('Unexpected server response: 521')) {
      showErrorBox('Connection Error', 'We are sorry. Please check your connection or the gateway server is currently down. We apologize for this inconvenience.');
    } else {
      showErrorBox('Custom Error', `An error occurred [${error.name}]:\n\n${error.message}`);
    }
    });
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