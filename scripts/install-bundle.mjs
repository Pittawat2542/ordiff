import { cp, mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

// Keep staging and rollback on the target volume. Never remove a path that
// wasn't created by this invocation, including a backup left after a crash.
export async function installBundle({ source, applications, ensureStopped, verify }) {
  const target = join(applications, 'Ordiff.app');
  ensureStopped(target);
  await mkdir(applications, { recursive: true });
  const directory = await mkdtemp(join(applications, '.Ordiff-upgrade-'));
  const staging = join(directory, 'Incoming.app');
  const previous = join(directory, 'Ordiff.app');
  let backup = null;
  let replaced = false;
  try {
    await cp(source, staging, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
    await verify(staging);
    ensureStopped(target);
    try {
      await rename(target, previous);
      backup = previous;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await rename(staging, target);
    replaced = true;
    await verify(target);
    return { target, backup };
  } catch (error) {
    try {
      if (replaced) await rename(target, staging);
      if (backup) await rename(backup, target);
      backup = null;
    } catch (rollbackError) {
      throw new AggregateError([error, rollbackError], `Rollback failed. Check ${target} and recover the previous app from ${directory}.`);
    }
    throw error;
  } finally {
    await rm(staging, { recursive: true, force: true });
    if (!backup) await rmdir(directory);
  }
}
