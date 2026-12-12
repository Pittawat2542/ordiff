import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { installBundle } from './install-bundle.mjs';

const { target, backup } = await installBundle({
  source: fileURLToPath(new URL('../src-tauri/target/release/bundle/macos/Ordiff.app', import.meta.url)),
  applications: join(homedir(), 'Applications'),
  ensureStopped(target) {
    const pattern = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const running = spawnSync('/usr/bin/pgrep', ['-f', `${pattern}/Contents/MacOS/(ordiff-desktop|node)`]);
    if (running.status === 0) throw new Error('Quit Ordiff and stop its MCP clients before installing this update.');
    if (running.status !== 1) throw new Error('Could not check for running Ordiff processes.');
  },
  verify(path) {
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', path]);
  },
});
if (backup) console.log(`Previous app preserved at ${backup}`);
spawnSync('/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister', ['-f', target]);
console.log(`Installed ${target}\nOpen Ordiff from Spotlight, Finder, or the Dock. Choose Options → Keep in Dock to pin it.`);
