import {createHash} from "node:crypto";

import {FieldValue, Transaction} from "firebase-admin/firestore";

import {firestore} from "../firebase";

export type CustomerOperation =
  | "airtime_purchase"
  | "data_purchase"
  | "support_ticket_create"
  | "virtual_account_provision"
  | "wallet_credit"
  | "wallet_debit";

export type IdempotencyState =
  | "failed"
  | "processing"
  | "reconciliation_required"
  | "succeeded";

export type TerminalIdempotencyState = Exclude<
  IdempotencyState,
  "processing"
>;

type CanonicalValue =
  | boolean
  | number
  | string
  | null
  | CanonicalValue[]
  | {[key: string]: CanonicalValue};

export interface CustomerOperationClaimInput {
  userId: string;
  operation: CustomerOperation;
  idempotencyKey: string;
  request: CanonicalValue;
}

export interface CustomerOperationClaim {
  documentId: string;
  state: IdempotencyState;
  resultReference: string | null;
}

/**
 * Represents a validation or state-transition error for an operation.
 */
export class IdempotencyError extends Error {
  /**
   * Creates an idempotency-domain error.
   * @param code A stable, safe-to-handle reason code.
   * @param message A developer-facing explanation of the failed operation.
   */
  constructor(
    public readonly code:
      | "invalid_idempotency_key"
      | "key_reused_with_different_request"
      | "missing_idempotency_record"
      | "invalid_idempotency_transition",
    message: string,
  ) {
    super(message);
    this.name = "IdempotencyError";
  }
}

/**
 * Creates deterministic JSON for supported primitive, array, and object input.
 * @param value The safe request payload value to serialize.
 * @return The canonical JSON representation.
 */
function canonicalize(value: CanonicalValue): string {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "string"
  ) {
    return JSON.stringify(value);
  }

  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError(
        "Idempotency request payloads cannot contain non-finite numbers.",
      );
    }
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalize(item)).join(",")}]`;
  }

  const entries = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalize(value[key])}`);
  return `{${entries.join(",")}}`;
}

/**
 * Ensures that a customer-supplied idempotency key has a safe bounded format.
 * @param idempotencyKey The opaque client-generated key to validate.
 * @return Nothing; throws when the key is invalid.
 */
function validateIdempotencyKey(idempotencyKey: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(idempotencyKey)) {
    throw new IdempotencyError(
      "invalid_idempotency_key",
      "The idempotency key must be 16-128 safe characters.",
    );
  }
}

/**
 * Hashes a deterministically serialized operation payload.
 * @param request The validated request payload to fingerprint.
 * @return A SHA-256 hexadecimal digest.
 */
export function fingerprintRequest(request: CanonicalValue): string {
  return createHash("sha256").update(canonicalize(request)).digest("hex");
}

/**
 * Derives a stable, non-sensitive idempotency document ID.
 * @param userId The authenticated Firebase user ID.
 * @param operation The server-defined customer operation name.
 * @param idempotencyKey The opaque client-generated key.
 * @return A SHA-256 hexadecimal document ID.
 */
export function idempotencyDocumentId(
  userId: string,
  operation: CustomerOperation,
  idempotencyKey: string,
): string {
  validateIdempotencyKey(idempotencyKey);
  return createHash("sha256")
    .update(`${userId}\n${operation}\n${idempotencyKey}`)
    .digest("hex");
}

/**
 * Claims a customer operation before any balance mutation or provider call.
 * A record left in `processing` is deliberately not retried automatically;
 * its later handler must reconcile the possible provider outcome first.
 * @param input The authenticated user, operation, key, and validated request.
 * @return The claimed record's ID, status, and any prior result reference.
 */
export async function claimCustomerOperation(
  input: CustomerOperationClaimInput,
): Promise<CustomerOperationClaim> {
  const documentId = idempotencyDocumentId(
    input.userId,
    input.operation,
    input.idempotencyKey,
  );
  const requestHash = fingerprintRequest(input.request);
  const reference = firestore.doc(`idempotency_keys/${documentId}`);

  return firestore.runTransaction(async (transaction) => {
    const existing = await transaction.get(reference);

    if (!existing.exists) {
      transaction.create(reference, {
        userId: input.userId,
        operation: input.operation,
        requestHash,
        status: "processing",
        resultReference: null,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return {documentId, state: "processing", resultReference: null};
    }

    const stored = existing.data();
    if (stored === undefined) {
      throw new IdempotencyError(
        "missing_idempotency_record",
        "The idempotency record cannot be read.",
      );
    }
    if (
      stored.userId !== input.userId ||
      stored.operation !== input.operation ||
      stored.requestHash !== requestHash
    ) {
      throw new IdempotencyError(
        "key_reused_with_different_request",
        "This idempotency key belongs to a different request.",
      );
    }

    return {
      documentId,
      state: stored.status as IdempotencyState,
      resultReference:
        (stored.resultReference as string | null | undefined) ?? null,
    };
  });
}

/**
 * Reads and verifies that an idempotency claim is still in `processing` state.
 * Call this during the read phase of a Firestore transaction when other writes
 * (such as wallet updates) must execute in the same transaction.
 * @param transaction Active Firestore transaction.
 * @param claim Idempotency claim to verify.
 * @return Document reference for finalizing in the write phase.
 */
export async function assertOperationProcessing(
  transaction: Transaction,
  claim: Pick<CustomerOperationClaim, "documentId">,
): Promise<FirebaseFirestore.DocumentReference> {
  const reference = firestore.doc(`idempotency_keys/${claim.documentId}`);
  const existing = await transaction.get(reference);

  if (!existing.exists) {
    throw new IdempotencyError(
      "missing_idempotency_record",
      "The idempotency record does not exist.",
    );
  }

  const stored = existing.data();
  if (stored?.status !== "processing") {
    throw new IdempotencyError(
      "invalid_idempotency_transition",
      "Only a processing idempotency record may be finalized.",
    );
  }

  return reference;
}

/**
 * Queues the terminal status update on an already-verified idempotency ref.
 * @param transaction Active Firestore transaction.
 * @param reference Document reference returned by `assertOperationProcessing`.
 * @param state Permitted non-processing terminal state.
 * @param resultReference Immutable resulting operation reference, if any.
 */
export function queueOperationTransition(
  transaction: Transaction,
  reference: FirebaseFirestore.DocumentReference,
  state: TerminalIdempotencyState,
  resultReference: string | null,
): void {
  transaction.update(reference, {
    status: state,
    resultReference,
    completedAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

/**
 * Moves a claimed operation out of `processing` inside the same transaction
 * that writes its ledger, wallet, transaction, and audit records.
 * @param transaction The transaction that commits the result and related state.
 * @param claim The idempotency claim to complete.
 * @param state The permitted non-processing terminal state.
 * @param resultReference The immutable resulting operation reference, if any.
 * @return A promise that resolves once the transition has been queued.
 */
export async function transitionCustomerOperation(
  transaction: Transaction,
  claim: Pick<CustomerOperationClaim, "documentId">,
  state: TerminalIdempotencyState,
  resultReference: string | null,
): Promise<void> {
  const reference = await assertOperationProcessing(transaction, claim);
  queueOperationTransition(transaction, reference, state, resultReference);
}
