import assert from "node:assert/strict";
import { test } from "node:test";
import { collabTargetDatabaseDiagnostic } from "./collab-targets-diagnostics";

test("target reconciliation logs the exact missing public relation without raw SQL details", () => {
  const error = Object.assign(
    new Error('relation "alpha_collab_targets" does not exist; user value hidden'),
    { code: "42P01" },
  );
  assert.deepEqual(collabTargetDatabaseDiagnostic(error), {
    sqlState: "42P01",
    missingRelation: "public.alpha_collab_targets",
  });
});

test("target diagnostics find a missing relation in a nested PostgreSQL cause", () => {
  const error = Object.assign(new Error("query failed"), {
    cause: Object.assign(
      new Error('relation "public"."alpha_collab_target_settings" does not exist'),
      { code: "42P01" },
    ),
  });
  assert.deepEqual(collabTargetDatabaseDiagnostic(error), {
    sqlState: "42P01",
    missingRelation: "public.alpha_collab_target_settings",
  });
});

test("target diagnostics omit unknown relations and non-missing-relation failures", () => {
  assert.deepEqual(
    collabTargetDatabaseDiagnostic(
      Object.assign(new Error('relation "private.internal" does not exist'), {
        code: "42P01",
      }),
    ),
    { sqlState: "42P01" },
  );
  assert.deepEqual(
    collabTargetDatabaseDiagnostic(
      Object.assign(new Error('relation "alpha_collab_targets" does not exist'), {
        code: "42703",
      }),
    ),
    {},
  );
});
