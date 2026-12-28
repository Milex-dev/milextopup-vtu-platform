import {FieldValue} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";

import {firestore} from "../firebase";
import {VtuProviderAdapter} from "../providers/contracts";
import {createVtpassAdapter, VTPASS_SECRETS} from "../providers/factory";
import {
  generateVtpassRequestId,
  VTPASS_AIRTIME_SERVICE_IDS,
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

const MIN_AIRTIME_KOBO = 5_000; // ₦50.00
const MAX_AIRTIME_KOBO = 5_000_000; // ₦50,000.00

export interface PurchaseAirtimeInput {
  idempotencyKey: string;
  networkCode: string;
  recipientPhone: string;
  amountKobo: number;
}

export interface VtuPurchaseResponse {
  transactionId: string;
  internalReference: string;
  status: "successful" | "failed" | "reconciliation_required" | "processing";
  message: string;
}

/**
 * Executes an idempotent, atomic airtime purchase:
 * 1. Claims idempotency key before touching money or calling VTpass.
 * 2. Atomically debits wallet and creates `airtime_transactions` as
 *    `processing`.
 * 3. Calls VTpass once. Never retries `pending` or `unknown` outcomes.
 * 4. On confirmed `failed`, atomically refunds wallet via a new ledger row.
 * 5. On `pending` or `unknown`, marks `reconciliation_required` for requery.
 * @param userId Authenticated Firebase UID.
 * @param input Validated purchase request.
 * @param adapter VTU provider adapter (VTpass).
 * @return Customer-safe purchase outcome.
 */
export async function purchaseAirtimeCore(
  userId: string,
  input: PurchaseAirtimeInput,
  adapter: VtuProviderAdapter,
): Promise<VtuPurchaseResponse> {
  const networkCode = input.networkCode.trim().toLowerCase();
  if (!VTPASS_AIRTIME_SERVICE_IDS[networkCode]) {
    throw new HttpsError("invalid-argument", "Unsupported mobile network.");
  }

  let amountKobo: number;
  let recipientPhoneE164: string;
  try {
    amountKobo = assertPositiveSafeKobo(input.amountKobo, "amountKobo");
    recipientPhoneE164 = normalizePhoneToE164(input.recipientPhone);
  } catch (error) {
    throw new HttpsError(
      "invalid-argument",
      error instanceof Error ? error.message : "Invalid airtime request.",
    );
  }

  if (amountKobo < MIN_AIRTIME_KOBO || amountKobo > MAX_AIRTIME_KOBO) {
    throw new HttpsError(
      "invalid-argument",
      "Airtime amount must be between ₦50 and ₦50,000.",
    );
  }

  const userSnap = await firestore.doc(`users/${userId}`).get();
  if (!userSnap.exists || userSnap.data()?.status !== "active") {
    throw new HttpsError(
      "permission-denied",
      "Your account is not active for purchases.",
    );
  }

  const claim = await claimCustomerOperation({
    userId,
    operation: "airtime_purchase",
    idempotencyKey: input.idempotencyKey,
    request: {
      amountKobo,
      currency: "NGN",
      networkCode,
      recipientPhoneE164,
    },
  });

  if (claim.resultReference) {
    return {
      transactionId: claim.resultReference,
      internalReference: claim.resultReference,
      status: claim.state,
      message:
        claim.state === "succeeded" ?
          "Airtime purchase completed." :
          claim.state === "failed" ?
            "Airtime purchase failed and was refunded." :
            "Airtime purchase is being confirmed. Do not retry.",
    } as VtuPurchaseResponse;
  }

  const internalReference = generateVtpassRequestId();
  const txRef = firestore.collection("airtime_transactions").doc();

  // Atomically debit wallet and record processing tx BEFORE calling VTpass.
  try {
    await firestore.runTransaction(async (transaction) => {
      const timestamp = FieldValue.serverTimestamp();

      await applyWalletMutation(transaction, {
        userId,
        type: "debit",
        amountKobo,
        currency: "NGN",
        source: "airtime_purchase",
        reference: internalReference,
        actorType: "customer",
        actorId: userId,
      });

      transaction.create(txRef, {
        userId,
        countryCode: "NG",
        networkId: networkCode,
        recipientPhoneE164,
        amountKobo,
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

  // Single provider call — never blindly retry on timeout or unknown status.
  const outcome = await adapter.purchaseAirtime({
    countryCode: "NG",
    currency: "NGN",
    internalReference,
    idempotencyKey: input.idempotencyKey,
    amountKobo,
    networkCode,
    recipientPhoneE164,
  });

  const mappedState =
    outcome.providerStatus === "successful" ?
      "succeeded" :
      outcome.providerStatus === "failed" ?
        "failed" :
        "reconciliation_required";

  const finalTxStatus =
    outcome.providerStatus === "successful" ?
      "successful" :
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
        amountKobo,
        currency: "NGN",
        source: "airtime_purchase_failed",
        reference: `${internalReference}-REFUND`,
        actorType: "system",
        actorId: adapter.providerName,
      });
    }

    transaction.update(txRef, {
      providerReference: outcome.providerReference,
      status: finalTxStatus,
      updatedAt: timestamp,
    });

    const notificationRef = firestore.collection("notifications").doc();
    transaction.create(notificationRef, {
      userId,
      type: `airtime_${finalTxStatus}`,
      title:
        finalTxStatus === "successful" ?
          "Airtime delivered" :
          finalTxStatus === "failed" ?
            "Airtime failed (refunded)" :
            "Airtime pending confirmation",
      body:
        finalTxStatus === "successful" ?
          "Your airtime purchase succeeded." :
          finalTxStatus === "failed" ?
            "Your airtime purchase failed and your wallet was refunded." :
            "We are confirming delivery with the network. Do not retry.",
      data: {
        transactionId: txRef.id,
        internalReference,
        amountKobo,
        currency: "NGN",
      },
      createdAt: timestamp,
      readAt: null,
    });

    appendAudit(transaction, {
      actorType: "provider",
      actorId: adapter.providerName,
      action: `airtime.${finalTxStatus}`,
      resourceType: "airtime_transactions",
      resourceId: txRef.id,
      metadata: {
        networkCode,
        amountKobo,
        currency: "NGN",
        internalReference,
        providerReference: outcome.providerReference,
      },
    });

    queueOperationTransition(
      transaction,
      idempotencyRef,
      mappedState,
      txRef.id,
    );
  });

  return {
    transactionId: txRef.id,
    internalReference,
    status: finalTxStatus,
    message:
      finalTxStatus === "successful" ?
        "Airtime delivered successfully." :
        finalTxStatus === "failed" ?
          "Purchase failed and wallet was refunded." :
          "Delivery is awaiting provider confirmation. Please do not retry.",
  };
}

/**
 * Security-critical callable endpoint for purchasing airtime via VTpass.
 */
export const purchaseAirtime = onCall(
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
      typeof body.networkCode !== "string" ||
      typeof body.recipientPhone !== "string" ||
      typeof body.amountKobo !== "number"
    ) {
      throw new HttpsError(
        "invalid-argument",
        "networkCode, recipientPhone, and integer amountKobo are required.",
      );
    }

    return purchaseAirtimeCore(
      userId,
      {
        idempotencyKey,
        networkCode: body.networkCode,
        recipientPhone: body.recipientPhone,
        amountKobo: body.amountKobo,
      },
      createVtpassAdapter(),
    );
  },
);
