import {FieldValue, Transaction} from "firebase-admin/firestore";

import {firestore} from "../firebase";

type AuditMetadataValue = boolean | number | string | null;

export interface AuditEntry {
  actorType: "admin" | "customer" | "provider" | "system";
  actorId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata?: Record<string, AuditMetadataValue>;
}

/**
 * Appends an immutable audit event inside the caller's existing Firestore
 * transaction. Metadata must be small, non-secret, and safe for authorized
 * operational review; never include a provider payload, credential, bank
 * account number, token, or raw personal data.
 * @param transaction The transaction that also writes the audited state change.
 * @param entry The non-sensitive description of the event to record.
 * @return The new immutable audit document ID.
 */
export function appendAudit(
  transaction: Transaction,
  entry: AuditEntry,
): string {
  const auditRef = firestore.collection("transaction_audits").doc();

  transaction.create(auditRef, {
    ...entry,
    metadata: entry.metadata ?? {},
    createdAt: FieldValue.serverTimestamp(),
  });

  return auditRef.id;
}
