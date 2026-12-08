/**
 * The user's config.json, read fresh each time so the window, the tray and the
 * services never overwrite each other with stale copies.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const configPath = () => path.join(os.homedir(), 'DBlockbuster', 'ElectronApp', 'config.json');

function readConfig(file = configPath()) {
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

function updateConfig(mutate, file = configPath()) {
  const config = readConfig(file);
  mutate(config);
  fs.writeFileSync(file, JSON.stringify(config, null, 2));
  return config;
}

function setRoleEnabled(role, enabled, file) {
  return updateConfig(config => {
    config.node_roles = config.node_roles || {};
    const entry = { ...(config.node_roles[role] || {}), enabled };
    // A relay is never started with a guessable password.
    if (role === 'turn' && enabled) {
      entry.username = entry.username || 'dblockbuster';
      entry.password = entry.password || crypto.randomBytes(16).toString('hex');
    }
    config.node_roles[role] = entry;
  }, file);
}

/** Wraps Electron's Notification so the "notifications" setting silences it. */
function quietable(Notification, isEnabled = () => readConfig().notifications !== false) {
  return function QuietableNotification(options) {
    const notification = new Notification(options);
    const show = notification.show.bind(notification);
    notification.show = () => {
      let enabled = true;
      try { enabled = isEnabled(); } catch (_) { /* unreadable config: keep notifying */ }
      if (enabled) show();
    };
    return notification;
  };
}

module.exports = { configPath, readConfig, updateConfig, setRoleEnabled, quietable };
