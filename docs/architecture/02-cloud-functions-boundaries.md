# Cloud Functions boundaries

Status: initial trusted backend foundation — 18 December 2026

Cloud Functions are the sole trusted execution environment for MILEX VTU
financial and provider-facing operations. They run in `africa-south1` as
second-generation functions on Node.js 24 when deployed. The Flutter client is
never a source of truth for a wallet balance, payment, transaction outcome, or
administrative permission.

## Implemented foundation

### `initializeCustomerAccount`

Trigger: Firebase Authentication user-created event.

It atomically creates, if missing:

- `users/{uid}` — the customer profile seeded from Firebase Authentication.
- `wallets/{uid}` — a zero-balance `NGN` wallet.

The trigger is safe if Firebase delivers the event more than once: it only
creates missing documents and never overwrites an existing profile or wallet.
It logs the Firebase UID and created-record flags, not an email, phone number,
bank account number, or other sensitive customer data.

It deliberately does **not** create `virtual_accounts/{uid}`. A permanent
virtual bank account can only be requested from the finally selected payment
provider; the application must not invent account details or substitute a
placeholder.

## Required pattern for every future financial function

1. Require and validate Firebase Authentication, then authorize the specific
   operation. Admin actions also require a verified custom claim and active
   administrative record.
2. Validate every payload server-side: schema, phone-number normalization,
   integer-kobo amounts, plan/network availability, account status, and
   operation-specific limits.
3. Create or look up a backend idempotency record before changing money or
   calling an external provider.
4. Use an atomic Firestore transaction for every balance mutation and ledger
   row. Persist balances before/after and immutable references.
5. Call a provider adapter with secrets read only from Secret Manager.
6. Treat timeouts as `unknown` until provider reconciliation determines the
   result. Never blindly retry a purchase.
7. Append an audit record and send customer notification only after the trusted
   state transition is complete.

## Planned functions — not implemented or deployable as business features yet

- Dedicated virtual account provisioning and payment webhook verification.
- Wallet credit, debit, refund, and reversal operations.
- Airtime and data purchase workflows.
- Provider-status reconciliation and delayed retry handling.
- Support-ticket commands and authorized administrative operations.

These remain intentionally absent until payment and VTU providers are selected
and their verification, idempotency, reconciliation, and commercial behaviour
have been designed and tested.
