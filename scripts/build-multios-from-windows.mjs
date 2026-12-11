/**
 * build-multios-from-windows.mjs
 *
 * Purpose:
 *   Produces release-ready DBlockbuster distributables for Windows, macOS, and
 *   Linux from a Windows host in one command (`npm run dist`).
 *
 * Why this exists (electron-builder constraint):
 *   electron-builder cannot build macOS DMG/ZIP targets on Windows
 *   (https://www.electron.build/multi-platform-build/). macOS DMG/signing
 *   tooling requires macOS. Linux AppImage packaging also needs Linux-only
 *   mksquashfs tooling.
 *
 * What this script produces from Windows:
 *   - Windows: NSIS installer (.exe) + .zip   (electron-builder, native)
 *   - Linux:   portable .tar.gz               (electron-builder --linux tar.gz,
 *              works on Windows; native modules patched for linux-x64)
 *   - macOS:   .zip containing the .app bundle (@electron/packager, then
 *              native modules patched for darwin-x64; zip preserves symlinks)
 *
 * Native-module correctness (the critical cross-platform detail):
 *   better-sqlite3 and node-datachannel ship platform-specific .node binaries.
 *   Packaging on Windows would otherwise embed Windows binaries into Linux/mac
 *   builds. This script downloads the PINNED target-platform prebuilds and
 *   injects them into the packaged app.asar (and app.asar.unpacked when present)
 *   before producing the final artifact.
 *
 * Security:
 *   - SECURITY (CWE-494/CWE-829): prebuilds downloaded only from allow-listed
 *     HTTPS hosts and only for versions pinned in package.json/lockfile.
 *   - SECURITY (SSDF PW.1/PW.4): no shell interpolation (spawnSync arg arrays),
 *     no TLS verification disabled, no secrets read/logged/embedded.
 *   - SECURITY: temp dirs are fresh/mkdtemp and removed after use.
 *   - SECURITY: only expected files are copied (better_sqlite3.node and the
 *     matching @node-datachannel/<platform> package directory).
 *
 * Standards: NIST SSDF PW.1/PW.4/PS.3, SLSA build provenance intent.
 */
import fs from 'fs';
import path from 'path';
import os from 'os';
import https from 'https';
import { spawnSync } from 'child_process';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const APP_NAME = PKG.name;
const APP_VERSION = PKG.version;
// Prefer the lockfile-pinned Electron version so the packaged Electron binary and
// the ABI mapping match what is actually installed/tested.
const ELECTRON_VERSION = lockedVersion('electron') || String((PKG.devDependencies && PKG.devDependencies.electron) || '').replace(/^[^0-9]*/, '');
// Lockfile-pinned versions are authoritative: package.json ranges like "^11.0.0" do
// not identify a real downloadable binary, and patching the wrong native library
// (e.g. 11.0.0 instead of the installed 11.10.0) silently changes the shipped app.
function lockedVersion(name) {
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
    const entry = lock.packages && (lock.packages['node_modules/' + name] || (lock.packages && lock.packages['node_modules/' + name + '/node_modules/' + name]));
    return entry && entry.version ? entry.version : '';
  } catch {
    return '';
  }
}
const BETTER_SQLITE3_VERSION = lockedVersion('better-sqlite3') || String((PKG.dependencies && PKG.dependencies['better-sqlite3']) || '').replace(/^[^0-9]*/, '');
const NODE_DATACHANNEL_VERSION = lockedVersion('node-datachannel') || String((PKG.dependencies && PKG.dependencies['node-datachannel']) || '').replace(/^[^0-9]*/, '');

// Electron major -> better-sqlite3 prebuild ABI tag (electron-v{ABI}).
// SECURITY: explicit mapping prevents fetching an arbitrary/mismatched binary.
const ELECTRON_ABI_BY_MAJOR = { 28: '119', 29: '121', 30: '123', 31: '125', 32: '128', 33: '130', 34: '132', 35: '133' };
const electronMajor = Number(ELECTRON_VERSION.split('.')[0]);
const ELECTRON_ABI = ELECTRON_ABI_BY_MAJOR[electronMajor];
if (!ELECTRON_ABI) throw new Error(`Unknown Electron ABI for major ${electronMajor}. Update ELECTRON_ABI_BY_MAJOR.`);
if (!BETTER_SQLITE3_VERSION) throw new Error('better-sqlite3 version not found in package.json dependencies');
if (!NODE_DATACHANNEL_VERSION) throw new Error('node-datachannel version not found in package.json dependencies');

// SECURITY: resolve the CLI from the pinned package.json/lock and validate containment.
const ASAR_CLI = localCli('@electron/asar', 'asar');

// Allow-listed download hosts. SECURITY: prevents redirecting to untrusted hosts.
const ALLOWED_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'registry.npmjs.org']);

function log(msg) { console.log(`[dist] ${msg}`); }

function run(cmd, args, opts = {}) {
  log(`run: ${cmd} ${args.join(' ')}`);
  // SECURITY: shell is not used; args are passed as an array to avoid injection.
  const res = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, shell: false, ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`${cmd} exited with code ${res.status}`);
}

function runCapture(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', cwd: ROOT, shell: false, ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} failed: ${(res.stderr || res.stdout || '').slice(0, 800)}`);
  return (res.stdout || '').trim();
}

/**
 * Resolve a locally installed CLI entry point from its package's bin field.
 * SECURITY: resolves from the pinned package.json/lock and validates the
 * resolved path is inside node_modules (prevents path traversal/preexec).
 */
function localCli(pkgName, binName) {
  const pkgDir = path.join(ROOT, 'node_modules', pkgName);
  const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
  const bin = pkgJson.bin && (pkgJson.bin[binName] || pkgJson.bin);
  const relativePath = typeof bin === 'string' ? bin : bin[binName];
  if (!relativePath) throw new Error(`No bin ${binName} found in ${pkgName}@${pkgJson.version}`);
  const resolved = path.resolve(pkgDir, relativePath);
  // SECURITY: containment check — the tool must live inside node_modules.
  if (!resolved.startsWith(pkgDir + path.sep)) throw new Error(`Resolved CLI escapes package dir: ${resolved}`);
  return resolved;
}

/**
 * Run a locally installed npm package CLI via node (avoids shell shims).
 */
function runLocalCli(pkgName, cliName, args, opts = {}) {
  const cliPath = localCli(pkgName, cliName);
  // SECURITY: argument array, no shell interpolation.
  return run(process.execPath, [cliPath, ...args], opts);
}

function mkdirp(p) { fs.mkdirSync(p, { recursive: true }); }
function rmrf(p) { fs.rmSync(p, { recursive: true, force: true }); }
function exists(p) { return fs.existsSync(p); }

function walkFiles(dir) {
  const out = [];
  if (!exists(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(p));
    else out.push(p);
  }
  return out;
}

function isAllowedDownloadHost(hostname) {
  // SECURITY: exact allow-list plus known GitHub/npm subdomain suffixes.
  if (ALLOWED_HOSTS.has(hostname)) return true;
  if (hostname.endsWith('.githubusercontent.com')) return true;
  if (hostname.endsWith('.npmjs.org')) return true;
  return false;
}

function downloadToFile(url, dest, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    let parsed;
    try { parsed = new URL(url); } catch { return reject(new Error(`Invalid download URL: ${url}`)); }
    // SECURITY: HTTPS only.
    if (parsed.protocol !== 'https:') return reject(new Error(`Refusing non-HTTPS download: ${url}`));
    // SECURITY: host allow-list.
    if (!isAllowedDownloadHost(parsed.hostname)) return reject(new Error(`Refusing download from untrusted host: ${parsed.hostname}`));

    https.get(url, { headers: { 'User-Agent': 'DBlockbuster-build/1.0' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        if (redirectsLeft <= 0) { res.resume(); return reject(new Error(`Too many redirects for ${url}`)); }
        const loc = res.headers.location;
        if (!loc) { res.resume(); return reject(new Error(`Redirect missing location for ${url}`)); }
        res.resume();
        return resolve(downloadToFile(new URL(loc, url).toString(), dest, redirectsLeft - 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`Download failed (${res.statusCode}) for ${url}`)); }
      const file = fs.createWriteStream(dest);
      res.pipe(file);
      file.on('finish', () => file.close(resolve));
      file.on('error', (e) => { try { file.close(); } catch (_) {} fs.unlink(dest, () => reject(e)); });
    }).on('error', reject);
  });
}

async function downloadToFileWithRetry(url, dest, attempts = 3) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      await downloadToFile(url, dest);
      return;
    } catch (e) {
      lastErr = e;
      try { fs.unlinkSync(dest); } catch (_) {}
      if (i + 1 < attempts) log(`Download failed (attempt ${i + 1}/${attempts}): ${e.message}; retrying...`);
    }
  }
  throw lastErr;
}

function extractTarGz(archivePath, outDir) {
  mkdirp(outDir);
  // SECURITY: argument array, no shell. Uses system tar (Windows 10+/Linux/macOS).
  // --force-local prevents bsdtar from interpreting a Windows drive letter (C:) as
  // a remote host. It is accepted by bsdtar and harmless on platforms where it is
  // unknown (we fall back by retrying without it).
  const r = spawnSync('tar', ['--force-local', '-xzf', archivePath, '-C', outDir], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
  });
  if (r.status === 0) return;
  // Fallback for tar implementations that do not support --force-local.
  run('tar', ['-xzf', archivePath, '-C', outDir]);
}

function asarPack(unpackedDir, asarPath) {
  // SECURITY: argument array, no shell.
  run(process.execPath, [ASAR_CLI, 'pack', unpackedDir, asarPath]);
}

function asarExtract(asarPath, outDir) {
  rmrf(outDir);
  mkdirp(outDir);
  run(process.execPath, [ASAR_CLI, 'extract', asarPath, outDir]);
}

/**
 * Download the better-sqlite3 prebuild for a platform/arch and return its path.
 * SECURITY: URL built only from pinned versions and ABI mapping.
 */
async function fetchBetterSqlite3Node(platform, arch) {
  const name = `better-sqlite3-v${BETTER_SQLITE3_VERSION}-electron-v${ELECTRON_ABI}-${platform}-${arch}.tar.gz`;
  const url = `https://github.com/WiseLibs/better-sqlite3/releases/download/v${BETTER_SQLITE3_VERSION}/${name}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-bsql-'));
  const archive = path.join(tmp, name);
  log(`Downloading better-sqlite3 prebuild: ${name}`);
  await downloadToFileWithRetry(url, archive);
  extractTarGz(archive, tmp);
  const matches = walkFiles(tmp).filter((p) => path.basename(p) === 'better_sqlite3.node');
  if (matches.length === 0) throw new Error(`better_sqlite3.node not found in ${name}`);
  const pick = matches.find((p) => p.replace(/\\/g, '/').includes('build/Release/better_sqlite3.node')) || matches[0];
  const out = path.join(tmp, 'picked-better_sqlite3.node');
  fs.copyFileSync(pick, out);
  log(`Fetched better-sqlite3 for ${platform}-${arch}`);
  return { tmp, nodePath: out };
}

function nodeDatachannelPkgName(platform, arch) {
  if (platform === 'linux') return `@node-datachannel/linux-${arch}-gnu`;
  if (platform === 'darwin') return `@node-datachannel/darwin-${arch}`;
  if (platform === 'win32') return `@node-datachannel/win32-${arch}-msvc`;
  throw new Error(`Unsupported node-datachannel platform: ${platform}`);
}

/**
 * Download the node-datachannel platform package for a platform/arch.
 * SECURITY: npm tarball URL is constructed from pinned name/version.
 */
async function fetchNodeDatachannelPackage(platform, arch) {
  const pkgName = nodeDatachannelPkgName(platform, arch);
  const tarName = `${pkgName.split('/').pop()}-${NODE_DATACHANNEL_VERSION}.tgz`;
  const url = `https://registry.npmjs.org/${pkgName}/-/${tarName}`;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-ndc-'));
  const archive = path.join(tmp, tarName);
  log(`Downloading node-datachannel package: ${pkgName}@${NODE_DATACHANNEL_VERSION}`);
  await downloadToFileWithRetry(url, archive);
  extractTarGz(archive, tmp);
  const extracted = path.join(tmp, 'package');
  if (!exists(extracted)) throw new Error(`Unexpected tarball layout for ${pkgName} (missing package/)`);
  if (!exists(path.join(extracted, 'node_datachannel.node'))) {
    throw new Error(`node_datachannel.node missing in ${pkgName}@${NODE_DATACHANNEL_VERSION}`);
  }
  return { tmp, pkgName, packageDir: extracted };
}

/**
 * Replace native modules inside a packaged app.asar with the correct platform
 * binaries. Also patches app.asar.unpacked when present (some packagers unpack
 * .node files so the OS loader can read them).
 */
async function replaceNativeModulesInAsar(appAsar, platform, arch) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-patch-'));
  const workDir = path.join(tmp, 'app');
  try {
    log(`Patching native modules for ${platform}-${arch} in ${path.relative(ROOT, appAsar)}`);
    asarExtract(appAsar, workDir);

    // --- better-sqlite3 ---
    // SECURITY: only the pinned prebuild for the exact Electron ABI is used.
    const bsqlTarget = path.join(workDir, 'node_modules', 'better-sqlite3', 'build', 'Release');
    mkdirp(bsqlTarget);
    const bsql = await fetchBetterSqlite3Node(platform, arch);
    fs.copyFileSync(bsql.nodePath, path.join(bsqlTarget, 'better_sqlite3.node'));

    // --- node-datachannel ---
    // SECURITY: only the pinned platform package version from npm is used.
    const ndc = await fetchNodeDatachannelPackage(platform, arch);
    const ndcTarget = path.join(workDir, 'node_modules', ...ndc.pkgName.split('/'));
    rmrf(ndcTarget);
    mkdirp(path.dirname(ndcTarget));
    fs.cpSync(ndc.packageDir, ndcTarget, { recursive: true });

    // Remove host-platform node-datachannel packages from the target asar so the
    // wrong binary cannot be loaded by accident. Keep only the target platform.
    const ndcParent = path.join(workDir, 'node_modules', '@node-datachannel');
    if (exists(ndcParent)) {
      for (const entry of fs.readdirSync(ndcParent)) {
        const full = path.join(ndcParent, entry);
        if (full !== ndcTarget) {
          rmrf(full);
          log(`Removed non-target node-datachannel package from asar: ${entry}`);
        }
      }
    }

    // Repack asar.
    asarPack(workDir, `${appAsar}.tmp`);
    fs.copyFileSync(`${appAsar}.tmp`, appAsar);
    rmrf(`${appAsar}.tmp`);

    // Patch app.asar.unpacked when present.
    const unpackedRoot = `${appAsar}.unpacked`;
    if (exists(unpackedRoot)) {
      const unpackedBsql = path.join(unpackedRoot, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
      mkdirp(path.dirname(unpackedBsql));
      fs.copyFileSync(bsql.nodePath, unpackedBsql);
      log(`Patched unpacked better-sqlite3 for ${platform}-${arch}`);

      const unpackedNdc = path.join(unpackedRoot, 'node_modules', ...ndc.pkgName.split('/'));
      const unpackedNdcParent = path.join(unpackedRoot, 'node_modules', '@node-datachannel');
      if (exists(unpackedNdcParent)) {
        for (const entry of fs.readdirSync(unpackedNdcParent)) {
          const full = path.join(unpackedNdcParent, entry);
          if (full !== unpackedNdc) { rmrf(full); log(`Removed stale unpacked node-datachannel package: ${entry}`); }
        }
      }
      mkdirp(path.dirname(unpackedNdc));
      fs.cpSync(ndc.packageDir, unpackedNdc, { recursive: true });
      log(`Patched unpacked node-datachannel for ${platform}-${arch}`);
    }

    // Clean up temp download dirs after all copies are done.
    rmrf(bsql.tmp);
    rmrf(ndc.tmp);
    log(`Native modules replaced for ${platform}-${arch}`);
  } finally {
    rmrf(tmp);
  }
}


/**
 * Build Linux tar.gz using electron-builder on Windows, then patch the packaged
 * app.asar so it contains linux-x64 native binaries.
 */
async function buildLinux() {
  log('=== Building Linux tar.gz (patched with linux-x64 native modules) ===');
  // electron-builder creates dist/<name>-<version>.tar.gz (works on Windows;
  // AppImage would need Linux mksquashfs, tar.gz does not).
  runLocalCli('electron-builder', 'electron-builder', ['--linux', 'tar.gz', '--x64', '--publish', 'never']);

  const tarball = path.join(DIST, `${APP_NAME}-${APP_VERSION}.tar.gz`);
  if (!exists(tarball)) throw new Error(`Linux tar.gz not found: ${tarball}`);

  // Extract to temp, locate app.asar, patch, re-pack tar.gz.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dbb-linux-'));
  try {
    log('Extracting linux tar.gz for native-module patching...');
    extractTarGz(tarball, tmp);

    let appAsar = null;
    for (const entry of fs.readdirSync(tmp, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const cand = path.join(tmp, entry.name, 'resources', 'app.asar');
      if (exists(cand)) { appAsar = cand; break; }
    }
    if (!appAsar) appAsar = walkFiles(tmp).find((p) => p.endsWith(path.join('resources', 'app.asar')));
    if (!appAsar) throw new Error('Could not locate resources/app.asar inside linux tar.gz');

    await replaceNativeModulesInAsar(appAsar, 'linux', 'x64');

    log('Repacking linux tar.gz with patched app.asar...');
    rmrf(tarball);
    // SECURITY: write the repacked archive straight into dist/ (same volume as the
    // final path) instead of a temp path, then move it into place. Absolute
    // paths can confuse bsdtar (it treats C:\... as a remote host when a leading
    // drive letter is present); --force-local disables that interpretation.
    // The temp working directory lives on a different volume (EXDEV), so a rename
    // across temp/dist would fail.
    rmrf(tarball);
    const repacked = path.join(DIST, `${APP_NAME}-${APP_VERSION}-repacked.tar.gz`);
    const tarResult = spawnSync('tar', ['--force-local', '-czf', repacked, '-C', tmp, ...fs.readdirSync(tmp)], {
      cwd: ROOT,
      stdio: 'inherit',
      shell: false,
      windowsHide: true,
    });
    if (tarResult.status !== 0) {
      // Fallback without --force-local.
      run('tar', ['-czf', repacked, '-C', tmp, ...fs.readdirSync(tmp)]);
    }
    rmrf(tarball);
    fs.renameSync(repacked, tarball);
  } finally {
    rmrf(tmp);
  }
  log(`Linux build complete: ${tarball}`);
  return tarball;
}

/**
 * Build macOS .app/.zip using @electron/packager, then patch app.asar with
 * macOS x64 native binaries, and zip the .app (preserving symlinks).
 */
async function buildMac() {
  log('=== Building macOS .app/.zip (patched with darwin-x64 native modules) ===');

  // Clean previous packager output (both possible locations).
  const macPackageDirs = [
    path.join(DIST, `${APP_NAME}-darwin-x64`),
    path.join(DIST, 'mac'),
  ];
  for (const p of macPackageDirs) rmrf(p);

  // electron-packager downloads the macOS x64 Electron binary and assembles
  // the .app bundle. Native modules are the host's; we patch them below.
  // SECURITY: argument array, no shell.
  runLocalCli('@electron/packager', 'electron-packager', [

    '--platform=darwin',
    '--arch=x64',
    `--out=${DIST}`,
    '--overwrite',
    `--electron-version=${ELECTRON_VERSION}`,
    '.',
  ]);

  // Locate the packaged directory produced by @electron/packager.
  let actualPackagedDir = path.join(DIST, `${APP_NAME}-darwin-x64`);
  if (!exists(actualPackagedDir)) {
    const candidates = fs.readdirSync(DIST, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.includes('darwin') && d.name.includes('x64'))
      .map((d) => path.join(DIST, d.name));
    if (candidates.length === 0) throw new Error('macOS packaged directory not found after @electron/packager run');
    actualPackagedDir = candidates[0];
  }

  const appBundles = fs.readdirSync(actualPackagedDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name.endsWith('.app'))
    .map((d) => path.join(actualPackagedDir, d.name));
  if (appBundles.length === 0) throw new Error(`macOS .app bundle not found in ${actualPackagedDir}`);
  const appBundle = appBundles[0];

  const resourcesDir = path.join(appBundle, 'Contents', 'Resources');
  const appAsar = path.join(resourcesDir, 'app.asar');
  if (!exists(appAsar)) throw new Error(`app.asar not found in macOS bundle: ${appAsar}`);

  await replaceNativeModulesInAsar(appAsar, 'darwin', 'x64');

  // Zip the .app, preserving symlinks (macOS frameworks rely on them).
  // Windows 10+ bsdtar creates zip archives and preserves symlinks.
  // --force-local prevents bsdtar treating a Windows drive letter (A:) as a
  // remote host when the archive path starts with a drive letter.
  const zipPath = path.join(DIST, `${APP_NAME}-${APP_VERSION}-mac-x64.zip`);
  rmrf(zipPath);
  const zipResult = spawnSync('tar', ['--force-local', '-a', '-c', '-f', zipPath, '-C', actualPackagedDir, path.basename(appBundle)], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
  });
  if (zipResult.status !== 0) {
    // Fallback without --force-local.
    run('tar', ['-a', '-c', '-f', zipPath, '-C', actualPackagedDir, path.basename(appBundle)]);
  }

  log(`macOS build complete: ${zipPath}`);
  return zipPath;
}

/**
 * Build Windows NSIS installer + zip using electron-builder on Windows.
 */
function buildWindows() {
  log('=== Building Windows NSIS installer + zip ===');
  runLocalCli('electron-builder', 'electron-builder', ['--win', 'nsis', 'zip', '--x64', '--publish', 'never']);
  const installer = path.join(DIST, `${APP_NAME} Setup ${APP_VERSION}.exe`);
  if (!exists(installer)) throw new Error(`Windows installer not found: ${installer}`);
  log(`Windows build complete: ${installer}`);
  return installer;
}

/**
 * Snapshot the host platform's native binaries so cross-platform builds can
 * restore them afterwards (electron-builder may download target prebuilds into
 * node_modules, which would leave the host unable to load its own natives).
 * SECURITY: only platform-matching files are stored; nothing else is touched.
 */
function snapshotHostNativeModules() {
  const saved = [];
  const bs = path.join(ROOT, 'node_modules', 'better-sqlite3', 'build', 'Release', 'better_sqlite3.node');
  if (exists(bs)) {
    saved.push({ type: 'file', from: bs, backup: bs + '.host-backup' });
    fs.copyFileSync(bs, bs + '.host-backup');
  }
  const ndcDir = path.join(ROOT, 'node_modules', '@node-datachannel');
  if (exists(ndcDir)) {
    for (const entry of fs.readdirSync(ndcDir)) {
      const full = path.join(ndcDir, entry);
      if (exists(path.join(full, 'node_datachannel.node'))) {
        const backup = full + '.host-backup';
        fs.cpSync(full, backup, { recursive: true });
        saved.push({ type: 'dir', from: full, backup });
      }
    }
  }
  return saved;
}

/**
 * Restore host native binaries from backups. Idempotent and safe if backups are
 * missing (e.g. build failed before creating them).
 */
function restoreHostNativeModules(saved) {
  for (const s of saved) {
    try {
      if (s.type === 'file') {
        fs.copyFileSync(s.backup, s.from);
        rmrf(s.backup);
      } else {
        rmrf(s.from);
        fs.cpSync(s.backup, s.from, { recursive: true });
        rmrf(s.backup);
      }
      log(`Restored host native module: ${path.relative(ROOT, s.from)}`);
    } catch (e) {
      log(`WARNING: could not restore ${path.relative(ROOT, s.from)}: ${e.message}`);
    }
  }
}

async function main() {
  const args = process.argv.slice(2);
  const release = args.includes('--release');
  const platforms = args.filter((a) => ['win', 'linux', 'mac'].includes(a));
  if (platforms.length === 0) platforms.push('win', 'linux', 'mac');
  const unknown = args.filter((a) => !['win', 'linux', 'mac', '--release'].includes(a));
  if (unknown.length > 0) throw new Error(`Unknown argument(s): ${unknown.join(', ')}`);

  if (process.platform !== 'win32') {
    log('NOTE: intended for Windows hosts. Running on: ' + process.platform);
  }

  log(`DBlockbuster multi-OS build (Electron ${ELECTRON_VERSION}, better-sqlite3 ${BETTER_SQLITE3_VERSION}, node-datachannel ${NODE_DATACHANNEL_VERSION})`);
  log(`Host platform: ${process.platform}/${process.arch}`);

  if (platforms.includes('win')) buildWindows();
  // Cross-host packaging can overwrite host native modules (electron-builder
  // downloads the target better-sqlite3 prebuild into node_modules). Snapshot the
  // host's native binaries so we can restore them after building.
  const hostRestore = snapshotHostNativeModules();
  try {
    if (platforms.includes('linux')) {
      // Native Linux host can build directly with electron-builder; non-Linux hosts
      // (Windows) build a tar.gz and then patch in linux-x64 native binaries.
      if (process.platform === 'linux') {
        log('=== Building Linux tar.gz (native host) ===');
        runLocalCli('electron-builder', 'electron-builder', ['--linux', 'tar.gz', '--x64', '--publish', 'never']);
      } else {
        await buildLinux();
      }
    }
    if (platforms.includes('mac')) {
      // Native macOS host should use electron-builder (DMG/zip/signing hooks).
      // Windows cannot run macOS electron-builder targets, so we package a .app
      // with @electron/packager and patch macOS native binaries in.
      if (process.platform === 'darwin') {
        log('=== Building macOS (native host) ===');
        runLocalCli('electron-builder', 'electron-builder', ['--mac', 'dmg', 'zip', '--x64', '--publish', 'never']);
      } else {
        await buildMac();
      }
    }
  } finally {
    restoreHostNativeModules(hostRestore);
  }

  if (release) {
    // SECURITY: --publish never is used per-platform above; this marker only
    // documents the release-mode intent. Publishing is handled by the GitHub
    // Actions workflow (release.yml) using GITHUB_TOKEN, never local creds.
    log('Release mode: artifacts are ready; publishing is performed by the release workflow.');
  }

  log('Done. Artifacts are in: ' + DIST);
}

main().catch((err) => {
  console.error('[dist] ERROR:', err && err.stack ? err.stack : err);
  process.exit(1);
});
