# Firestore schema and client-access contract

Status: approved baseline — 18 December 2026

This is the contract for MILEX VTU's default Cloud Firestore database in
`africa-south1`. It is intentionally designed before financial features are
implemented. All monetary values are signed integer kobo; money is never stored
or calculated as a floating-point number.

## Principles

- Firebase Authentication identifies a customer; it does not authorize a
  financial operation by itself.
- The mobile app may only read its own permitted data and edit the narrow
  profile/notification fields defined in `firestore.rules`.
- Cloud Functions creates and changes financial, provider, administrative, and
  transaction records. The Admin SDK bypasses Rules, so every Function needs
  its own authorization, validation, idempotency, transaction, and audit logic.
- Provider costs and credentials never appear in a customer-readable document.
- Backend timestamps use Firestore server timestamps. IDs, references, and
  timestamps are immutable once a financial record has been created.

## Collections

| Collection / document ID | Core fields | Client access |
| --- | --- | --- |
| `users/{uid}` | `uid`, `email`, `displayName`, `phoneNumber`, `photoUrl`, `status`, `emailVerified`, `createdAt`, `updatedAt` | Owner reads; owner may update only display name, phone, photo URL, and `updatedAt`. Created by backend. |
| `virtual_accounts/{uid}` | `userId`, `accountNumber`, `bankName`, `bankCode`, `accountName`, `provider`, `providerAccountId`, `status`, `currency`, `createdAt`, `updatedAt` | Owner reads. Backend only writes. Account number comes only from the selected payment provider. |
| `wallets/{uid}` | `userId`, `balanceKobo`, `currency`, `status`, `createdAt`, `updatedAt` | Owner reads. Backend only writes. |
| `wallet_transactions/{transactionId}` | `userId`, `type`, `amountKobo`, `currency`, `source`, `reference`, `balanceBeforeKobo`, `balanceAfterKobo`, `status`, `createdAt` | Owner reads its records. Backend only writes. |
| `payment_transactions/{paymentId}` | `userId`, `amountKobo`, `currency`, `provider`, `providerReference`, `virtualAccountReference`, `verificationStatus`, `createdAt`, `verifiedAt` | Owner reads. Backend only writes. |
| `payment_webhooks/{providerEventId}` | `provider`, `eventId`, `payloadHash`, `receivedAt`, `verificationStatus`, `processedAt`, `processingResult` | No client access. Backend idempotency and audit record. |
| `networks/{networkId}` | `countryCode`, `networkCode`, `displayName`, `logoUrl`, `active`, `sortOrder`, `updatedAt` | Authenticated customers read active records. Backend only writes. |
| `data_plans/{planId}` | `countryCode`, `networkId`, `name`, `dataSize`, `validity`, `sellingPriceKobo`, `currency`, `active`, `sortOrder`, `updatedAt` | Authenticated customers read active records. Backend only writes. It must not include supplier cost or supplier plan IDs. |
| `airtime_transactions/{transactionId}` | `userId`, `countryCode`, `networkId`, `recipientPhoneE164`, `amountKobo`, `currency`, `provider`, `providerReference`, `internalReference`, `status`, `createdAt`, `updatedAt` | Owner reads. Backend only writes. |
| `data_transactions/{transactionId}` | `userId`, `countryCode`, `networkId`, `planId`, `recipientPhoneE164`, `sellingPriceKobo`, `currency`, `provider`, `providerReference`, `internalReference`, `status`, `createdAt`, `updatedAt` | Owner reads. Backend only writes. |
| `notifications/{notificationId}` | `userId`, `type`, `title`, `body`, `data`, `createdAt`, `readAt` | Owner reads and may set only `readAt`; backend creates all notifications. |
| `support_tickets/{ticketId}` | `userId`, `subject`, `message`, `category`, `status`, `relatedTransactionId`, `createdAt`, `updatedAt` | Owner reads. Create/updates go through backend Functions. |
| `admin_users/{uid}` | `uid`, `role`, `status`, `createdAt`, `updatedAt` | No direct client access. Functions also require Firebase custom claims and explicit authorization. |
| `api_providers/{providerId}` | `kind`, `displayName`, `status`, `capabilities`, `createdAt`, `updatedAt` | No direct client access. Secrets are in Google Cloud Secret Manager, not Firestore. |
| `system_settings/{settingId}` | Non-secret operational configuration | No direct client access. |
| `idempotency_keys/{keyId}` | `operation`, `requestHash`, `status`, `resultReference`, `createdAt`, `expiresAt` | No direct client access. |
| `transaction_audits/{auditId}` | `actor`, `action`, `resourceType`, `resourceId`, `before`, `after`, `createdAt` | No direct client access. |
| `provider_reconciliations/{reconciliationId}` | `provider`, `transactionReference`, `status`, `attempt`, `checkedAt`, `outcome` | No direct client access. |

## Document IDs and references

- User-owned singleton documents use the Firebase Authentication UID:
  `users/{uid}`, `wallets/{uid}`, and `virtual_accounts/{uid}`.
- New financial and audit records use backend-generated IDs. Each also contains
  a human-safe, immutable internal reference for support and reconciliation.
- Webhook IDs are deterministic per provider event (`provider + event ID`),
  allowing duplicate delivery to be detected atomically.
- Phone numbers are normalized by the backend to E.164 before storage.
- Market-dependent documents include `countryCode` and `currency`, beginning
  with `NG` and `NGN`; this avoids a Nigeria-only redesign later.

## Required customer query shapes

The Flutter app must issue only queries compatible with Firestore Rules:

- Wallet: direct get at `wallets/{currentUid}`.
- Profile and virtual account: direct gets at the current UID.
- Transaction histories: `where("userId", isEqualTo: currentUid)`, ordered by
  `createdAt` descending, with a bounded limit and cursor pagination.
- Catalogue: `where("active", isEqualTo: true)` and a deterministic sort.
- Notifications and tickets: `where("userId", isEqualTo: currentUid)`, ordered
  by most recent time, with pagination.

The initial query shapes above are now finalized, and their eight composite
indexes are declared in `firestore.indexes.json`. They cover each customer
history collection, notifications/tickets, and active catalogue records. Add a
new index only with the corresponding implemented query and Rules test; never
add indexes merely in anticipation of possible future filtering.

## Financial state rules

- A wallet balance changes only within a Firestore transaction or another
  atomic backend mechanism that also writes a corresponding wallet ledger row.
- A verified incoming payment uses provider event ID/references and an
  idempotency record in the same processing flow before any wallet credit.
- An airtime/data debit reserves or debits funds once per idempotency key;
  timeout and unknown states are reconciled with the provider before retry or
  refund.
- Refund, reversal, and adjustment entries are new immutable ledger rows;
  never edit a previous transaction to hide history.
