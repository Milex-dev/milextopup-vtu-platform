# MilexTopup — Architecture & Code Showcase

> **Sanitized public portfolio repository.** All private Firebase configuration files (`google-services.json`, `firebase_options.dart` values), project identifiers, internal handover logs, and personal/test details have been replaced with placeholders. The commercial repository remains private.

**MilexTopup** is a full-stack Nigerian **virtual-top-up (VTU) & wallet platform** built with **Flutter (Dart)**, **Firebase**, **TypeScript 2nd-gen Cloud Functions (Node.js 24)**, **Monnify** (payments & dedicated virtual accounts), and **VTpass** (airtime, data bundles, catalogue sync & transaction requery).

---

## Key Engineering Highlights

- **Zero-trust financial architecture:** Flutter never mutates wallet balances, ledgers, payments, virtual accounts, or admin records directly. All sensitive workflows run inside regional Cloud Functions (`africa-south1`).
- **Integer-kobo money math:** Every monetary value is validated, parsed, calculated, and stored strictly as safe integers in kobo—never floating point—using string-based parsing and formatting across both TypeScript and Dart.
- **Idempotency, atomicity & audit trails:**
  - Deterministic SHA-256 `idempotency_keys` derived from `uid + operation + clientKey` with canonical JSON payload hashing (rejects key reuse with mutated payloads).
  - Atomic Firestore transactions with strict read-before-write ordering update wallets alongside immutable `wallet_transactions` ledger rows and minimized `transaction_audits` records.
- **Provider-neutral adapters:**
  - **Monnify (`functions/src/providers/monnify-adapter.ts`):** OAuth2 bearer-token caching, v2 dedicated virtual accounts (forwarding BVN/NIN strictly in-memory, never persisted or logged), constant-time **HMAC-SHA512** webhook signature verification over raw bytes, and independent payment verification before crediting wallets.
  - **VTpass (`functions/src/providers/vtpass-adapter.ts`):** `Africa/Lagos`-prefixed `request_id` generation, network `serviceID` mapping (`mtn`, `airtel`, `glo`, `etisalat`), data-plan variations sync, `/pay`, and `/requery`. Timeouts and ambiguous responses transition to `reconciliation_required`—never blindly retried.
- **Security hardening:** Restrictive `firestore.rules`, 8 composite indexes in `firestore.indexes.json`, and App Check token-consumption guards (`enforceAppCheck: true`, `consumeAppCheckToken: true`) on sensitive callable endpoints.
- **Supplier isolation:** Customer-readable `data_plans` expose only selling price and display metadata; supplier `variation_code` and wholesale cost stay inside backend-only `provider_data_plans`.

---

## Automated Tests (47 Passing in Local Development)

| Suite | Coverage | Tests |
| --- | --- | --- |
| `tests/firestore.rules.test.js` | Ownership isolation, blocked wallet/admin/provider writes, narrow profile & notification updates | 8 |
| `tests/account-bootstrap.emulator.test.js` | Auth `onUserCreated` trigger creating profile & ₦0 wallet idempotently | 1 |
| `tests/idempotency-and-audit.emulator.test.js` | Canonical request hashing, replay rejection, single-transition audit commits | 4 |
| `tests/callable-guard.test.js` | App Check enforcement, consumed-token rejection, Auth & key validation | 4 |
| `tests/money-and-providers.test.js` | Integer-kobo math, phone normalization, Monnify HMAC/adapter, VTpass mapping/timeout | 7 |
| `tests/financial-workflows.emulator.test.js` | VA provisioning (no BVN/NIN stored), webhook credit/dedup/mismatch, airtime refund & requery, server-side data pricing | 4 |
| `tests/support-and-admin.emulator.test.js` | Support ticket idempotency/audit minimization, admin-only data-plan sync & integer markup | 3 |
| `mobile_app/test/*` | Account/phone/kobo validators, VTU models, widget tests | 16 |

---

## Repository Structure

```text
├── docs/architecture/         Firestore schema, Cloud Functions boundaries, idempotency, provider & runtime docs
├── functions/src/
│   ├── admin/                 syncDataPlans (custom claim + active admin_users double-check)
│   ├── auth/                  initializeCustomerAccount (onUserCreated trigger)
│   ├── payments/              provisionVirtualAccount & monnifyWebhook
│   ├── providers/             Provider-neutral contracts, Monnify adapter, VTpass adapter, Secret Manager factory
│   ├── shared/                money, wallet-ledger, idempotency, audit, callable-guard
│   ├── support/               createSupportTicket
│   └── vtu/                   purchaseAirtime, purchaseData, reconcileVtuTransaction
├── mobile_app/
│   ├── lib/app/               Environment flag, Firebase/emulator bootstrap, Functions client
│   ├── lib/features/          Auth, Account/Home shell, Fund Wallet, Airtime, Data, History, Alerts, Support
│   └── test/                  Flutter unit & widget tests
├── tests/                     Node.js unit & Firebase Emulator integration tests
├── firestore.rules            Restrictive client-access Security Rules
└── firestore.indexes.json     8 composite indexes for customer history, alerts, tickets & catalogue
```

---

## Running Locally with Firebase Emulators

To run this showcase locally against your own Firebase project:

1. Replace the placeholder project ID in `.firebaserc` with your own Firebase project ID.
2. Run `flutterfire configure` inside `mobile_app/` to generate your own `lib/firebase_options.dart` and `android/app/google-services.json`.
3. Install dependencies and build:
   ```powershell
   npm ci
   npm --prefix functions ci
   npm --prefix functions run build
   cd mobile_app; flutter pub get
   ```
4. Run unit & emulator tests:
   ```powershell
   npm --prefix functions run lint
   node --test tests/callable-guard.test.js tests/money-and-providers.test.js
   firebase emulators:exec --only auth,firestore,functions "npm.cmd run test:emulator"
   cd mobile_app; flutter analyze; flutter test
   ```
5. Run the Flutter app against local emulators:
   ```powershell
   flutter run --dart-define=USE_FIREBASE_EMULATORS=true
   ```
   *(For a physical Android device over USB, run `adb reverse` for ports `9099`, `8080`, and `5001`.)*
6. **Provider secrets (never committed):** Monnify and VTpass credentials are loaded exclusively via Google Cloud Secret Manager (`MONNIFY_API_KEY`, `MONNIFY_SECRET_KEY`, `MONNIFY_CONTRACT_CODE`, `VTPASS_API_KEY`, `VTPASS_PUBLIC_KEY`, `VTPASS_SECRET_KEY`).

---

## Architecture Docs

- [01-firestore-schema.md](docs/architecture/01-firestore-schema.md)
- [02-cloud-functions-boundaries.md](docs/architecture/02-cloud-functions-boundaries.md)
- [03-idempotency-and-auditing.md](docs/architecture/03-idempotency-and-auditing.md)
- [04-provider-selection.md](docs/architecture/04-provider-selection.md)
- [05-mobile-firebase-runtime.md](docs/architecture/05-mobile-firebase-runtime.md)
