import {FieldValue} from "firebase-admin/firestore";
import {logger} from "firebase-functions";
import {onUserCreated} from "firebase-functions/v2/identity";

import {FUNCTIONS_REGION} from "../config/runtime";
import {firestore} from "../firebase";

/**
 * Creates the minimum trusted records for a newly created Firebase Auth user.
 *
 * Auth background events have at-least-once delivery semantics. The Firestore
 * transaction and `create` calls make this safe to retry: an existing profile
 * or wallet is never overwritten. Virtual-account creation is intentionally
 * absent until a payment provider is selected and integrated.
 */
export const initializeCustomerAccount = onUserCreated(
  {region: FUNCTIONS_REGION},
  async (event) => {
    const user = event.data;
    const userRef = firestore.doc(`users/${user.uid}`);
    const walletRef = firestore.doc(`wallets/${user.uid}`);

    const result = await firestore.runTransaction(async (transaction) => {
      const [existingUser, existingWallet] = await Promise.all([
        transaction.get(userRef),
        transaction.get(walletRef),
      ]);

      const timestamp = FieldValue.serverTimestamp();
      let profileCreated = false;
      let walletCreated = false;

      if (!existingUser.exists) {
        transaction.create(userRef, {
          uid: user.uid,
          email: user.email ?? null,
          displayName: user.displayName ?? null,
          phoneNumber: user.phoneNumber ?? null,
          photoUrl: user.photoURL ?? null,
          status: "active",
          emailVerified: user.emailVerified,
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        profileCreated = true;
      }

      if (!existingWallet.exists) {
        transaction.create(walletRef, {
          userId: user.uid,
          balanceKobo: 0,
          currency: "NGN",
          status: "active",
          createdAt: timestamp,
          updatedAt: timestamp,
        });
        walletCreated = true;
      }

      return {profileCreated, walletCreated};
    });

    logger.info("Customer account initialization completed.", {
      uid: user.uid,
      ...result,
    });
  },
);
