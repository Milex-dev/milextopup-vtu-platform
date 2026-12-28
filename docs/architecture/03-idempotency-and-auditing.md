# Idempotency and audit foundation

Status: reusable backend foundation — 18 December 2026

## Idempotency

Every customer-initiated operation that might move money, create an external
account, call a provider, or create a support record must carry a client
idempotency key. The backend combines the Firebase UID, operation name, and
client key into a SHA-256 `idempotency_keys/{hash}` document ID. It stores a
SHA-256 fingerprint of a deterministically serialized request.

This gives three important guarantees:

- Retrying the same request with the same key is recognizable.
- Reusing a key for a changed request is rejected.
- A request stuck in `processing` is never blindly repeated. It must be
  reconciled before it changes state to `succeeded`, `failed`, or
  `reconciliation_required`.

The idempotency record is claimed before any provider call. Its terminal state
is then written in the same Firestore transaction as the operation's wallet,
ledger, transaction, and audit records. This design prevents a retry from
making a second debit or purchase while the first result is uncertain.

## Audit events

`appendAudit` creates a new immutable `transaction_audits/{id}` document within
the caller's Firestore transaction. Each entry identifies the actor, action,
resource, and small non-sensitive metadata.

Audit metadata must never include:

- Provider credentials, webhook signature, access token, or raw API payload.
- Full bank-account number, payment-card data, or unredacted phone number.
- Password, Firebase token, or other authentication material.

The Ruleset prevents direct client reads and writes of both idempotency and
audit records. The server-side caller is still responsible for authorization,
schema validation, and appropriate data minimization because the Admin SDK
bypasses Firestore Rules.

## Callable endpoint guard

Future low-volume, financial, or otherwise security-critical callable endpoints
use `securityCriticalCallableOptions`. It sets all of the following:

- Region: `africa-south1`.
- `enforceAppCheck: true`, so the Functions platform rejects missing or invalid
  App Check tokens before the handler executes.
- `consumeAppCheckToken: true`, so the handler can reject a reused App Check
  token. This must be paired with a Flutter call configured to obtain a
  limited-use App Check token.

The callable guard then verifies that the user is authenticated, rejects a
previously consumed token, and validates a bounded opaque idempotency key. App
Check enrollment and Flutter app registration are not yet configured, so no
customer callable endpoint is exported or deployed. Before the first such
endpoint deploys, configure App Check for both Android and iOS, grant the
Cloud Functions runtime service account the Firebase App Check Token Verifier
role, and test valid/invalid/consumed token behavior in a non-production app.
