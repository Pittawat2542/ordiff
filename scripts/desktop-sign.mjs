import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';

// Use the local login keychain. Tauri can also submit for notarization when
// Apple credentials are present. Keep submission a separate release step.
const identity = process.env.APPLE_SIGNING_IDENTITY?.trim();
if (!identity?.startsWith('Developer ID Application: ')) {
  throw new Error('Set APPLE_SIGNING_IDENTITY to your full Developer ID Application certificate name.');
}
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.startsWith('APPLE_')) delete env[key];

const config = { bundle: { macOS: { signingIdentity: identity, hardenedRuntime: true } } };
execFileSync('tauri', ['build', '--config', JSON.stringify(config)], { env, stdio: 'inherit' });
const app = 'src-tauri/target/release/bundle/macos/Ordiff.app';
for (const path of [app, join(app, 'Contents/MacOS/node')]) {
  const details = spawnSync('/usr/bin/codesign', ['--display', '--verbose=4', path], { encoding: 'utf8' });
  if (details.status !== 0 || !details.stderr.includes('Authority=' + identity + '\n') ||
      !details.stderr.includes('runtime)') || !details.stderr.includes('Timestamp=')) {
    throw new Error(`Check the Developer ID, hardened runtime and secure timestamp for ${path}.`);
  }
}
execFileSync('npm', ['run', 'desktop:verify'], { env, stdio: 'inherit' });
console.log('Developer ID signature verified. Notarization is a separate upload.');
