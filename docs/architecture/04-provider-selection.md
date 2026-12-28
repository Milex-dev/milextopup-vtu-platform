# Provider selection and adapter boundary

Status: **selected — Monnify (payments) and VTpass (VTU)** — 21 December 2026

MilexTopup uses **Monnify** for dedicated permanent virtual accounts and payment
verification, and **VTpass** for Nigerian airtime, data bundles, catalogue
variations, and transaction requery. All vendor logic stays behind the neutral
adapter contracts in `functions/src/providers/contracts.ts`. No API keys or
secrets are stored in source code, Firestore, or Flutter.

## Selected providers

| Concern | Provider | Environments | Secret Manager secret names (values never committed) |
| --- | --- | --- | --- |
| Payments & dedicated virtual accounts | **Monnify** | Sandbox: `https://sandbox.monnify.com` · Live: `https://api.monnify.com` | `MONNIFY_API_KEY`, `MONNIFY_SECRET_KEY`, `MONNIFY_CONTRACT_CODE` |
| Airtime, data & status requery | **VTpass** | Sandbox: `https://sandbox.vtpass.com/api` · Live: `https://vtpass.com/api` | `VTPASS_API_KEY`, `VTPASS_PUBLIC_KEY`, `VTPASS_SECRET_KEY` |

Non-secret environment selectors (set via Functions config/env params at deploy
time, defaulting safely to sandbox):

- `MONNIFY_BASE_URL` (defaults to `https://sandbox.monnify.com`)
- `VTPASS_BASE_URL` (defaults to `https://sandbox.vtpass.com/api`)

## Monnify integration contract

- **Authentication:** `POST /api/v1/auth/login` with HTTP Basic
  `base64(apiKey:secretKey)` returning a Bearer `accessToken`.
- **Dedicated virtual account:** `POST /api/v2/bank-transfer/reserved-accounts`
  with `accountReference`, `accountName`, `currencyCode: "NGN"`,
  `contractCode`, `customerEmail`, `customerName`, `bvn` or `nin` (required by
  CBN/NIBSS regulation), and `getAllAvailableBanks: true`.
  - **Privacy rule:** Raw `bvn` and `nin` are passed straight to Monnify over
    HTTPS in-memory and are **never** written to Firestore, audit metadata, or logs.
- **Webhook verification:** Verify the `monnify-signature` header using
  constant-time (`crypto.timingSafeEqual`) lowercase-hex **HMAC-SHA512** of the
  **raw unparsed request body** with `MONNIFY_SECRET_KEY`.
  - Note: Monnify sends `monnify-signature` in **Live**; sandbox webhook tests
    may omit it, so live mode strictly requires a valid signature.
  - Operational recommendation: restrict incoming webhook traffic to Monnify's
    published IP (`35.242.133.146`) via firewall/load-balancer if desired.
- **Independent verification:** Before crediting any wallet, the backend
  independently queries
  `GET /api/v2/merchant/transactions/query?transactionReference=...`
  (URL-encoded) and verifies currency (`NGN`), payment status (`PAID`), and
  integer-kobo amount match.
- **Idempotency:** `payment_webhooks/{sha256("monnify:" + eventKey)}` prevents
  double-processing of retried webhook events.

## VTpass integration contract

- **Authentication:**
  - `GET` requests (`service-variations`): `api-key` + `public-key` headers.
  - `POST` requests (`pay`, `requery`): `api-key` + `secret-key` headers.
- **Request reference:** Every transaction uses a unique `request_id` prefixed
  with `YYYYMMDDHHmm` in `Africa/Lagos` (GMT+1) time.
- **Network `serviceID` mapping:**
  - Airtime: `mtn`, `airtel`, `glo`, `etisalat` (9mobile).
  - Data: `mtn-data`, `airtel-data`, `glo-data`, `etisalat-data` (9mobile).
- **Supplier isolation:** Customer-readable `data_plans/{planId}` contains only
  selling price and display metadata. Supplier `variation_code` and cost live in
  backend-only `provider_data_plans/{planId}`.
- **Status mapping (no blind retries):**
  - `code === "000"` and `content.transactions.status === "delivered"` → `successful`.
  - `code === "016"` or `"040"`, or inner status `"failed"` / `"reversed"` → `failed`.
  - `code === "099"`, inner status `"pending"` / `"initiated"`, network timeout,
    or ambiguous payload → `pending` or `unknown` (requires requery via
    `POST /api/requery` before any refund or retry).

## Before enabling live financial traffic

1. Create business accounts with Monnify and VTpass, complete KYC, and test
   end-to-end against both **sandbox** environments first.
2. Store credentials strictly in Google Cloud Secret Manager using the exact
   names above. Never paste them into chat, code, or Firestore.
3. Confirm Firebase Blaze billing, App Check enrollment/enforcement, and
   deployment timing before deploying Cloud Functions.
