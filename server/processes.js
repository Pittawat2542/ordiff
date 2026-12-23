import { execFile } from 'node:child_process';

const children = new Set();
export function runFile(file, args, { input, ...options } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, options, (error, stdout, stderr) => {
      children.delete(child);
      if (error) { error.stdout = stdout; error.stderr = stderr; reject(error); } else resolve({ stdout, stderr });
    });
    children.add(child);
    if (input !== undefined) {
      child.stdin.on('error', reject);
      child.stdin.end(input);
    }
  });
}
export async function runGit(root, args, options) {
  const { stdout } = await runFile('git', ['--no-pager', '-c', 'core.quotePath=false', '-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 15000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' },
    ...options,
  });
  return stdout;
}
export function stopProcesses() {
  for (const child of children) child.kill('SIGKILL');
  children.clear();
}
