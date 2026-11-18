import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_STATUS_PORT,
  resolveStatusBasePath,
  resolveStatusPort,
} from './vite-env.mjs';

test('status Vite settings work without undocumented environment variables', () => {
  assert.equal(resolveStatusPort(undefined), DEFAULT_STATUS_PORT);
  assert.equal(resolveStatusPort(''), DEFAULT_STATUS_PORT);
  assert.equal(resolveStatusBasePath(undefined), '/');
  assert.equal(resolveStatusBasePath(''), '/');
});

test('status service accepts Railway PORT and normalizes an optional route prefix', () => {
  assert.equal(resolveStatusPort('8080'), 8080);
  assert.equal(resolveStatusBasePath('/status'), '/status/');
  assert.equal(resolveStatusBasePath('/status/'), '/status/');
});

test('status service rejects invalid ports and unsafe base paths', () => {
  for (const value of ['0', '-1', '1.5', 'not-a-port', '65536']) {
    assert.throws(() => resolveStatusPort(value), /PORT must be an integer/);
  }
  for (const value of ['status', '//other-host/', '/a/../b/', '/a?b', '/a#b']) {
    assert.throws(() => resolveStatusBasePath(value), /BASE_PATH/);
  }
});
