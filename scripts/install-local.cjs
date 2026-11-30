const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync, spawnSync } = require('node:child_process');
const { releaseConfig } = require('./prepare-release-config.cjs');

const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const appName = `${pkg.productName}.app`;
const applications = path.join(os.homedir(), 'Applications');
const target = path.join(applications, appName);

function plist(bundle, key) {
  return execFileSync('/usr/libexec/PlistBuddy', ['-c', `Print :${key}`, path.join(bundle, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
}

function existingInstall(appId) {
  const info = fs.lstatSync(target, { throwIfNoEntry: false });
  if (!info) return false;
  if (!info.isDirectory() || plist(target, 'CFBundleIdentifier') !== appId) {
    throw new Error(`Cannot replace an unrelated item at ${target}.`);
  }
  const executable = path.join(target, 'Contents', 'MacOS', plist(target, 'CFBundleExecutable'));
  const processes = execFileSync('/bin/ps', ['-axo', 'command='], { encoding: 'utf8' }).split('\n');
  if (processes.some(command => command === executable || command.startsWith(`${executable} `))) {
    throw new Error(`Quit the installed ${pkg.productName} before replacing it.`);
  }
  return true;
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${path.basename(command)} failed (${result.signal || result.status}).`);
}

function install(source, appId) {
  fs.mkdirSync(applications, { recursive: true });
  const stage = fs.mkdtempSync(path.join(applications, '.clipcraft-install-'));
  const candidate = path.join(stage, appName);
  const backup = path.join(stage, `previous-${appName}`);
  let retainBackup = false;
  try {
    run('/usr/bin/ditto', [source, candidate]);
    if (existingInstall(appId)) fs.renameSync(target, backup);
    try {
      fs.renameSync(candidate, target);
    } catch (error) {
      if (fs.existsSync(backup)) {
        try { fs.renameSync(backup, target); }
        catch { retainBackup = true; throw new Error(`Installation failed. The previous app is at ${backup}.`, { cause: error }); }
      }
      throw error;
    }
  } finally {
    if (!retainBackup) fs.rmSync(stage, { recursive: true, force: true });
  }
}

function main(args) {
  if (args.length && !(args.length === 1 && args[0] === '--open')) {
    throw new Error('Usage: npm run install:local [-- --open]');
  }
  if (process.platform !== 'darwin' || !['arm64', 'x64'].includes(process.arch)) {
    throw new Error('Local installation is supported on macOS with an arm64 or x64 Node.js installation.');
  }
  const config = releaseConfig();
  existingInstall(config.appId);
  const release = path.join(root, 'release');
  fs.mkdirSync(release, { recursive: true });
  const lock = path.join(os.tmpdir(), 'clipcraft-local-install.lock');
  const acquired = spawnSync('/usr/bin/shlock', ['-p', String(process.pid), '-f', lock], { stdio: 'ignore' });
  if (acquired.error) throw acquired.error;
  if (acquired.status !== 0) throw new Error('Another ClipCraft local install is already running.');
  let work;
  try {
    work = fs.mkdtempSync(path.join(release, '.local-install-'));
    config.directories.output = path.join(work, 'output');
    config.electronDist = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
    config.mac = { ...config.mac, identity: '-', notarize: false };
    const configFile = path.join(work, 'electron-builder.json');
    fs.writeFileSync(configFile, JSON.stringify(config));
    run('npm', ['run', 'build']);
    run(process.execPath, [require.resolve('electron-builder/cli.js'), '--mac', '--dir', `--${process.arch}`, '--config', configFile, '--publish', 'never'], {
      env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    });
    const appFolder = fs.readdirSync(config.directories.output, { withFileTypes: true })
      .filter(item => item.isDirectory())
      .map(item => path.join(config.directories.output, item.name, appName))
      .find(bundle => fs.existsSync(path.join(bundle, 'Contents', 'Resources', 'app.asar')));
    if (!appFolder || plist(appFolder, 'CFBundleIdentifier') !== config.appId || plist(appFolder, 'CFBundleShortVersionString') !== pkg.version) {
      throw new Error('The expected packaged ClipCraft app was not built.');
    }
    install(appFolder, config.appId);
    console.log(`Installed ${pkg.productName} ${pkg.version} at ${target}`);
    if (args.includes('--open')) run('/usr/bin/open', ['-a', target]);
  } finally {
    try { if (work) fs.rmSync(work, { recursive: true, force: true }); }
    finally { fs.rmSync(lock, { force: true }); }
  }
}

try { main(process.argv.slice(2)); }
catch (error) { console.error(`Local install failed: ${error.message}`); process.exitCode = 1; }
