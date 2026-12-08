const { EventEmitter } = require('node:events');
const https = require('node:https');
const http = require('node:http');

class AutoUpdater extends EventEmitter {
  constructor(config = {}) {
    super();
    this.owner = config.owner || 'shatoshinakamoto';
    this.repo = config.repo || 'dblockbuster-electron-app';
    this.currentVersion = config.currentVersion || '1.0.0';
    this.checkInterval = config.checkInterval || 3600000;
    this.prerelease = config.prerelease || false;
    this._timer = null;
    this.latestRelease = null;
    this.updateAvailable = false;
  }

  startChecking() {
    if (this._timer) return;
    this.checkForUpdates();
    this._timer = setInterval(() => this.checkForUpdates(), this.checkInterval);
  }

  stopChecking() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  checkForUpdates() {
    return this._fetchLatestRelease()
      .then(release => {
        if (!release) return null;

        this.latestRelease = {
          version: release.tag_name.replace(/^v/, ''),
          tag: release.tag_name,
          name: release.name,
          body: release.body,
          publishedAt: release.published_at,
          prerelease: release.prerelease,
          htmlUrl: release.html_url,
          assets: (release.assets || []).map(a => ({
            name: a.name,
            size: a.size,
            downloadUrl: a.browser_download_url,
            contentType: a.content_type
          }))
        };

        const hasUpdate = this._compareVersions(this.latestRelease.version, this.currentVersion) > 0;
        this.updateAvailable = hasUpdate;

        if (hasUpdate) {
          this.emit('update-available', this.latestRelease);
        } else {
          this.emit('up-to-date', { currentVersion: this.currentVersion });
        }

        return this.latestRelease;
      })
      .catch(err => {
        this.emit('error', err);
        return null;
      });
  }

  _fetchLatestRelease() {
    const endpoint = this.prerelease
      ? `/repos/${this.owner}/${this.repo}/releases`
      : `/repos/${this.owner}/${this.repo}/releases/latest`;

    return new Promise((resolve, reject) => {
      const options = {
        hostname: 'api.github.com',
        path: endpoint,
        headers: { 'User-Agent': 'DBlockbuster-AutoUpdater' }
      };

      const transport = https;
      const req = transport.get(options, res => {
        let data = '';
        res.on('data', chunk => { data += chunk; });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(data);
            if (this.prerelease && Array.isArray(parsed)) {
              resolve(parsed[0] || null);
            } else {
              resolve(parsed.tag_name ? parsed : null);
            }
          } catch (e) {
            reject(new Error('Failed to parse release data'));
          }
        });
      });
      req.on('error', reject);
      req.end();
    });
  }

  _compareVersions(a, b) {
    const pa = a.split('.').map(Number);
    const pb = b.split('.').map(Number);
    for (let i = 0; i < 3; i++) {
      const va = pa[i] || 0;
      const vb = pb[i] || 0;
      if (va > vb) return 1;
      if (va < vb) return -1;
    }
    return 0;
  }

  getAssetForPlatform(platform) {
    if (!this.latestRelease) return null;
    const extensions = {
      win32: ['.exe', '.msi', 'Setup.exe'],
      darwin: ['.dmg', '.pkg'],
      linux: ['.AppImage', '.deb', '.rpm']
    };
    const exts = extensions[platform] || [];
    return this.latestRelease.assets.find(a =>
      exts.some(ext => a.name.endsWith(ext))
    ) || null;
  }

  getStatus() {
    return {
      currentVersion: this.currentVersion,
      latestVersion: this.latestRelease ? this.latestRelease.version : null,
      updateAvailable: this.updateAvailable,
      checking: !!this._timer,
      checkInterval: this.checkInterval,
      lastCheck: this.latestRelease ? this.latestRelease.publishedAt : null
    };
  }
}

module.exports = { AutoUpdater };
