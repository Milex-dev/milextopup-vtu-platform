import {FieldValue, Transaction} from "firebase-admin/firestore";

import {firestore} from "../firebase";
import {appendAudit} from "./audit";
import {assertPositiveSafeKobo} from "./money";

export type WalletLedgerType = "credit" | "debit" | "refund" | "reversal";

export interface ApplyWalletMutationInput {
  userId: string;
  type: WalletLedgerType;
  amountKobo: number;
  currency: string;
  source: string;
  reference: string;
  actorType: "admin" | "customer" | "provider" | "system";
  actorId: string;
}

export interface WalletMutationResult {
  ledgerId: string;
  balanceBeforeKobo: number;
  balanceAfterKobo: number;
}

/**
 * Represents a rejected wallet state or balance violation.
 */
export class WalletError extends Error {
  /**
   * Creates a typed wallet-domain error.
   * @param code Stable domain error code.
   * @param message Safe description for logs/callers.
   */
  constructor(
    public readonly code:
      | "wallet_not_found"
      | "wallet_inactive"
      | "currency_mismatch"
      | "insufficient_balance",
    message: string,
  ) {
    super(message);
    this.name = "WalletError";
  }
}

/**
 * Atomically updates `wallets/{uid}` inside an existing Firestore transaction,
 * inserts an immutable `wallet_transactions` ledger row, and appends an audit
 * entry. Never alters previous ledger rows.
 * @param transaction Active Firestore transaction.
 * @param input Mutation details in positive integer kobo.
 * @return Ledger ID and before/after balances.
 */
export async function applyWalletMutation(
  transaction: Transaction,
  input: ApplyWalletMutationInput,
): Promise<WalletMutationResult> {
  const amountKobo = assertPositiveSafeKobo(input.amountKobo, "amountKobo");
  const walletRef = firestore.doc(`wallets/${input.userId}`);
  const walletSnapshot = await transaction.get(walletRef);

  if (!walletSnapshot.exists) {
    throw new WalletError("wallet_not_found", "Customer wallet not found.");
  }

  const wallet = walletSnapshot.data();
  if (!wallet || wallet.status !== "active") {
    throw new WalletError(
      "wallet_inactive",
      "Customer wallet is not active.",
    );
  }
  if (wallet.currency !== input.currency) {
    throw new WalletError(
      "currency_mismatch",
      "Wallet currency does not match transaction currency.",
    );
  }

  const balanceBeforeKobo = wallet.balanceKobo as number;
  if (!Number.isSafeInteger(balanceBeforeKobo)) {
    throw new Error("Wallet balanceKobo is not a safe integer.");
  }

  const isDebit = input.type === "debit";
  const balanceAfterKobo = isDebit ?
    balanceBeforeKobo - amountKobo :
    balanceBeforeKobo + amountKobo;

  if (balanceAfterKobo < 0) {
    throw new WalletError(
      "insufficient_balance",
      "Insufficient wallet balance for this transaction.",
    );
  }

  const timestamp = FieldValue.serverTimestamp();
  const ledgerRef = firestore.collection("wallet_transactions").doc();

  transaction.update(walletRef, {
    balanceKobo: balanceAfterKobo,
    updatedAt: timestamp,
  });

  transaction.create(ledgerRef, {
    userId: input.userId,
    type: input.type,
    amountKobo,
    currency: input.currency,
    source: input.source,
    reference: input.reference,
    balanceBeforeKobo,
    balanceAfterKobo,
    status: "completed",
    createdAt: timestamp,
  });

  appendAudit(transaction, {
    actorType: input.actorType,
    actorId: input.actorId,
    action: `wallet.${input.type}`,
    resourceType: "wallet_transactions",
    resourceId: ledgerRef.id,
    metadata: {
      currency: input.currency,
      amountKobo,
      balanceBeforeKobo,
      balanceAfterKobo,
      reference: input.reference,
      source: input.source,
    },
  });

  return {
    ledgerId: ledgerRef.id,
    balanceBeforeKobo,
    balanceAfterKobo,
  };
}
