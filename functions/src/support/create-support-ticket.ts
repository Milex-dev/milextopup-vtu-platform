import {FieldValue} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";

import {firestore} from "../firebase";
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
} from "../shared/idempotency";

const ALLOWED_CATEGORIES = new Set([
  "account",
  "airtime",
  "data",
  "other",
  "payment",
  "wallet",
]);

const RELATED_TX_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{3,63}$/;

export interface CreateSupportTicketInput {
  idempotencyKey: string;
  subject: string;
  message: string;
  category: string;
  relatedTransactionId?: string | null;
}

export interface CreateSupportTicketResult {
  ticketId: string;
  status: "open";
}

/**
 * Validates and creates a customer support ticket atomically with idempotency
 * and a minimized audit entry (no raw message body stored in audit logs).
 * @param userId Authenticated Firebase UID.
 * @param input Untrusted ticket submission fields.
 * @return Created (or previously created) ticket ID and status.
 */
export async function createSupportTicketCore(
  userId: string,
  input: CreateSupportTicketInput,
): Promise<CreateSupportTicketResult> {
  const subject = input.subject.trim();
  const message = input.message.trim();
  const category = input.category.trim().toLowerCase();
  const rawRelatedId =
    typeof input.relatedTransactionId === "string" ?
      input.relatedTransactionId.trim() :
      "";
  const relatedTransactionId = rawRelatedId.length > 0 ? rawRelatedId : null;

  if (subject.length < 3 || subject.length > 120) {
    throw new HttpsError(
      "invalid-argument",
      "Subject must be between 3 and 120 characters.",
    );
  }
  if (message.length < 10 || message.length > 2000) {
    throw new HttpsError(
      "invalid-argument",
      "Message must be between 10 and 2000 characters.",
    );
  }
  if (!ALLOWED_CATEGORIES.has(category)) {
    throw new HttpsError(
      "invalid-argument",
      "Choose a valid support category.",
    );
  }
  if (
    relatedTransactionId !== null &&
    !RELATED_TX_PATTERN.test(relatedTransactionId)
  ) {
    throw new HttpsError(
      "invalid-argument",
      "Related transaction reference is invalid.",
    );
  }

  const userSnap = await firestore.doc(`users/${userId}`).get();
  if (!userSnap.exists) {
    throw new HttpsError(
      "failed-precondition",
      "Customer profile is not initialized yet.",
    );
  }

  const claim = await claimCustomerOperation({
    userId,
    operation: "support_ticket_create",
    idempotencyKey: input.idempotencyKey,
    request: {
      category,
      message,
      relatedTransactionId,
      subject,
    },
  });

  if (claim.state === "succeeded" && claim.resultReference) {
    return {ticketId: claim.resultReference, status: "open"};
  }
  if (claim.state !== "processing") {
    throw new HttpsError(
      "aborted",
      "This support submission cannot be replayed.",
    );
  }

  const ticketRef = firestore.collection("support_tickets").doc();

  return firestore.runTransaction(async (transaction) => {
    // Perform all reads before any writes inside the transaction.
    const idempotencyRef = await assertOperationProcessing(transaction, claim);
    const timestamp = FieldValue.serverTimestamp();

    transaction.create(ticketRef, {
      userId,
      subject,
      message,
      category,
      status: "open",
      relatedTransactionId,
      createdAt: timestamp,
      updatedAt: timestamp,
    });

    appendAudit(transaction, {
      actorType: "customer",
      actorId: userId,
      action: "support_ticket.created",
      resourceType: "support_tickets",
      resourceId: ticketRef.id,
      metadata: {
        category,
        hasRelatedTransaction: relatedTransactionId !== null,
      },
    });

    queueOperationTransition(
      transaction,
      idempotencyRef,
      "succeeded",
      ticketRef.id,
    );

    return {ticketId: ticketRef.id, status: "open" as const};
  });
}

/**
 * Security-critical callable endpoint for creating a customer support ticket.
 * Enforces Auth, fresh consumed App Check token, and bounded idempotency key.
 */
export const createSupportTicket = onCall(
  securityCriticalCallableOptions,
  async (request) => {
    requireFreshAppCheck(request);
    const userId = requireAuthenticatedUser(request);
    const body = (request.data ?? {}) as Record<string, unknown>;
    const idempotencyKey = requireIdempotencyKey(body.idempotencyKey);

    if (
      typeof body.subject !== "string" ||
      typeof body.message !== "string" ||
      typeof body.category !== "string"
    ) {
      throw new HttpsError(
        "invalid-argument",
        "subject, message, and category are required.",
      );
    }

    return createSupportTicketCore(userId, {
      idempotencyKey,
      subject: body.subject,
      message: body.message,
      category: body.category,
      relatedTransactionId:
        typeof body.relatedTransactionId === "string" ?
          body.relatedTransactionId :
          null,
    });
  },
);
