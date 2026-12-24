const { execFileSync } = require('node:child_process');
const path = require('node:path');

/**
 * electron-builder afterPack hook:
 * Ensures macOS .app bundles get a valid ad-hoc deep signature when no Apple Developer ID
 * is configured, preventing "app is damaged" on Apple Silicon so users can approve it
 * normally in System Settings -> Privacy & Security -> Open Anyway.
 */
module.exports = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  console.log(`[afterPack] Ad-hoc deep signing ${appPath}...`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' });
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' });
  console.log(`[afterPack] Signature verified OK: ${appPath}`);
};
