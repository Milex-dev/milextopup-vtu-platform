import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {
  requireAuthenticatedUser,
  requireFreshAppCheck,
  requireIdempotencyKey,
  securityCriticalCallableOptions,
} = require("../functions/lib/shared/callable-guard.js");

test("security-critical callables require App Check and token consumption", () => {
  assert.equal(securityCriticalCallableOptions.region, "africa-south1");
  assert.equal(securityCriticalCallableOptions.enforceAppCheck, true);
  assert.equal(securityCriticalCallableOptions.consumeAppCheckToken, true);
});

test("requires a Firebase Authentication user", () => {
  assert.equal(requireAuthenticatedUser({auth: {uid: "alice"}}), "alice");
  assert.throws(
    () => requireAuthenticatedUser({auth: undefined}),
    {code: "unauthenticated"},
  );
});

test("rejects missing or previously consumed App Check tokens", () => {
  assert.doesNotThrow(() => requireFreshAppCheck({app: {alreadyConsumed: false}}));
  assert.throws(
    () => requireFreshAppCheck({app: undefined}),
    {code: "failed-precondition"},
  );
  assert.throws(
    () => requireFreshAppCheck({app: {alreadyConsumed: true}}),
    {code: "aborted"},
  );
});

test("accepts only safe bounded idempotency keys", () => {
  assert.equal(
    requireIdempotencyKey("flutter-transaction-0001"),
    "flutter-transaction-0001",
  );
  assert.throws(() => requireIdempotencyKey("too-short"), {
    code: "invalid-argument",
  });
  assert.throws(() => requireIdempotencyKey("contains spaces in the key"), {
    code: "invalid-argument",
  });
});
