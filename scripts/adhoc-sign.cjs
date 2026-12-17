// electron-builder afterPack hook (macOS): give the app an anonymous "ad-hoc" signature.
// Releases are deliberately not signed with an Apple Developer ID (that would embed the developer's
// legal name). Without any signature, Apple Silicon Macs report the app as "damaged"; with an ad-hoc
// one, users just confirm once via System Settings → Privacy & Security → Open Anyway.
const { execFileSync } = require('node:child_process');
const path = require('node:path');

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
};
