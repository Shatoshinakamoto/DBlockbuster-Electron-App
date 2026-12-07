'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { AutoUpdater } = require('../lib/auto-updater.js');

describe('AutoUpdater', () => {
  it('initializes with default config', () => {
    const updater = new AutoUpdater();
    assert.equal(updater.currentVersion, '1.0.0');
    assert.equal(updater.updateAvailable, false);
    assert.equal(updater.latestRelease, null);
  });

  it('accepts custom config', () => {
    const updater = new AutoUpdater({
      currentVersion: '2.0.0',
      owner: 'testowner',
      repo: 'testrepo'
    });
    assert.equal(updater.currentVersion, '2.0.0');
    assert.equal(updater.owner, 'testowner');
  });

  it('compares versions correctly - newer', () => {
    const updater = new AutoUpdater();
    assert.equal(updater._compareVersions('2.0.0', '1.0.0'), 1);
  });

  it('compares versions correctly - older', () => {
    const updater = new AutoUpdater();
    assert.equal(updater._compareVersions('1.0.0', '2.0.0'), -1);
  });

  it('compares versions correctly - equal', () => {
    const updater = new AutoUpdater();
    assert.equal(updater._compareVersions('1.0.0', '1.0.0'), 0);
  });

  it('compares minor versions', () => {
    const updater = new AutoUpdater();
    assert.equal(updater._compareVersions('1.2.0', '1.1.0'), 1);
  });

  it('compares patch versions', () => {
    const updater = new AutoUpdater();
    assert.equal(updater._compareVersions('1.0.2', '1.0.1'), 1);
  });

  it('handles missing version segments', () => {
    const updater = new AutoUpdater();
    assert.equal(updater._compareVersions('1.0', '1.0.0'), 0);
  });

  it('getStatus returns current state', () => {
    const updater = new AutoUpdater({ currentVersion: '1.5.0' });
    const status = updater.getStatus();
    assert.equal(status.currentVersion, '1.5.0');
    assert.equal(status.updateAvailable, false);
    assert.equal(status.latestVersion, null);
    assert.equal(status.checking, false);
  });

  it('getAssetForPlatform returns null when no release', () => {
    const updater = new AutoUpdater();
    assert.equal(updater.getAssetForPlatform('linux'), null);
  });

  it('getAssetForPlatform finds correct asset', () => {
    const updater = new AutoUpdater();
    updater.latestRelease = {
      version: '2.0.0',
      assets: [
        { name: 'app-2.0.0.AppImage', size: 1000, downloadUrl: 'https://example.com/app.AppImage' },
        { name: 'app-2.0.0.exe', size: 2000, downloadUrl: 'https://example.com/app.exe' },
        { name: 'app-2.0.0.dmg', size: 1500, downloadUrl: 'https://example.com/app.dmg' }
      ]
    };
    const linux = updater.getAssetForPlatform('linux');
    assert.ok(linux);
    assert.ok(linux.name.endsWith('.AppImage'));

    const win = updater.getAssetForPlatform('win32');
    assert.ok(win);
    assert.ok(win.name.endsWith('.exe'));

    const mac = updater.getAssetForPlatform('darwin');
    assert.ok(mac);
    assert.ok(mac.name.endsWith('.dmg'));
  });

  it('stopChecking clears timer', () => {
    const updater = new AutoUpdater();
    updater._timer = setInterval(() => {}, 999999);
    updater.stopChecking();
    assert.equal(updater._timer, null);
  });
});
