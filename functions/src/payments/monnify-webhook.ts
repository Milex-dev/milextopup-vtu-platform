import {createHash} from "node:crypto";

import {FieldValue} from "firebase-admin/firestore";
import {logger} from "firebase-functions";
import {onRequest} from "firebase-functions/v2/https";

import {FUNCTIONS_REGION} from "../config/runtime";
import {firestore} from "../firebase";
import {PaymentProviderAdapter} from "../providers/contracts";
import {
  createMonnifyAdapter,
  MONNIFY_SECRETS,
  monnifySecretKey,
} from "../providers/factory";
import {
  parseMonnifyWebhookEvent,
  verifyMonnifyWebhookSignature,
} from "../providers/monnify-adapter";
import {appendAudit} from "../shared/audit";
import {applyWalletMutation} from "../shared/wallet-ledger";

export interface WebhookProcessingResult {
  status:
    | "credited"
    | "duplicate"
    | "ignored"
    | "invalid_signature"
    | "not_successful"
    | "amount_mismatch"
    | "account_not_found";
  paymentId?: string;
}

/**
 * Deterministic webhook idempotency document ID scoped to provider + event ID.
 * @param provider Provider name.
 * @param providerEventId Provider-assigned event/transaction reference.
 * @return SHA-256 hex document ID.
 */
export function webhookDocumentId(
  provider: string,
  providerEventId: string,
): string {
  return createHash("sha256")
    .update(`${provider}\n${providerEventId}`)
    .digest("hex");
}

/**
 * Verifies a Monnify webhook signature, independently queries Monnify to
 * confirm payment status and integer-kobo amount, deduplicates atomically, and
 * credits the customer's wallet with full ledger, notification, and audit rows.
 * @param input Raw body, header signature, secret key, and payment adapter.
 * @return Processing outcome safe for HTTP response logging.
 */
export async function processMonnifyWebhookCore(input: {
  rawBody: Buffer;
  signatureHeader: string | undefined;
  secretKey: string;
  adapter: PaymentProviderAdapter;
}): Promise<WebhookProcessingResult> {
  if (
    !verifyMonnifyWebhookSignature(
      input.rawBody,
      input.signatureHeader,
      input.secretKey,
    )
  ) {
    return {status: "invalid_signature"};
  }

  const parsedPayload = JSON.parse(input.rawBody.toString("utf8")) as unknown;
  const event = parseMonnifyWebhookEvent(parsedPayload);
  if (event === null) {
    return {status: "ignored"};
  }

  const webhookId = webhookDocumentId(
    input.adapter.providerName,
    event.providerEventId,
  );
  const webhookRef = firestore.doc(`payment_webhooks/${webhookId}`);
  const payloadHash = createHash("sha256").update(input.rawBody).digest("hex");

  const existingWebhook = await webhookRef.get();
  if (
    existingWebhook.exists &&
    existingWebhook.data()?.processingResult === "credited"
  ) {
    return {status: "duplicate"};
  }

  // Independently verify payment with Monnify before touching any wallet.
  const verified = await input.adapter.verifyIncomingPayment({
    providerEventId: event.providerEventId,
    providerReference: event.providerReference,
    virtualAccountProviderId: event.virtualAccountProviderId,
  });

  if (verified.providerStatus !== "successful") {
    await webhookRef.set(
      {
        provider: input.adapter.providerName,
        eventId: event.providerEventId,
        payloadHash,
        verificationStatus: verified.providerStatus,
        processingResult: "not_successful",
        receivedAt: FieldValue.serverTimestamp(),
        processedAt: FieldValue.serverTimestamp(),
      },
      {merge: true},
    );
    return {status: "not_successful"};
  }

  if (
    verified.amountKobo !== event.amountKobo ||
    verified.currency !== event.currency
  ) {
    await webhookRef.set(
      {
        provider: input.adapter.providerName,
        eventId: event.providerEventId,
        payloadHash,
        verificationStatus: "mismatch",
        processingResult: "amount_mismatch",
        receivedAt: FieldValue.serverTimestamp(),
        processedAt: FieldValue.serverTimestamp(),
      },
      {merge: true},
    );
    return {status: "amount_mismatch"};
  }

  const vaQuery = await firestore
    .collection("virtual_accounts")
    .where("provider", "==", input.adapter.providerName)
    .where("providerAccountId", "==", verified.virtualAccountProviderId)
    .limit(1)
    .get();

  if (vaQuery.empty) {
    await webhookRef.set(
      {
        provider: input.adapter.providerName,
        eventId: event.providerEventId,
        payloadHash,
        verificationStatus: "verified",
        processingResult: "account_not_found",
        receivedAt: FieldValue.serverTimestamp(),
        processedAt: FieldValue.serverTimestamp(),
      },
      {merge: true},
    );
    return {status: "account_not_found"};
  }

  const userId = vaQuery.docs[0].data().userId as string;

  return firestore.runTransaction(async (transaction) => {
    const lockedWebhook = await transaction.get(webhookRef);
    if (
      lockedWebhook.exists &&
      lockedWebhook.data()?.processingResult === "credited"
    ) {
      return {status: "duplicate" as const};
    }

    const timestamp = FieldValue.serverTimestamp();
    const paymentRef = firestore.collection("payment_transactions").doc();

    const mutation = await applyWalletMutation(transaction, {
      userId,
      type: "credit",
      amountKobo: verified.amountKobo,
      currency: verified.currency,
      source: "monnify_virtual_account",
      reference: verified.providerReference,
      actorType: "provider",
      actorId: input.adapter.providerName,
    });

    transaction.create(paymentRef, {
      userId,
      amountKobo: verified.amountKobo,
      currency: verified.currency,
      provider: input.adapter.providerName,
      providerReference: verified.providerReference,
      virtualAccountReference: verified.virtualAccountProviderId,
      verificationStatus: "verified",
      ledgerTransactionId: mutation.ledgerId,
      createdAt: timestamp,
      verifiedAt: timestamp,
    });

    const notificationRef = firestore.collection("notifications").doc();
    transaction.create(notificationRef, {
      userId,
      type: "wallet_credited",
      title: "Wallet funded",
      body: "Your MilexTopup wallet has been credited.",
      data: {
        amountKobo: verified.amountKobo,
        currency: verified.currency,
        paymentId: paymentRef.id,
      },
      createdAt: timestamp,
      readAt: null,
    });

    transaction.set(webhookRef, {
      provider: input.adapter.providerName,
      eventId: event.providerEventId,
      payloadHash,
      verificationStatus: "verified",
      processingResult: "credited",
      paymentId: paymentRef.id,
      receivedAt: lockedWebhook.exists ?
        lockedWebhook.data()?.receivedAt ?? timestamp :
        timestamp,
      processedAt: timestamp,
    });

    appendAudit(transaction, {
      actorType: "provider",
      actorId: input.adapter.providerName,
      action: "payment.credited",
      resourceType: "payment_transactions",
      resourceId: paymentRef.id,
      metadata: {
        amountKobo: verified.amountKobo,
        currency: verified.currency,
        providerReference: verified.providerReference,
      },
    });

    return {status: "credited" as const, paymentId: paymentRef.id};
  });
}

/**
 * Public HTTPS webhook receiver for Monnify payment notifications.
 * Strictly validates HMAC-SHA512 over raw bytes before processing.
 */
export const monnifyWebhook = onRequest(
  {
    region: FUNCTIONS_REGION,
    secrets: MONNIFY_SECRETS,
  },
  async (req, res) => {
    if (req.method !== "POST") {
      res.status(405).send("Method Not Allowed");
      return;
    }

    try {
      const signature = req.header("monnify-signature");
      const result = await processMonnifyWebhookCore({
        rawBody: req.rawBody,
        signatureHeader: signature,
        secretKey: monnifySecretKey.value(),
        adapter: createMonnifyAdapter(),
      });

      if (result.status === "invalid_signature") {
        res.status(401).json({ok: false});
        return;
      }

      logger.info("Monnify webhook processed.", {status: result.status});
      res.status(200).json({ok: true, status: result.status});
    } catch (error) {
      logger.error("Monnify webhook processing failed.", {
        error: error instanceof Error ? error.message : "unknown error",
      });
      res.status(500).json({ok: false});
    }
  },
);
