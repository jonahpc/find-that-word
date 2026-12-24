const { app, BrowserWindow, ipcMain, shell, session, systemPreferences, clipboard } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const { spawn, execFileSync } = require('node:child_process');

const DEFAULT_MODEL = 'gemma3:4b';
const GITHUB_REPO = 'jonahpc/find-that-word';
const OTA_RAW_BASE = `https://raw.githubusercontent.com/${GITHUB_REPO}/main`;
const KOKORO_MODEL_URL = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx';
const KOKORO_VOICES_URL = 'https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin';

let mainWindow = null;
let serverProc = null;
let ollamaProc = null;
let logFilePath = '';

function initLogger() {
  const logsDir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  logFilePath = path.join(logsDir, 'app.log');
  // Keep log file from growing endlessly across restarts
  try {
    if (fs.existsSync(logFilePath) && fs.statSync(logFilePath).size > 512 * 1024) {
      fs.writeFileSync(logFilePath, '', 'utf8');
    }
  } catch { /* ignore */ }
  logLine('info', `=== Find That Word v${app.getVersion()} starting ===`);
  logLine('info', `OS: ${process.platform} ${os.release()} | Arch: ${process.arch} | Packaged: ${app.isPackaged}`);
  logLine('info', `ExecPath: ${process.execPath}`);
  logLine('info', `UserData: ${app.getPath('userData')}`);
}

function logLine(level, message) {
  const line = `[${new Date().toISOString()}] [main:${level}] ${message}`;
  if (level === 'error') console.error(line);
  else console.log(line);
  if (logFilePath) {
    try {
      fs.appendFileSync(logFilePath, `${line}\n`, 'utf8');
    } catch { /* ignore */ }
  }
}

function readFullLog() {
  if (!logFilePath || !fs.existsSync(logFilePath)) return '(No logs recorded yet)';
  try {
    return fs.readFileSync(logFilePath, 'utf8').slice(-30000);
  } catch (err) {
    return `Could not read log file: ${err.message}`;
  }
}

function getFreePort(preferredPort) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => {
      const srv2 = net.createServer();
      srv2.listen(0, '127.0.0.1', () => {
        const port = srv2.address().port;
        srv2.close(() => resolve(port));
      });
    });
    srv.listen(preferredPort, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

function getBackendDir() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'app-backend');
  }
  return path.resolve(__dirname, '..');
}

function getDataDir() {
  if (!app.isPackaged) {
    const devDir = path.resolve(__dirname, '..');
    if (fs.existsSync(path.join(devDir, '.venv'))) return devDir;
  }
  const dir = path.join(app.getPath('userData'), 'local-ai');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function sendStatus(payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('setup-status', payload);
  }
}

function findExecutable(candidates) {
  for (const cand of candidates) {
    if (!cand) continue;
    if (path.isAbsolute(cand) && fs.existsSync(cand)) return cand;
    try {
      const cmd = process.platform === 'win32' ? 'where' : 'which';
      const out = execFileSync(cmd, [cand], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      if (out) return out.split(/\r?\n/)[0].trim();
    } catch { /* keep trying */ }
  }
  return null;
}

function findOllamaBin() {
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || '';
    return findExecutable([path.join(localApp, 'Programs', 'Ollama', 'ollama.exe'), 'ollama.exe', 'ollama']);
  }
  return findExecutable([
    '/opt/homebrew/bin/ollama',
    '/usr/local/bin/ollama',
    '/Applications/Ollama.app/Contents/Resources/ollama',
    'ollama',
  ]);
}

function runProcess(bin, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, {
      stdio: ['ignore', 'pipe', 'pipe'],
      ...opts,
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => {
      const text = d.toString();
      stdout += text;
      opts.onOutput?.(text);
    });
    child.stderr?.on('data', (d) => {
      const text = d.toString();
      stderr += text;
      opts.onOutput?.(text);
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(stderr.slice(-400) || stdout.slice(-400) || `Exited with code ${code}`));
    });
  });
}

async function isOllamaReachable() {
  try {
    const res = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function ensureOllamaReady() {
  sendStatus({ title: 'Starting private AI...', step: 'Checking Ollama...', percent: 15 });

  let tags = await isOllamaReachable();
  const ollamaBin = findOllamaBin();
  logLine('info', `Ollama check: reachable=${Boolean(tags)}, bin=${ollamaBin || '(not found)'}`);

  if (!tags) {
    if (!ollamaBin) {
      sendStatus({
        title: 'One quick download',
        desc: 'Find That Word uses the free Ollama app to keep everything 100% private on your computer. Click below to install it once, then press Continue.',
        needsOllama: true,
      });
      return false;
    }

    sendStatus({ step: 'Starting local AI engine...', percent: 22 });
    ollamaProc = spawn(ollamaBin, ['serve'], { stdio: 'ignore', detached: false });
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 400));
      tags = await isOllamaReachable();
      if (tags) break;
    }
    if (!tags) {
      logLine('error', 'Ollama failed to respond on 127.0.0.1:11434 after starting serve.');
      sendStatus({
        title: 'Could not start Ollama',
        desc: 'Please open the Ollama app once, then click Try Again.',
        error: true,
      });
      return false;
    }
  }

  const installedModels = (tags.models || []).map((m) => m.name);
  logLine('info', `Installed Ollama models: ${installedModels.join(', ') || '(none)'}`);
  const hasModel = installedModels.some((m) => m === DEFAULT_MODEL || m.startsWith('gemma3'));

  if (!hasModel && ollamaBin) {
    logLine('info', `Pulling Ollama model ${DEFAULT_MODEL}...`);
    sendStatus({
      title: 'Downloading offline brain',
      desc: 'One-time download (~2.5 GB). After this, it works 100% offline forever.',
      step: `Downloading ${DEFAULT_MODEL}...`,
      percent: 35,
    });
    await runProcess(ollamaBin, ['pull', DEFAULT_MODEL], {
      onOutput: (txt) => {
        const match = txt.match(/(\d{1,3})%/);
        if (match) {
          const pct = Number(match[1]);
          sendStatus({ step: `Downloading offline brain (${pct}%)...`, percent: 35 + Math.round(pct * 0.35) });
        }
      },
    });
    logLine('info', `Finished pulling ${DEFAULT_MODEL}.`);
  }

  return true;
}

async function downloadFile(url, destPath, label, basePct, spanPct) {
  logLine('info', `Downloading ${url} -> ${destPath}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}) for ${url}`);
  const total = Number(res.headers.get('content-length') || 0);
  const tmpPath = `${destPath}.part`;
  const writer = fs.createWriteStream(tmpPath);
  let loaded = 0;
  for await (const chunk of res.body) {
    writer.write(chunk);
    loaded += chunk.length;
    if (total > 0) {
      const pct = Math.round((loaded / total) * 100);
      sendStatus({ step: `${label} (${pct}%)...`, percent: basePct + Math.round((pct / 100) * spanPct) });
    }
  }
  await new Promise((resolve, reject) => {
    writer.end();
    writer.on('finish', resolve);
    writer.on('error', reject);
  });
  fs.renameSync(tmpPath, destPath);
  logLine('info', `Downloaded ${destPath} (${loaded} bytes)`);
}

function getUvDownloadInfo() {
  if (process.platform === 'win32') {
    return {
      url: 'https://github.com/astral-sh/uv/releases/latest/download/uv-x86_64-pc-windows-msvc.zip',
      archiveName: 'uv.zip',
      binRelPath: 'uv.exe',
      isZip: true,
    };
  }
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const dirName = `uv-${arch}-apple-darwin`;
  return {
    url: `https://github.com/astral-sh/uv/releases/latest/download/${dirName}.tar.gz`,
    archiveName: `${dirName}.tar.gz`,
    binRelPath: path.join(dirName, 'uv'),
    isZip: false,
  };
}

async function ensureUvBinary(dataDir) {
  const binDir = path.join(dataDir, 'bin');
  const targetBin = path.join(binDir, process.platform === 'win32' ? 'uv.exe' : 'uv');
  if (fs.existsSync(targetBin)) return targetBin;

  fs.mkdirSync(binDir, { recursive: true });
  const info = getUvDownloadInfo();
  const archivePath = path.join(binDir, info.archiveName);

  await downloadFile(info.url, archivePath, 'Preparing voice installer', 71, 4);

  if (info.isZip) {
    await runProcess('tar', ['-xf', archivePath, '-C', binDir]);
    const extracted = path.join(binDir, info.binRelPath);
    if (extracted !== targetBin && fs.existsSync(extracted)) fs.renameSync(extracted, targetBin);
  } else {
    await runProcess('tar', ['-xzf', archivePath, '-C', binDir]);
    const extracted = path.join(binDir, info.binRelPath);
    if (fs.existsSync(extracted)) fs.renameSync(extracted, targetBin);
    fs.chmodSync(targetBin, 0o755);
    fs.rmSync(path.dirname(extracted), { recursive: true, force: true });
  }
  fs.rmSync(archivePath, { force: true });
  return targetBin;
}

async function checkBundledPython(backendDir) {
  const bundledRoot = path.join(backendDir, 'bundled-python');
  const bundledHome = path.join(bundledRoot, 'python');
  const bundledPython = process.platform === 'win32'
    ? path.join(bundledHome, 'python.exe')
    : path.join(bundledHome, 'bin', 'python3');
  const bundledSitePackages = path.join(bundledRoot, 'site-packages');

  logLine('info', `Checking bundled Python at: ${bundledPython} (exists=${fs.existsSync(bundledPython)}, siteExists=${fs.existsSync(bundledSitePackages)})`);
  if (!fs.existsSync(bundledPython) || !fs.existsSync(bundledSitePackages)) {
    return null;
  }
  try {
    const out = await runProcess(
      bundledPython,
      ['-c', 'import sys, faster_whisper, kokoro_onnx, soundfile, av; print(sys.executable, faster_whisper.__file__)'],
      {
        env: {
          ...process.env,
          PYTHONHOME: bundledHome,
          PYTHONPATH: bundledSitePackages,
          PYTHONNOUSERSITE: '1',
          PYTHONDONTWRITEBYTECODE: '1',
        },
      }
    );
    logLine('info', `Bundled Python verified OK: ${out.stdout.trim()}`);
    return { bin: bundledPython, home: bundledHome, path: bundledSitePackages };
  } catch (err) {
    logLine('error', `Bundled Python health check FAILED: ${err.message}`);
    return null;
  }
}

async function checkVenvPython(venvPython) {
  if (!fs.existsSync(venvPython)) return null;
  try {
    const out = await runProcess(venvPython, ['-c', 'import sys, faster_whisper, kokoro_onnx, soundfile, av; print(sys.executable)']);
    logLine('info', `Venv Python verified OK: ${out.stdout.trim()}`);
    return { bin: venvPython, home: '', path: '' };
  } catch (err) {
    logLine('error', `Venv Python health check FAILED (${venvPython}): ${err.message}`);
    return null;
  }
}

async function ensureLocalVoiceReady(backendDir, dataDir) {
  const modelsDir = path.join(dataDir, 'models');
  const kokoroModel = path.join(modelsDir, 'kokoro-v1.0.onnx');
  const kokoroVoices = path.join(modelsDir, 'voices-v1.0.bin');

  // 1. Check bundled Python first
  let verifiedPy = await checkBundledPython(backendDir);

  // 2. Fallback: check or create self-contained Python 3.12 venv via uv
  if (!verifiedPy) {
    const venvDir = path.join(dataDir, '.venv');
    const venvPython = process.platform === 'win32'
      ? path.join(venvDir, 'Scripts', 'python.exe')
      : path.join(venvDir, 'bin', 'python');

    verifiedPy = await checkVenvPython(venvPython);
    if (!verifiedPy) {
      logLine('info', 'Setting up fallback self-contained Python 3.12 via uv...');
      if (fs.existsSync(venvDir)) fs.rmSync(venvDir, { recursive: true, force: true });

      const uvBin = await ensureUvBinary(dataDir);
      const uvEnv = {
        ...process.env,
        UV_PYTHON_PREFERENCE: 'only-managed',
        UV_PYTHON_INSTALL_DIR: path.join(dataDir, 'python-runtime'),
        UV_CACHE_DIR: path.join(dataDir, 'uv-cache'),
      };

      sendStatus({
        title: 'Setting up offline voice',
        desc: 'One-time setup so listening and speaking work 100% privately offline.',
        step: 'Installing self-contained Python 3.12...',
        percent: 76,
      });
      await runProcess(uvBin, ['venv', '--python', '3.12', '--clear', venvDir], { env: uvEnv });

      sendStatus({ step: 'Installing offline Whisper & Kokoro voice...', percent: 80 });
      await runProcess(
        uvBin,
        ['pip', 'install', '--python', venvPython, 'faster-whisper==1.2.1', 'kokoro-onnx==0.6.1', 'soundfile==0.14.0'],
        { env: uvEnv }
      );

      verifiedPy = await checkVenvPython(venvPython);
      if (!verifiedPy) {
        throw new Error('Offline voice packages failed verification after install. Click Copy Logs to inspect.');
      }
    }
  }

  fs.mkdirSync(modelsDir, { recursive: true });
  if (!fs.existsSync(kokoroModel)) {
    await downloadFile(KOKORO_MODEL_URL, kokoroModel, 'Downloading natural voice', 86, 8);
  }
  if (!fs.existsSync(kokoroVoices)) {
    await downloadFile(KOKORO_VOICES_URL, kokoroVoices, 'Downloading voice styles', 94, 3);
  }

  return verifiedPy;
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}

async function checkAndApplyOtaUpdate(bundledBackendDir) {
  const otaDir = path.join(app.getPath('userData'), 'ota-backend');
  const otaMetaPath = path.join(otaDir, 'ota-manifest.json');
  const bundledVersion = app.getVersion();

  let activeDir = bundledBackendDir;
  let activeVersion = bundledVersion;

  // Use previously downloaded OTA files only if newer than the installed .app version
  if (fs.existsSync(otaMetaPath) && fs.existsSync(path.join(otaDir, 'server.js'))) {
    try {
      const localMeta = JSON.parse(fs.readFileSync(otaMetaPath, 'utf8'));
      if (compareSemver(localMeta.version, bundledVersion) > 0) {
        activeDir = otaDir;
        activeVersion = localMeta.version;
      }
    } catch { /* ignore corrupt meta */ }
  }

  // Quietly check GitHub for newer UI/server files (3.5s timeout so offline stays instant!)
  // Cache-buster query param bypasses GitHub Raw CDN's 5-minute edge cache.
  const bust = Date.now();
  try {
    sendStatus({ step: 'Checking for updates...', percent: 10 });
    const res = await fetch(`${OTA_RAW_BASE}/ota-manifest.json?t=${bust}`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) {
      logLine('info', `OTA check skipped (HTTP ${res.status})`);
      return { backendDir: activeDir, activeVersion };
    }
    const remote = await res.json();
    if (!remote?.version || !Array.isArray(remote.files)) {
      return { backendDir: activeDir, activeVersion };
    }
    if (compareSemver(remote.version, activeVersion) <= 0) {
      logLine('info', `Already up to date (v${activeVersion})`);
      return { backendDir: activeDir, activeVersion };
    }

    logLine('info', `Downloading OTA update v${activeVersion} -> v${remote.version}...`);
    sendStatus({ step: `Updating to v${remote.version}...`, percent: 12 });

    const stagingDir = path.join(app.getPath('userData'), 'ota-staging');
    fs.rmSync(stagingDir, { recursive: true, force: true });
    fs.mkdirSync(stagingDir, { recursive: true });

    for (const relPath of remote.files) {
      if (relPath.includes('..') || path.isAbsolute(relPath)) continue;
      const fileRes = await fetch(`${OTA_RAW_BASE}/${relPath}?v=${encodeURIComponent(remote.version)}&t=${bust}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      if (!fileRes.ok) throw new Error(`Failed fetching ${relPath} (${fileRes.status})`);
      const buf = Buffer.from(await fileRes.arrayBuffer());
      const dest = path.join(stagingDir, relPath);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, buf);
    }

    fs.writeFileSync(path.join(stagingDir, 'ota-manifest.json'), JSON.stringify(remote, null, 2));
    fs.rmSync(otaDir, { recursive: true, force: true });
    fs.renameSync(stagingDir, otaDir);
    logLine('info', `OTA update applied successfully: v${remote.version}`);
    return { backendDir: otaDir, activeVersion: remote.version };
  } catch (err) {
    logLine('info', `OTA check skipped (offline or unavailable): ${err.message}`);
    return { backendDir: activeDir, activeVersion };
  }
}

async function startBackendServer(backendDir, dataDir, verifiedPy, activeVersion) {
  sendStatus({ step: 'Opening Find That Word...', percent: 97 });

  const appPort = await getFreePort(3456);
  const audioPort = await getFreePort(appPort + 1);
  const serverScript = path.join(backendDir, 'server.js');
  logLine('info', `Starting backend server: version=${activeVersion}, dir=${backendDir}, port=${appPort}, audioPort=${audioPort}, python=${verifiedPy.bin}`);

  serverProc = spawn(process.execPath, [serverScript], {
    cwd: backendDir,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      APP_VERSION: activeVersion || app.getVersion(),
      GITHUB_REPO,
      APP_LOG_FILE: logFilePath,
      PORT: String(appPort),
      AUDIO_URL: `http://127.0.0.1:${audioPort}`,
      APP_DATA_DIR: dataDir,
      AI_PROVIDER: 'local',
      VERIFIED_PYTHON_BIN: verifiedPy.bin,
      VERIFIED_PYTHON_HOME: verifiedPy.home || '',
      VERIFIED_PYTHON_PATH: verifiedPy.path || '',
    },
  });

  serverProc.stdout?.on('data', (d) => {
    for (const ln of d.toString().split(/\r?\n/).filter(Boolean)) logLine('backend', ln);
  });
  serverProc.stderr?.on('data', (d) => {
    for (const ln of d.toString().split(/\r?\n/).filter(Boolean)) logLine('error', `[backend] ${ln}`);
  });
  serverProc.on('exit', (code, sig) => {
    logLine('info', `server.js exited (code=${code}, sig=${sig})`);
  });

  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 250));
    try {
      const res = await fetch(`http://127.0.0.1:${appPort}/api/status`, { signal: AbortSignal.timeout(500) });
      if (res.ok) return appPort;
    } catch { /* waiting */ }
  }
  logLine('error', `Backend server did not respond on 127.0.0.1:${appPort}/api/status within 15s.`);
  return null;
}

async function bootApp() {
  const bundledBackendDir = getBackendDir();
  const dataDir = getDataDir();
  logLine('info', `bootApp: bundledBackendDir=${bundledBackendDir}, dataDir=${dataDir}`);

  try {
    // Check GitHub for automatic lightweight UI/server updates (Mac free OTA)
    const { backendDir, activeVersion } = app.isPackaged
      ? await checkAndApplyOtaUpdate(bundledBackendDir)
      : { backendDir: bundledBackendDir, activeVersion: app.getVersion() };

    const ollamaOk = await ensureOllamaReady();
    if (!ollamaOk) return;

    // Always verify bundled Python inside the .app bundle!
    const verifiedPy = await ensureLocalVoiceReady(bundledBackendDir, dataDir);
    let activePort = await startBackendServer(backendDir, dataDir, verifiedPy, activeVersion);

    // Self-healing fallback: if an OTA update ever failed to start, fall back cleanly to bundled backend
    if (!activePort && backendDir !== bundledBackendDir) {
      logLine('error', 'OTA backend failed to boot; falling back to bundled app backend.');
      if (serverProc && !serverProc.killed) serverProc.kill('SIGTERM');
      activePort = await startBackendServer(bundledBackendDir, dataDir, verifiedPy, app.getVersion());
    }

    if (!activePort) {
      sendStatus({
        title: 'Could not start local server',
        desc: 'Please copy the debug logs so we can see what happened.',
        error: true,
      });
      return;
    }

    if (mainWindow && !mainWindow.isDestroyed()) {
      await mainWindow.loadURL(`http://127.0.0.1:${activePort}/`);
    }
  } catch (err) {
    logLine('error', `bootApp failed: ${err.stack || err.message}`);
    sendStatus({
      title: 'Setup ran into a hiccup',
      desc: err.message || 'Please check your internet connection and try again.',
      error: true,
    });
  }
}

async function createWindow() {
  initLogger();

  if (process.platform === 'darwin') {
    await systemPreferences.askForMediaAccess('microphone').catch(() => {});
  }

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media' || permission === 'audioCapture') {
      return callback(true);
    }
    callback(false);
  });

  mainWindow = new BrowserWindow({
    width: 460,
    height: 780,
    minWidth: 360,
    minHeight: 600,
    backgroundColor: '#FAF7F2',
    title: 'Find That Word',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  await mainWindow.loadFile(path.join(__dirname, 'setup.html'));
  bootApp();
}

ipcMain.handle('setup-retry', () => bootApp());
ipcMain.handle('open-external', (_e, url) => shell.openExternal(url));
ipcMain.handle('copy-logs', () => {
  const text = readFullLog();
  clipboard.writeText(text);
  return { ok: true, length: text.length };
});
ipcMain.handle('open-logs-folder', () => {
  if (logFilePath) shell.showItemInFolder(logFilePath);
});

function shutdownProcesses() {
  if (serverProc && !serverProc.killed) {
    serverProc.kill('SIGTERM');
    serverProc = null;
  }
  if (ollamaProc && !ollamaProc.killed) {
    ollamaProc.kill('SIGTERM');
    ollamaProc = null;
  }
}

app.whenReady().then(createWindow);
app.on('before-quit', shutdownProcesses);
app.on('window-all-closed', () => {
  shutdownProcesses();
  app.quit();
});
