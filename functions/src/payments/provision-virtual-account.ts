import {FieldValue} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";

import {firestore} from "../firebase";
import {PaymentProviderAdapter} from "../providers/contracts";
import {createMonnifyAdapter, MONNIFY_SECRETS} from "../providers/factory";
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

export interface ProvisionVirtualAccountRequest {
  idempotencyKey: string;
  bvn?: string;
  nin?: string;
}

export interface ProvisionVirtualAccountResult {
  accountName: string;
  accountNumber: string;
  bankCode: string;
  bankName: string;
  currency: string;
  provider: string;
  status: "active" | "inactive" | "pending";
}

/**
 * Provisions a customer's permanent dedicated virtual account via the
 * configured payment adapter (Monnify). Raw BVN/NIN are passed strictly
 * in-memory to the provider API and are never saved in Firestore or logged.
 * @param userId Authenticated Firebase UID.
 * @param payload Validated callable input.
 * @param adapter Payment provider implementation.
 * @return Customer-safe virtual account summary.
 */
export async function provisionVirtualAccountCore(
  userId: string,
  payload: ProvisionVirtualAccountRequest,
  adapter: PaymentProviderAdapter,
): Promise<ProvisionVirtualAccountResult> {
  const bvn = typeof payload.bvn === "string" ? payload.bvn.trim() : undefined;
  const nin = typeof payload.nin === "string" ? payload.nin.trim() : undefined;

  if (!bvn && !nin) {
    throw new HttpsError(
      "invalid-argument",
      "A valid 11-digit BVN or NIN is required to create a virtual account.",
    );
  }
  if (bvn && !/^\d{11}$/.test(bvn)) {
    throw new HttpsError("invalid-argument", "BVN must be 11 digits.");
  }
  if (nin && !/^\d{11}$/.test(nin)) {
    throw new HttpsError("invalid-argument", "NIN must be 11 digits.");
  }

  const vaRef = firestore.doc(`virtual_accounts/${userId}`);
  const existingVa = await vaRef.get();
  if (existingVa.exists) {
    const data = existingVa.data()!;
    return {
      accountName: data.accountName,
      accountNumber: data.accountNumber,
      bankCode: data.bankCode,
      bankName: data.bankName,
      currency: data.currency,
      provider: data.provider,
      status: data.status,
    };
  }

  const userSnap = await firestore.doc(`users/${userId}`).get();
  const userData = userSnap.data();
  if (!userSnap.exists || !userData || userData.status !== "active") {
    throw new HttpsError(
      "failed-precondition",
      "An active customer profile is required.",
    );
  }

  const customerEmail = (userData.email as string | null) ?? "";
  const customerName =
    ((userData.displayName as string | null) ?? "").trim() || customerEmail;
  if (!customerEmail) {
    throw new HttpsError(
      "failed-precondition",
      "An email address is required before creating a virtual account.",
    );
  }

  // Never include raw BVN/NIN in idempotency payload or audit metadata.
  const claim = await claimCustomerOperation({
    userId,
    operation: "virtual_account_provision",
    idempotencyKey: payload.idempotencyKey,
    request: {
      currency: "NGN",
      hasBvn: Boolean(bvn),
      hasNin: Boolean(nin),
      provider: adapter.providerName,
    },
  });

  if (claim.state === "succeeded") {
    const snap = await vaRef.get();
    if (snap.exists) {
      const data = snap.data()!;
      return {
        accountName: data.accountName,
        accountNumber: data.accountNumber,
        bankCode: data.bankCode,
        bankName: data.bankName,
        currency: data.currency,
        provider: data.provider,
        status: data.status,
      };
    }
  }

  const internalReference = `MXVA-${userId.slice(0, 12)}-${Date.now()}`;
  const created = await adapter.createDedicatedVirtualAccount({
    countryCode: "NG",
    currency: "NGN",
    internalReference,
    idempotencyKey: payload.idempotencyKey,
    userId,
    customerEmail,
    customerName,
    customerPhoneE164: (userData.phoneNumber as string | null) ?? null,
    bvn,
    nin,
  });

  await firestore.runTransaction(async (transaction) => {
    const [existing, idempotencyRef] = await Promise.all([
      transaction.get(vaRef),
      assertOperationProcessing(transaction, claim),
    ]);
    const timestamp = FieldValue.serverTimestamp();

    if (!existing.exists) {
      transaction.create(vaRef, {
        userId,
        accountNumber: created.accountNumber,
        bankName: created.bankName,
        bankCode: created.bankCode,
        accountName: created.accountName,
        provider: created.providerName,
        providerAccountId: created.providerAccountId,
        status: created.status,
        currency: created.currency,
        createdAt: timestamp,
        updatedAt: timestamp,
      });

      appendAudit(transaction, {
        actorType: "customer",
        actorId: userId,
        action: "virtual_account.provisioned",
        resourceType: "virtual_accounts",
        resourceId: userId,
        metadata: {
          provider: created.providerName,
          bankCode: created.bankCode,
          currency: created.currency,
          status: created.status,
        },
      });
    }

    queueOperationTransition(
      transaction,
      idempotencyRef,
      "succeeded",
      created.providerAccountId,
    );
  });

  return {
    accountName: created.accountName,
    accountNumber: created.accountNumber,
    bankCode: created.bankCode,
    bankName: created.bankName,
    currency: created.currency,
    provider: created.providerName,
    status: created.status,
  };
}

/**
 * Security-critical callable endpoint for provisioning a Monnify reserved
 * virtual account. Enforces Auth, App Check token consumption, and idempotency.
 */
export const provisionVirtualAccount = onCall(
  {
    ...securityCriticalCallableOptions,
    secrets: MONNIFY_SECRETS,
  },
  async (request) => {
    requireFreshAppCheck(request);
    const userId = requireAuthenticatedUser(request);
    const body = (request.data ?? {}) as Record<string, unknown>;
    const idempotencyKey = requireIdempotencyKey(body.idempotencyKey);

    return provisionVirtualAccountCore(
      userId,
      {
        idempotencyKey,
        bvn: typeof body.bvn === "string" ? body.bvn : undefined,
        nin: typeof body.nin === "string" ? body.nin : undefined,
      },
      createMonnifyAdapter(),
    );
  },
);
