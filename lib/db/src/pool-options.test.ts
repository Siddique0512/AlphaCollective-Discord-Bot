import assert from "node:assert/strict";
import test from "node:test";
import { createDatabasePoolOptions } from "./pool-options";

test("database pool has bounded connection waits and preserves URL TLS settings", () => {
  const connectionString = "postgresql://db.example/alpha?sslmode=verify-full";
  const options = createDatabasePoolOptions(connectionString);

  assert.equal(options.connectionString, connectionString);
  assert.equal(options.max, 10);
  assert.equal(options.idleTimeoutMillis, 30_000);
  assert.equal(options.connectionTimeoutMillis, 10_000);
  assert.equal(options.keepAlive, true);
  assert.equal(options.ssl, undefined);
});
