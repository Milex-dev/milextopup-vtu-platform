import {
  CallableOptions,
  CallableRequest,
  HttpsError,
} from "firebase-functions/v2/https";

import {FUNCTIONS_REGION} from "../config/runtime";

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/;

/**
 * Required runtime options for low-volume, security-critical customer commands.
 * App Check token consumption is intentionally limited to this category because
 * replay protection costs an additional verification call and requires clients
 * to request limited-use App Check tokens.
 */
export const securityCriticalCallableOptions: CallableOptions = {
  region: FUNCTIONS_REGION,
  enforceAppCheck: true,
  consumeAppCheckToken: true,
};

/**
 * Returns an authenticated Firebase user ID or rejects the callable request.
 * @param request A Firebase callable request.
 * @return The verified Firebase Authentication user ID.
 */
export function requireAuthenticatedUser<T>(
  request: CallableRequest<T>,
): string {
  if (request.auth === undefined) {
    throw new HttpsError(
      "unauthenticated",
      "Sign in is required before making this request.",
    );
  }

  return request.auth.uid;
}

/**
 * Rejects a callable request whose App Check token has already been consumed.
 * @param request A callable request using App Check enforcement.
 * @return Nothing; throws when App Check is absent or its token was reused.
 */
export function requireFreshAppCheck<T>(
  request: CallableRequest<T>,
): void {
  if (request.app === undefined) {
    throw new HttpsError(
      "failed-precondition",
      "A valid App Check token is required for this request.",
    );
  }

  if (request.app.alreadyConsumed === true) {
    throw new HttpsError(
      "aborted",
      "This App Check token has already been used. Retry with a fresh token.",
    );
  }
}

/**
 * Validates an opaque idempotency key supplied by a client.
 * @param value The untrusted client-supplied value.
 * @return A validated key that may be passed to the idempotency helper.
 */
export function requireIdempotencyKey(value: unknown): string {
  if (typeof value !== "string" || !IDEMPOTENCY_KEY_PATTERN.test(value)) {
    throw new HttpsError(
      "invalid-argument",
      "idempotencyKey must be 16-128 safe characters.",
    );
  }

  return value;
}
