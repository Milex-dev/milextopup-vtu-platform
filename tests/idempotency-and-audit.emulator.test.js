import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {
  IdempotencyError,
  claimCustomerOperation,
  fingerprintRequest,
  idempotencyDocumentId,
  transitionCustomerOperation,
} = require("../functions/lib/shared/idempotency.js");
const {appendAudit} = require("../functions/lib/shared/audit.js");
const {firestore} = require("../functions/lib/firebase.js");

const validKey = "local-test-key-0001";
const customerRequest = {
  amountKobo: 10000,
  recipientPhoneE164: "+2348012345678",
};

test("uses the same fingerprint for equivalent object key ordering", () => {
  const reorderedRequest = {
    recipientPhoneE164: "+2348012345678",
    amountKobo: 10000,
  };

  assert.equal(
    fingerprintRequest(customerRequest),
    fingerprintRequest(reorderedRequest),
  );
});

test("rejects a malformed idempotency key", () => {
  assert.throws(
    () => idempotencyDocumentId("alice", "airtime_purchase", "too-short"),
    (error) => error instanceof IdempotencyError &&
      error.code === "invalid_idempotency_key",
  );
});

test("reuses a matching claim and rejects key reuse with changed input", async () => {
  const userId = `customer-${Date.now()}-claim`;
  const firstClaim = await claimCustomerOperation({
    userId,
    operation: "airtime_purchase",
    idempotencyKey: validKey,
    request: customerRequest,
  });
  const repeatClaim = await claimCustomerOperation({
    userId,
    operation: "airtime_purchase",
    idempotencyKey: validKey,
    request: {
      recipientPhoneE164: "+2348012345678",
      amountKobo: 10000,
    },
  });

  assert.equal(firstClaim.documentId, repeatClaim.documentId);
  assert.equal(firstClaim.state, "processing");
  assert.equal(repeatClaim.state, "processing");

  await assert.rejects(
    () => claimCustomerOperation({
      userId,
      operation: "airtime_purchase",
      idempotencyKey: validKey,
      request: {
        ...customerRequest,
        amountKobo: 20000,
      },
    }),
    (error) => error instanceof IdempotencyError &&
      error.code === "key_reused_with_different_request",
  );
});

test("finalizes a claim with an atomic audit record only once", async () => {
  const userId = `customer-${Date.now()}-complete`;
  const claim = await claimCustomerOperation({
    userId,
    operation: "data_purchase",
    idempotencyKey: validKey,
    request: customerRequest,
  });

  let auditId;
  await firestore.runTransaction(async (transaction) => {
    await transitionCustomerOperation(
      transaction,
      claim,
      "succeeded",
      "txn-local-001",
    );
    auditId = appendAudit(transaction, {
      actorType: "system",
      actorId: "test-suite",
      action: "data_purchase_completed",
      resourceType: "data_transaction",
      resourceId: "txn-local-001",
      metadata: {idempotencyDocumentId: claim.documentId},
    });
  });

  const idempotencyRecord = await firestore
    .doc(`idempotency_keys/${claim.documentId}`)
    .get();
  const auditRecord = await firestore.doc(`transaction_audits/${auditId}`).get();

  assert.equal(idempotencyRecord.data().status, "succeeded");
  assert.equal(idempotencyRecord.data().resultReference, "txn-local-001");
  assert.equal(auditRecord.data().action, "data_purchase_completed");
  assert.equal(auditRecord.data().resourceId, "txn-local-001");

  await assert.rejects(
    () => firestore.runTransaction(async (transaction) => {
      await transitionCustomerOperation(
        transaction,
        claim,
        "succeeded",
        "txn-local-001",
      );
    }),
    (error) => error instanceof IdempotencyError &&
      error.code === "invalid_idempotency_transition",
  );
});
