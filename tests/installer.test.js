import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { installBundle } from "../scripts/install-bundle.mjs";

const contents = (bundle) => readFile(join(bundle, "version"), "utf8");

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "ordiff-upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const applications = join(root, "Applications");
  const target = join(applications, "Ordiff.app");
  const source = join(root, "build", "Ordiff.app");
  for (const [location, version] of [[target, "0.4.0"], [source, "candidate"]]) {
    await mkdir(location, { recursive: true });
    await writeFile(join(location, "version"), version);
  }
  return {
    target, source, applications,
    ensureStopped() {},
    async verify(path) { assert.equal(await contents(path), "candidate"); },
  };
}

test("a failed staged signature check leaves the installed app in place", async (t) => {
  const options = await fixture(t);
  await assert.rejects(installBundle({
    ...options,
    verify() { throw new Error("invalid signature"); },
  }), /invalid signature/);
  assert.equal(await contents(options.target), "0.4.0");
});

test("installation restores the prior app if the replacement fails verification", async (t) => {
  const options = await fixture(t);
  await assert.rejects(installBundle({
    ...options,
    async verify(path) {
      await options.verify(path);
      if (path === options.target) throw new Error("replacement damaged");
    },
  }), /replacement damaged/);
  assert.equal(await contents(options.target), "0.4.0");
});

test("an upgrade retains a recoverable bundle and leaves unrelated staging files alone", async (t) => {
  const options = await fixture(t);
  const other = join(options.applications, ".Ordiff-install.app");
  await writeFile(other, "unrelated");
  const { target, backup } = await installBundle(options);
  assert.equal(await contents(target), "candidate");
  assert.equal(await readFile(other, "utf8"), "unrelated");
  assert.ok(backup);
  assert.equal(await contents(backup), "0.4.0");
});

test("an app opened during staging prevents replacement", async (t) => {
  const options = await fixture(t);
  let running = false;
  await assert.rejects(installBundle({
    ...options,
    verify() { running = true; },
    ensureStopped() { if (running) throw new Error("still running"); },
  }), /still running/);
  assert.equal(await contents(options.target), "0.4.0");
});

test("the signing command refuses ad-hoc builds and never starts a build with missing credentials", async () => {
  const { spawnSync } = await import("node:child_process");
  for (const identity of ["", "-"]) {
    const result = spawnSync(process.execPath, ["scripts/desktop-sign.mjs"], {
      env: { APPLE_SIGNING_IDENTITY: identity, PATH: "" },
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Developer ID Application/);
  }
});
