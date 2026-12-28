import {FieldValue} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";

import {firestore} from "../firebase";
import {VtuProviderAdapter} from "../providers/contracts";
import {createVtpassAdapter, VTPASS_SECRETS} from "../providers/factory";
import {appendAudit} from "../shared/audit";
import {
  requireAuthenticatedUser,
  requireFreshAppCheck,
  securityCriticalCallableOptions,
} from "../shared/callable-guard";
import {applyWalletMutation} from "../shared/wallet-ledger";

export type VtuTransactionCollection =
  | "airtime_transactions"
  | "data_transactions";

export interface ReconcileVtuResult {
  collection: VtuTransactionCollection;
  transactionId: string;
  outcome: "successful" | "failed" | "reconciliation_required";
  refunded: boolean;
}

/**
 * Reconciles an uncertain airtime/data transaction with VTpass `/requery`.
 * - If already terminal (`successful` or `failed`), returns immediately (no
 *   double-refund possible).
 * - If VTpass confirms `delivered`, marks `successful`.
 * - If VTpass confirms `failed`/`reversed`, atomically refunds ONCE and marks
 *   `failed`.
 * - If VTpass still reports `pending`/`unknown`, records a reconciliation
 *   attempt and leaves the transaction debited without retrying.
 * @param collection Target transaction collection.
 * @param transactionId Transaction document ID.
 * @param adapter VTU provider adapter.
 * @param actorId Caller UID or `"system"`.
 * @param ownerUid Optional owner UID check for customer-initiated refresh.
 * @return Reconciliation outcome.
 */
export async function reconcileVtuTransactionCore(
  collection: VtuTransactionCollection,
  transactionId: string,
  adapter: VtuProviderAdapter,
  actorId: string,
  ownerUid?: string,
): Promise<ReconcileVtuResult> {
  const txRef = firestore.doc(`${collection}/${transactionId}`);
  const initialSnap = await txRef.get();
  if (!initialSnap.exists) {
    throw new HttpsError("not-found", "Transaction not found.");
  }

  const initial = initialSnap.data()!;
  if (ownerUid && initial.userId !== ownerUid) {
    throw new HttpsError("permission-denied", "Access denied.");
  }

  if (initial.status === "successful" || initial.status === "failed") {
    return {
      collection,
      transactionId,
      outcome: initial.status,
      refunded: false,
    };
  }

  const checked = await adapter.getTransactionStatus({
    internalReference: initial.internalReference as string,
    providerReference: (initial.providerReference as string | null) ?? null,
  });

  const nextStatus =
    checked.providerStatus === "successful" ?
      "successful" :
      checked.providerStatus === "failed" ?
        "failed" :
        "reconciliation_required";

  return firestore.runTransaction(async (transaction) => {
    const snap = await transaction.get(txRef);
    const data = snap.data();
    if (!snap.exists || !data) {
      throw new HttpsError("not-found", "Transaction not found.");
    }

    if (data.status === "successful" || data.status === "failed") {
      return {
        collection,
        transactionId,
        outcome: data.status as "successful" | "failed",
        refunded: false,
      };
    }

    const timestamp = FieldValue.serverTimestamp();
    const amountKobo = (
      collection === "airtime_transactions" ?
        data.amountKobo :
        data.sellingPriceKobo
    ) as number;
    let refunded = false;

    if (nextStatus === "failed") {
      await applyWalletMutation(transaction, {
        userId: data.userId as string,
        type: "refund",
        amountKobo,
        currency: (data.currency as string) ?? "NGN",
        source: `${collection}_reconciled_failed`,
        reference: `${data.internalReference as string}-REFUND`,
        actorType: "system",
        actorId,
      });
      refunded = true;
    }

    transaction.update(txRef, {
      status: nextStatus,
      providerReference:
        checked.providerReference ?? data.providerReference ?? null,
      updatedAt: timestamp,
    });

    if (
      (nextStatus === "successful" || nextStatus === "failed") &&
      typeof data.idempotencyDocumentId === "string"
    ) {
      const idempotencyRef = firestore.doc(
        `idempotency_keys/${data.idempotencyDocumentId}`,
      );
      transaction.update(idempotencyRef, {
        status: nextStatus === "successful" ? "succeeded" : "failed",
        updatedAt: timestamp,
      });
    }

    const reconciliationRef = firestore
      .collection("provider_reconciliations")
      .doc();
    transaction.create(reconciliationRef, {
      provider: adapter.providerName,
      collection,
      transactionId,
      transactionReference: data.internalReference,
      status: nextStatus,
      outcome: checked.providerStatus,
      checkedAt: timestamp,
    });

    appendAudit(transaction, {
      actorType: "system",
      actorId,
      action: `${collection}.reconciled`,
      resourceType: collection,
      resourceId: transactionId,
      metadata: {
        outcome: nextStatus,
        refunded,
        internalReference: data.internalReference as string,
      },
    });

    return {
      collection,
      transactionId,
      outcome: nextStatus,
      refunded,
    };
  });
}

/**
 * Lets an authenticated customer request a safe status requery on their own
 * pending/uncertain airtime or data transaction without triggering a retry.
 */
export const reconcileVtuTransaction = onCall(
  {
    ...securityCriticalCallableOptions,
    secrets: VTPASS_SECRETS,
  },
  async (request) => {
    requireFreshAppCheck(request);
    const userId = requireAuthenticatedUser(request);
    const body = (request.data ?? {}) as Record<string, unknown>;
    const collection = body.collection;
    const transactionId = body.transactionId;

    if (
      (collection !== "airtime_transactions" &&
        collection !== "data_transactions") ||
      typeof transactionId !== "string" ||
      !transactionId.trim()
    ) {
      throw new HttpsError(
        "invalid-argument",
        "collection and transactionId are required.",
      );
    }

    return reconcileVtuTransactionCore(
      collection,
      transactionId.trim(),
      createVtpassAdapter(),
      userId,
      userId,
    );
  },
);
