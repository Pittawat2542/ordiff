import { execFileSync } from 'node:child_process';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createApi } from '../server/api.js';

export async function tempDirectory(t) {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'ordiff-test-')));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

export function git(root, ...args) {
  return execFileSync('git', [
    '-C', root, '-c', 'user.name=Ordiff Test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', ...args,
  ], { encoding: 'utf8' }).trim();
}

export async function testRepository(t) {
  const root = await tempDirectory(t);
  git(root, 'init', '-q');
  return root;
}

export async function startApi(t, store, defaultPath) {
  const server = createServer(createApi({ store, defaultPath }));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await store.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

// Exercise the API in process, including exact chunk boundaries for uploads.
export function apiClient(t, store) {
  const api = createApi({ store });
  t.after(() => store.close());
  return async (endpoint, chunks) => {
    const request = Object.assign(Readable.from(chunks ?? []), {
      method: chunks ? 'POST' : 'GET',
      url: '/api/' + endpoint,
      headers: { host: '127.0.0.1:5173', 'content-type': 'application/json' },
    });
    let status, body;
    await api(request, {
      writeHead(code) { status = code; },
      end(data) { body = data; },
    });
    return { status, body };
  };
}
