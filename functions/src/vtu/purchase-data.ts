import {FieldValue} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";

import {firestore} from "../firebase";
import {VtuProviderAdapter} from "../providers/contracts";
import {createVtpassAdapter, VTPASS_SECRETS} from "../providers/factory";
import {
  generateVtpassRequestId,
  VTPASS_DATA_SERVICE_IDS,
} from "../providers/vtpass-adapter";
import {appendAudit} from "../shared/audit";
import {
  requireAuthenticatedUser,
  requireFreshAppCheck,
  requireIdempotencyKey,
  securityCriticalCallableOptions,
} from "../shared/callable-guard";
import {
  assertOperationProcessing,
  claimCustomerOperation,
  queueOperationTransition,
  transitionCustomerOperation,
} from "../shared/idempotency";
import {
  assertPositiveSafeKobo,
  normalizePhoneToE164,
} from "../shared/money";
import {applyWalletMutation, WalletError} from "../shared/wallet-ledger";
import {VtuPurchaseResponse} from "./purchase-airtime";

export interface PurchaseDataInput {
  idempotencyKey: string;
  planId: string;
  recipientPhone: string;
}

/**
 * Executes an idempotent, atomic data-bundle purchase.
 * Price (`sellingPriceKobo`) and VTpass `variation_code` are resolved ONLY from
 * Firestore (`data_plans/{planId}` and backend `provider_data_plans/{planId}`)
 * so clients can never tamper with price or supplier codes.
 * @param userId Authenticated Firebase UID.
 * @param input Validated purchase request.
 * @param adapter VTU provider adapter (VTpass).
 * @return Customer-safe purchase outcome.
 */
export async function purchaseDataCore(
  userId: string,
  input: PurchaseDataInput,
  adapter: VtuProviderAdapter,
): Promise<VtuPurchaseResponse> {
  const planId = input.planId.trim();
  if (!planId || planId.includes("/")) {
    throw new HttpsError("invalid-argument", "Invalid data plan ID.");
  }

  let recipientPhoneE164: string;
  try {
    recipientPhoneE164 = normalizePhoneToE164(input.recipientPhone);
  } catch (error) {
    throw new HttpsError(
      "invalid-argument",
      error instanceof Error ? error.message : "Invalid phone number.",
    );
  }

  const [userSnap, planSnap, providerPlanSnap] = await Promise.all([
    firestore.doc(`users/${userId}`).get(),
    firestore.doc(`data_plans/${planId}`).get(),
    firestore.doc(`provider_data_plans/${planId}`).get(),
  ]);

  if (!userSnap.exists || userSnap.data()?.status !== "active") {
    throw new HttpsError(
      "permission-denied",
      "Your account is not active for purchases.",
    );
  }
  if (!planSnap.exists || planSnap.data()?.active !== true) {
    throw new HttpsError("not-found", "Selected data plan is unavailable.");
  }
  if (!providerPlanSnap.exists || providerPlanSnap.data()?.active !== true) {
    throw new HttpsError(
      "failed-precondition",
      "Selected data plan is not configured for fulfilment.",
    );
  }

  const plan = planSnap.data()!;
  const providerPlan = providerPlanSnap.data()!;
  const networkCode = String(plan.networkId ?? "").trim().toLowerCase();
  if (!VTPASS_DATA_SERVICE_IDS[networkCode]) {
    throw new HttpsError("failed-precondition", "Unsupported plan network.");
  }

  const sellingPriceKobo = assertPositiveSafeKobo(
    plan.sellingPriceKobo,
    "sellingPriceKobo",
  );
  const providerPlanId = String(providerPlan.providerPlanId ?? "").trim();
  if (!providerPlanId) {
    throw new HttpsError(
      "failed-precondition",
      "Missing provider plan mapping.",
    );
  }

  const claim = await claimCustomerOperation({
    userId,
    operation: "data_purchase",
    idempotencyKey: input.idempotencyKey,
    request: {
      currency: "NGN",
      networkCode,
      planId,
      recipientPhoneE164,
      sellingPriceKobo,
    },
  });

  if (claim.resultReference) {
    return {
      transactionId: claim.resultReference,
      internalReference: claim.resultReference,
      status: claim.state,
      message:
        claim.state === "succeeded" ?
          "Data purchase completed." :
          claim.state === "failed" ?
            "Data purchase failed and was refunded." :
            "Data purchase is being confirmed. Do not retry.",
    } as VtuPurchaseResponse;
  }

  const internalReference = generateVtpassRequestId();
  const txRef = firestore.collection("data_transactions").doc();

  try {
    await firestore.runTransaction(async (transaction) => {
      const timestamp = FieldValue.serverTimestamp();

      await applyWalletMutation(transaction, {
        userId,
        type: "debit",
        amountKobo: sellingPriceKobo,
        currency: "NGN",
        source: "data_purchase",
        reference: internalReference,
        actorType: "customer",
        actorId: userId,
      });

      transaction.create(txRef, {
        userId,
        countryCode: "NG",
        networkId: networkCode,
        planId,
        recipientPhoneE164,
        sellingPriceKobo,
        currency: "NGN",
        provider: adapter.providerName,
        providerReference: null,
        internalReference,
        idempotencyDocumentId: claim.documentId,
        status: "processing",
        createdAt: timestamp,
        updatedAt: timestamp,
      });
    });
  } catch (error) {
    if (error instanceof WalletError) {
      await firestore.runTransaction(async (transaction) => {
        await transitionCustomerOperation(transaction, claim, "failed", null);
      });
      throw new HttpsError(
        error.code === "insufficient_balance" ?
          "failed-precondition" :
          "permission-denied",
        error.message,
      );
    }
    throw error;
  }

  const outcome = await adapter.purchaseData({
    countryCode: "NG",
    currency: "NGN",
    internalReference,
    idempotencyKey: input.idempotencyKey,
    networkCode,
    providerPlanId,
    recipientPhoneE164,
    sellingPriceKobo,
  });

  const finalStatus =
    outcome.providerStatus === "successful" ?
      "successful" :
      outcome.providerStatus === "failed" ?
        "failed" :
        "reconciliation_required";

  const claimState =
    outcome.providerStatus === "successful" ?
      "succeeded" :
      outcome.providerStatus === "failed" ?
        "failed" :
        "reconciliation_required";

  await firestore.runTransaction(async (transaction) => {
    // Perform all reads before any writes inside the transaction.
    const idempotencyRef = await assertOperationProcessing(transaction, claim);
    const timestamp = FieldValue.serverTimestamp();

    if (outcome.providerStatus === "failed") {
      await applyWalletMutation(transaction, {
        userId,
        type: "refund",
        amountKobo: sellingPriceKobo,
        currency: "NGN",
        source: "data_purchase_failed",
        reference: `${internalReference}-REFUND`,
        actorType: "system",
        actorId: adapter.providerName,
      });
    }

    transaction.update(txRef, {
      providerReference: outcome.providerReference,
      status: finalStatus,
      updatedAt: timestamp,
    });

    const notificationRef = firestore.collection("notifications").doc();
    transaction.create(notificationRef, {
      userId,
      type: `data_${finalStatus}`,
      title:
        finalStatus === "successful" ?
          "Data bundle delivered" :
          finalStatus === "failed" ?
            "Data purchase failed (refunded)" :
            "Data pending confirmation",
      body:
        finalStatus === "successful" ?
          "Your data purchase succeeded." :
          finalStatus === "failed" ?
            "Your data purchase failed and your wallet was refunded." :
            "We are confirming delivery with the network. Do not retry.",
      data: {
        transactionId: txRef.id,
        internalReference,
        planId,
        sellingPriceKobo,
        currency: "NGN",
      },
      createdAt: timestamp,
      readAt: null,
    });

    appendAudit(transaction, {
      actorType: "provider",
      actorId: adapter.providerName,
      action: `data.${finalStatus}`,
      resourceType: "data_transactions",
      resourceId: txRef.id,
      metadata: {
        networkCode,
        planId,
        sellingPriceKobo,
        currency: "NGN",
        internalReference,
        providerReference: outcome.providerReference,
      },
    });

    queueOperationTransition(transaction, idempotencyRef, claimState, txRef.id);
  });

  return {
    transactionId: txRef.id,
    internalReference,
    status: finalStatus,
    message:
      finalStatus === "successful" ?
        "Data bundle delivered successfully." :
        finalStatus === "failed" ?
          "Purchase failed and wallet was refunded." :
          "Delivery is awaiting provider confirmation. Please do not retry.",
  };
}

/**
 * Security-critical callable endpoint for purchasing Nigerian data via VTpass.
 */
export const purchaseData = onCall(
  {
    ...securityCriticalCallableOptions,
    secrets: VTPASS_SECRETS,
  },
  async (request) => {
    requireFreshAppCheck(request);
    const userId = requireAuthenticatedUser(request);
    const body = (request.data ?? {}) as Record<string, unknown>;
    const idempotencyKey = requireIdempotencyKey(body.idempotencyKey);

    if (
      typeof body.planId !== "string" ||
      typeof body.recipientPhone !== "string"
    ) {
      throw new HttpsError(
        "invalid-argument",
        "planId and recipientPhone are required.",
      );
    }

    return purchaseDataCore(
      userId,
      {
        idempotencyKey,
        planId: body.planId,
        recipientPhone: body.recipientPhone,
      },
      createVtpassAdapter(),
    );
  },
);
