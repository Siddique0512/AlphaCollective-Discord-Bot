import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createStatusServer } from './serve.mjs';

test('production status server serves the built page, assets, health and SPA fallback', async (t) => {
  const publicDirectory = await mkdtemp(path.join(tmpdir(), 'alpha-status-'));
  await mkdir(path.join(publicDirectory, 'assets'));
  await writeFile(path.join(publicDirectory, 'index.html'), '<main>Alpha Status</main>');
  await writeFile(path.join(publicDirectory, 'assets', 'app.js'), 'console.log("ready")');
  t.after(() => rm(publicDirectory, { recursive: true, force: true }));

  const { server, host, port } = createStatusServer({ publicDirectory, port: 0, host: '127.0.0.1' });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://${host}:${address.port}`;

  const home = await fetch(`${origin}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Alpha Status/);
  assert.equal(home.headers.get('cache-control'), 'no-cache');

  const asset = await fetch(`${origin}/assets/app.js`);
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-type') ?? '', /javascript/);
  assert.equal(await asset.text(), 'console.log("ready")');

  const health = await fetch(`${origin}/healthz`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });

  const missingAsset = await fetch(`${origin}/assets/missing.js`);
  assert.equal(missingAsset.status, 404);

  const route = await fetch(`${origin}/unknown/client/route`);
  assert.equal(route.status, 200);
  assert.match(await route.text(), /Alpha Status/);
});

test('production status server serves an optional path prefix and rejects traversal', async (t) => {
  const publicDirectory = await mkdtemp(path.join(tmpdir(), 'alpha-status-prefix-'));
  await writeFile(path.join(publicDirectory, 'index.html'), '<main>prefixed</main>');
  t.after(() => rm(publicDirectory, { recursive: true, force: true }));

  const { server, host, port } = createStatusServer({
    publicDirectory,
    port: 0,
    host: '127.0.0.1',
    basePath: '/status/',
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://${host}:${address.port}`;

  assert.equal((await fetch(`${origin}/`)).status, 404);
  const redirect = await fetch(`${origin}/status`, { redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), '/status/');
  const page = await fetch(`${origin}/status/`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /prefixed/);
  assert.equal((await fetch(`${origin}/status/%2e%2e/secret`)).status, 404);
});

test('production status server fails clearly when the production build is missing', () => {
  assert.throws(
    () => createStatusServer({ publicDirectory: path.join(tmpdir(), 'missing-alpha-status'), port: 0 }),
    /Alpha Status production files are missing/,
  );
});
