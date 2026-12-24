#!/usr/bin/env node
/**
 * Builds self-contained, relocatable Python 3.12 + faster-whisper + kokoro-onnx + soundfile
 * directories for electron-builder extraResources (zero system Python needed on recipient devices).
 *
 * Usage:
 *   node scripts/prepare-bundled-python.mjs [mac-arm64] [mac-x64] [win-x64]
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DESKTOP_DIR = path.resolve(__dirname, '..');
const ROOT_DIR = path.resolve(DESKTOP_DIR, '..');
const REQ_FILE = path.join(ROOT_DIR, 'requirements.txt');
const TOOL_DIR = path.join(DESKTOP_DIR, '.bundle-tools');

const TARGETS = {
  'mac-arm64': {
    pythonRequest: 'cpython-3.12-macos-aarch64-none',
    pipPlatform: 'aarch64-apple-darwin',
    pythonBinRel: path.join('bin', 'python3'),
  },
  'mac-x64': {
    pythonRequest: 'cpython-3.12-macos-x86_64-none',
    pipPlatform: 'x86_64-apple-darwin',
    pythonBinRel: path.join('bin', 'python3'),
  },
  'win-x64': {
    pythonRequest: 'cpython-3.12-windows-x86_64-none',
    pipPlatform: 'x86_64-pc-windows-msvc',
    pythonBinRel: 'python.exe',
  },
};

function run(bin, args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: 'inherit', env });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${bin} exited with ${code}`))));
  });
}

async function ensureUv() {
  const binDir = path.join(TOOL_DIR, 'bin');
  const uvPath = path.join(binDir, process.platform === 'win32' ? 'uv.exe' : 'uv');
  if (fs.existsSync(uvPath)) return uvPath;

  fs.mkdirSync(binDir, { recursive: true });
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
  const dirName = `uv-${arch}-apple-darwin`;
  const url = `https://github.com/astral-sh/uv/releases/latest/download/${dirName}.tar.gz`;
  const archive = path.join(binDir, `${dirName}.tar.gz`);

  console.log(`[bundle] Downloading uv from ${url}...`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed downloading uv (${res.status})`);
  fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
  await run('tar', ['-xzf', archive, '-C', binDir]);
  fs.renameSync(path.join(binDir, dirName, 'uv'), uvPath);
  fs.chmodSync(uvPath, 0o755);
  fs.rmSync(path.join(binDir, dirName), { recursive: true, force: true });
  fs.rmSync(archive, { force: true });
  return uvPath;
}

async function buildTarget(uvBin, targetName) {
  const cfg = TARGETS[targetName];
  if (!cfg) throw new Error(`Unknown target: ${targetName}`);

  const outDir = path.join(DESKTOP_DIR, `bundled-python-${targetName}`);
  const pyInstallDir = path.join(TOOL_DIR, `py-${targetName}`);
  const pyOutDir = path.join(outDir, 'python');
  const siteOutDir = path.join(outDir, 'site-packages');

  console.log(`\n[bundle] === Building ${targetName} ===`);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.rmSync(pyInstallDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(pyInstallDir, { recursive: true });

  const uvEnv = {
    ...process.env,
    UV_PYTHON_PREFERENCE: 'only-managed',
    UV_PYTHON_INSTALL_DIR: pyInstallDir,
    UV_CACHE_DIR: path.join(TOOL_DIR, 'uv-cache'),
  };

  // 1. Install relocatable standalone CPython 3.12 for the target OS/arch
  await run(uvBin, ['python', 'install', cfg.pythonRequest], uvEnv);

  // Pick the real directory (NOT uv's convenience symlink!)
  const entries = fs
    .readdirSync(pyInstallDir)
    .filter((e) => e.startsWith('cpython-3.12') && fs.lstatSync(path.join(pyInstallDir, e)).isDirectory());
  if (!entries.length) {
    throw new Error(`Could not find real CPython 3.12 directory in ${pyInstallDir}`);
  }
  const installedPyRoot = path.join(pyInstallDir, entries[0]);

  // Copy real directory into outDir/python (internal bin/python3 -> python3.12 symlinks are relative)
  fs.cpSync(installedPyRoot, pyOutDir, { recursive: true, verbatimSymlinks: true });

  // Delete source staging dir immediately so any accidental external symlink would fail verification!
  fs.rmSync(pyInstallDir, { recursive: true, force: true });

  // Strip bulky stdlib test suites & idle to save ~40MB
  for (const trimRel of ['lib/python3.12/test', 'lib/python3.12/idlelib', 'lib/python3.12/tkinter', 'Lib/test', 'Lib/idlelib', 'Lib/tkinter']) {
    const p = path.join(pyOutDir, trimRel);
    if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true });
  }

  // 2. Install exact target platform binary wheels into outDir/site-packages
  fs.mkdirSync(siteOutDir, { recursive: true });
  await run(
    uvBin,
    [
      'pip',
      'install',
      '--target', siteOutDir,
      '--python-version', '3.12',
      '--python-platform', cfg.pipPlatform,
      '--only-binary', ':all:',
      '-r', REQ_FILE,
    ],
    uvEnv
  );

  const pyBin = path.join(pyOutDir, cfg.pythonBinRel);
  if (!fs.existsSync(pyBin)) {
    throw new Error(`Expected python binary missing: ${pyBin}`);
  }

  // 3. Verify zero broken or external absolute symlinks exist inside outDir
  const checkSymlinks = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const target = fs.readlinkSync(full);
        if (path.isAbsolute(target)) {
          throw new Error(`Found non-relocatable absolute symlink: ${full} -> ${target}`);
        }
      } else if (entry.isDirectory()) {
        checkSymlinks(full);
      }
    }
  };
  checkSymlinks(outDir);

  // 4. If this target matches current host OS/arch, smoke-test imports directly with clean PATH!
  const hostTag = `${process.platform === 'darwin' ? 'mac' : process.platform === 'win32' ? 'win' : 'linux'}-${process.arch}`;
  if (targetName === hostTag) {
    console.log(`[bundle] Verifying native imports for ${targetName}...`);
    await run(
      pyBin,
      ['-c', 'import sys, faster_whisper, kokoro_onnx, soundfile, av; print("BUNDLED_PYTHON_OK", sys.executable, faster_whisper.__file__)'],
      { PATH: '/usr/bin:/bin', PYTHONHOME: pyOutDir, PYTHONPATH: siteOutDir, PYTHONNOUSERSITE: '1' }
    );
  }

  console.log(`[bundle] Ready: ${outDir}`);
}

async function main() {
  const requested = process.argv.slice(2);
  const targets = requested.length ? requested : ['mac-arm64', 'mac-x64', 'win-x64'];
  const uvBin = await ensureUv();
  for (const t of targets) {
    await buildTarget(uvBin, t);
  }
}

main().catch((err) => {
  console.error('[bundle] ERROR:', err);
  process.exit(1);
});
