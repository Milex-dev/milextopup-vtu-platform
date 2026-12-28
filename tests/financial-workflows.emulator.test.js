import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {firestore} = require("../functions/lib/firebase.js");
const {
  provisionVirtualAccountCore,
} = require("../functions/lib/payments/provision-virtual-account.js");
const {
  processMonnifyWebhookCore,
} = require("../functions/lib/payments/monnify-webhook.js");
const {
  purchaseAirtimeCore,
} = require("../functions/lib/vtu/purchase-airtime.js");
const {purchaseDataCore} = require("../functions/lib/vtu/purchase-data.js");
const {
  reconcileVtuTransactionCore,
} = require("../functions/lib/vtu/reconcile-transaction.js");

async function seedActiveCustomer(uid, balanceKobo = 0) {
  await firestore.doc(`users/${uid}`).set({
    uid,
    email: `${uid}@example.com`,
    displayName: "Test Customer",
    phoneNumber: "+2348031234567",
    status: "active",
    emailVerified: true,
  });
  await firestore.doc(`wallets/${uid}`).set({
    userId: uid,
    balanceKobo,
    currency: "NGN",
    status: "active",
  });
}

test("virtual account provisioning is idempotent and stores no BVN/NIN", async () => {
  const uid = `va-user-${Date.now()}`;
  await seedActiveCustomer(uid, 0);

  let createCalls = 0;
  const fakeMonnify = {
    providerName: "monnify",
    async createDedicatedVirtualAccount(input) {
      createCalls++;
      return {
        accountName: input.customerName,
        accountNumber: "6001112223",
        bankCode: "50515",
        bankName: "Moniepoint Microfinance Bank",
        currency: "NGN",
        providerAccountId: `MXVA-${uid}`,
        providerName: "monnify",
        status: "active",
      };
    },
    async verifyIncomingPayment() {
      throw new Error("unused");
    },
  };

  const first = await provisionVirtualAccountCore(
    uid,
    {idempotencyKey: "va-key-0000000001", bvn: "22222222222"},
    fakeMonnify,
  );
  const second = await provisionVirtualAccountCore(
    uid,
    {idempotencyKey: "va-key-0000000002", bvn: "22222222222"},
    fakeMonnify,
  );

  assert.equal(createCalls, 1);
  assert.equal(first.accountNumber, "6001112223");
  assert.equal(second.accountNumber, "6001112223");

  const stored = (await firestore.doc(`virtual_accounts/${uid}`).get()).data();
  assert.equal(stored.bvn, undefined);
  assert.equal(stored.nin, undefined);
});

test("Monnify webhook credits wallet once and rejects invalid sig / mismatch", async () => {
  const uid = `wh-user-${Date.now()}`;
  const providerAccountId = `MXVA-${uid}`;
  const secretKey = "monnify-webhook-secret";
  await seedActiveCustomer(uid, 0);
  await firestore.doc(`virtual_accounts/${uid}`).set({
    userId: uid,
    accountNumber: "6002223334",
    bankName: "Wema Bank",
    bankCode: "035",
    accountName: "Test Customer",
    provider: "monnify",
    providerAccountId,
    status: "active",
    currency: "NGN",
  });

  const payload = Buffer.from(
    JSON.stringify({
      eventType: "SUCCESSFUL_TRANSACTION",
      eventData: {
        transactionReference: `MNFY|${uid}|TX1`,
        paymentReference: `PAY-${uid}`,
        amountPaid: "2500.00",
        currency: "NGN",
        paidOn: "2026-12-21T19:00:00Z",
        product: {reference: providerAccountId},
      },
    }),
  );
  const validSig = createHmac("sha512", secretKey)
    .update(payload)
    .digest("hex");

  const adapter = {
    providerName: "monnify",
    async createDedicatedVirtualAccount() {
      throw new Error("unused");
    },
    async verifyIncomingPayment(input) {
      return {
        amountKobo: 250000,
        currency: "NGN",
        occurredAt: "2026-12-21T19:00:00Z",
        providerEventId: input.providerEventId,
        providerReference: input.providerReference,
        providerStatus: "successful",
        virtualAccountProviderId: providerAccountId,
      };
    },
  };

  // Invalid signature rejected.
  const badSig = await processMonnifyWebhookCore({
    rawBody: payload,
    signatureHeader: "0".repeat(128),
    secretKey,
    adapter,
  });
  assert.equal(badSig.status, "invalid_signature");

  // Amount mismatch rejected.
  const mismatch = await processMonnifyWebhookCore({
    rawBody: payload,
    signatureHeader: validSig,
    secretKey,
    adapter: {
      ...adapter,
      async verifyIncomingPayment(input) {
        const res = await adapter.verifyIncomingPayment(input);
        return {...res, amountKobo: 100000};
      },
    },
  });
  assert.equal(mismatch.status, "amount_mismatch");

  // Valid event credits wallet.
  const credited = await processMonnifyWebhookCore({
    rawBody: payload,
    signatureHeader: validSig,
    secretKey,
    adapter,
  });
  assert.equal(credited.status, "credited");

  // Duplicate event is ignored (no double credit).
  const duplicate = await processMonnifyWebhookCore({
    rawBody: payload,
    signatureHeader: validSig,
    secretKey,
    adapter,
  });
  assert.equal(duplicate.status, "duplicate");

  const wallet = (await firestore.doc(`wallets/${uid}`).get()).data();
  assert.equal(wallet.balanceKobo, 250000);
});

test("airtime purchase handles success, failure refund, and unknown without retry", async () => {
  const uid = `air-user-${Date.now()}`;
  await seedActiveCustomer(uid, 200000); // ₦2,000.00

  let callCount = 0;
  const makeAdapter = (status) => ({
    providerName: "vtpass",
    async purchaseAirtime() {
      callCount++;
      return {
        providerReference: `vt-${callCount}`,
        providerStatus: status,
        providerStatusMessage: status,
      };
    },
    async purchaseData() {
      throw new Error("unused");
    },
    async getTransactionStatus() {
      return {
        providerReference: `vt-reconciled`,
        providerStatus: "failed",
        providerStatusMessage: "confirmed failed",
      };
    },
  });

  // 1. Confirmed success debits ₦500 -> ₦1,500.
  const ok = await purchaseAirtimeCore(
    uid,
    {
      idempotencyKey: "air-key-0000000001",
      networkCode: "mtn",
      recipientPhone: "08031234567",
      amountKobo: 50000,
    },
    makeAdapter("successful"),
  );
  assert.equal(ok.status, "successful");
  assert.equal(
    (await firestore.doc(`wallets/${uid}`).get()).data().balanceKobo,
    150000,
  );

  // 2. Confirmed failure refunds atomically -> still ₦1,500.
  const fail = await purchaseAirtimeCore(
    uid,
    {
      idempotencyKey: "air-key-0000000002",
      networkCode: "glo",
      recipientPhone: "08051234567",
      amountKobo: 30000,
    },
    makeAdapter("failed"),
  );
  assert.equal(fail.status, "failed");
  assert.equal(
    (await firestore.doc(`wallets/${uid}`).get()).data().balanceKobo,
    150000,
  );

  // 3. Unknown status stays debited and marked reconciliation_required -> ₦1,000.
  const unknown = await purchaseAirtimeCore(
    uid,
    {
      idempotencyKey: "air-key-0000000003",
      networkCode: "airtel",
      recipientPhone: "08021234567",
      amountKobo: 50000,
    },
    makeAdapter("unknown"),
  );
  assert.equal(unknown.status, "reconciliation_required");
  assert.equal(
    (await firestore.doc(`wallets/${uid}`).get()).data().balanceKobo,
    100000,
  );

  // 4. Reconciling the unknown transaction confirms failure and refunds ONCE -> ₦1,500.
  const rec1 = await reconcileVtuTransactionCore(
    "airtime_transactions",
    unknown.transactionId,
    makeAdapter("unknown"),
    "system",
  );
  assert.equal(rec1.outcome, "failed");
  assert.equal(rec1.refunded, true);

  const rec2 = await reconcileVtuTransactionCore(
    "airtime_transactions",
    unknown.transactionId,
    makeAdapter("unknown"),
    "system",
  );
  assert.equal(rec2.refunded, false);

  assert.equal(
    (await firestore.doc(`wallets/${uid}`).get()).data().balanceKobo,
    150000,
  );

  // 5. Insufficient balance rejected cleanly.
  await assert.rejects(() =>
    purchaseAirtimeCore(
      uid,
      {
        idempotencyKey: "air-key-0000000004",
        networkCode: "mtn",
        recipientPhone: "08031234567",
        amountKobo: 500000,
      },
      makeAdapter("successful"),
    ),
  );
});

test("data purchase enforces server-side price and variation code", async () => {
  const uid = `data-user-${Date.now()}`;
  const planId = `mtn-1gb-${Date.now()}`;
  await seedActiveCustomer(uid, 200000);

  await firestore.doc(`data_plans/${planId}`).set({
    countryCode: "NG",
    networkId: "mtn",
    name: "MTN 1GB Monthly",
    dataSize: "1GB",
    validity: "30 days",
    sellingPriceKobo: 120000,
    currency: "NGN",
    active: true,
    sortOrder: 1,
  });
  await firestore.doc(`provider_data_plans/${planId}`).set({
    provider: "vtpass",
    providerPlanId: "mtn-1gb-1000",
    supplierCostKobo: 100000,
    active: true,
  });

  let captured;
  const adapter = {
    providerName: "vtpass",
    async purchaseAirtime() {
      throw new Error("unused");
    },
    async purchaseData(req) {
      captured = req;
      return {
        providerReference: "vt-data-1",
        providerStatus: "successful",
        providerStatusMessage: "delivered",
      };
    },
    async getTransactionStatus() {
      throw new Error("unused");
    },
  };

  const res = await purchaseDataCore(
    uid,
    {
      idempotencyKey: "data-key-000000001",
      planId,
      recipientPhone: "08031234567",
    },
    adapter,
  );
  assert.equal(res.status, "successful");
  assert.equal(captured.providerPlanId, "mtn-1gb-1000");
  assert.equal(captured.sellingPriceKobo, 120000);
  assert.equal(
    (await firestore.doc(`wallets/${uid}`).get()).data().balanceKobo,
    80000,
  );
});
