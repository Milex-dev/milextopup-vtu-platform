import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {firestore} = require("../functions/lib/firebase.js");
const {
  createSupportTicketCore,
} = require("../functions/lib/support/create-support-ticket.js");
const {
  computeSellingPriceKobo,
  syncDataPlansCore,
} = require("../functions/lib/admin/sync-data-plans.js");

test("computeSellingPriceKobo applies exact integer markup", () => {
  assert.equal(computeSellingPriceKobo(100000, 0, 0), 100000);
  assert.equal(computeSellingPriceKobo(100000, 5000, 0), 105000);
  // 2.5% of 100000 = 2500 -> 102500
  assert.equal(computeSellingPriceKobo(100000, 0, 250), 102500);
  // Rounds fractional kobo upward by 1 kobo: 1% of 105 = 1.05 -> 2
  assert.equal(computeSellingPriceKobo(105, 0, 100), 107);
  assert.throws(() => computeSellingPriceKobo(1000, 1.5, 0));
  assert.throws(() => computeSellingPriceKobo(1000, 0, 6000));
});

test("createSupportTicket is idempotent and minimizes audit metadata", async () => {
  const uid = `sup-user-${Date.now()}`;
  await firestore.doc(`users/${uid}`).set({
    uid,
    email: `${uid}@example.com`,
    status: "active",
  });

  const input = {
    idempotencyKey: "support-key-0000001",
    subject: "Transfer not reflected",
    message: "I sent funds 20 minutes ago and my wallet is still unchanged.",
    category: "payment",
    relatedTransactionId: "MX-PAY-001",
  };

  const first = await createSupportTicketCore(uid, input);
  const second = await createSupportTicketCore(uid, input);

  assert.equal(first.status, "open");
  assert.equal(first.ticketId, second.ticketId);

  const ticket = (
    await firestore.doc(`support_tickets/${first.ticketId}`).get()
  ).data();
  assert.equal(ticket.userId, uid);
  assert.equal(ticket.relatedTransactionId, "MX-PAY-001");

  const audits = await firestore
    .collection("transaction_audits")
    .where("resourceId", "==", first.ticketId)
    .get();
  assert.equal(audits.size, 1);
  assert.equal(audits.docs[0].data().metadata.message, undefined);
  assert.equal(audits.docs[0].data().metadata.hasRelatedTransaction, true);

  await assert.rejects(() =>
    createSupportTicketCore(uid, {
      idempotencyKey: "support-key-0000002",
      subject: "Hi",
      message: "Too short subject",
      category: "payment",
    }),
  );
});

test("syncDataPlans enforces admin auth and separates supplier cost/code", async () => {
  const adminUid = `adm-${Date.now()}`;
  const regularUid = `reg-${Date.now()}`;
  await firestore.doc(`admin_users/${adminUid}`).set({
    uid: adminUid,
    role: "operations",
    status: "active",
  });

  const fakeAdapter = {
    providerName: "vtpass",
    async purchaseAirtime() {
      throw new Error("unused");
    },
    async purchaseData() {
      throw new Error("unused");
    },
    async getTransactionStatus() {
      throw new Error("unused");
    },
    async fetchDataPlanVariations(networkCode) {
      return [
        {
          providerPlanId: `${networkCode}-1gb-sync`,
          name: `${networkCode.toUpperCase()} 1GB 30 Days`,
          supplierPriceKobo: 100000,
          fixedPrice: true,
        },
      ];
    },
  };

  // Missing custom claim rejected.
  await assert.rejects(() =>
    syncDataPlansCore(
      adminUid,
      {},
      {networks: ["mtn"]},
      fakeAdapter,
    ),
  );

  // Missing admin_users record rejected even if claim present.
  await assert.rejects(() =>
    syncDataPlansCore(
      regularUid,
      {admin: true},
      {networks: ["mtn"]},
      fakeAdapter,
    ),
  );

  const res = await syncDataPlansCore(
    adminUid,
    {admin: true},
    {networks: ["mtn", "airtel"], markupKobo: 5000, markupBps: 200},
    fakeAdapter,
  );
  assert.equal(res.plansSynced, 2);

  const publicPlan = (
    await firestore.doc("data_plans/mtn-mtn-1gb-sync").get()
  ).data();
  assert.equal(publicPlan.sellingPriceKobo, 107000);
  assert.equal(publicPlan.dataSize, "1GB");
  assert.equal(publicPlan.validity, "30 Days");
  assert.equal(publicPlan.providerPlanId, undefined);
  assert.equal(publicPlan.supplierCostKobo, undefined);

  const privatePlan = (
    await firestore.doc("provider_data_plans/mtn-mtn-1gb-sync").get()
  ).data();
  assert.equal(privatePlan.provider, "vtpass");
  assert.equal(privatePlan.providerPlanId, "mtn-1gb-sync");
  assert.equal(privatePlan.supplierCostKobo, 100000);
});
