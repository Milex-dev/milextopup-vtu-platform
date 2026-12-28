import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";

import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from "firebase/firestore";

const projectId = process.env.GCLOUD_PROJECT || "your-firebase-project";
const rules = await readFile("firestore.rules", "utf8");

const testEnvironment = await initializeTestEnvironment({
  projectId,
  firestore: {
    host: "127.0.0.1",
    port: 8080,
    rules,
  },
});

function customer(uid) {
  return testEnvironment.authenticatedContext(uid).firestore();
}

function anonymousCustomer() {
  return testEnvironment.unauthenticatedContext().firestore();
}

async function seed(callback) {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    await callback(context.firestore());
  });
}

test.beforeEach(async () => {
  await testEnvironment.clearFirestore();
});

test.after(async () => {
  await testEnvironment.cleanup();
});

test("blocks unauthenticated catalogue access", async () => {
  await seed(async (db) => {
    await setDoc(doc(db, "networks/mtn-ng"), {active: true});
  });

  await assertFails(getDoc(doc(anonymousCustomer(), "networks/mtn-ng")));
});

test("allows a customer to read only their own profile and wallet", async () => {
  await seed(async (db) => {
    await setDoc(doc(db, "users/alice"), {
      uid: "alice",
      displayName: "Alice",
      status: "active",
      updatedAt: new Date(),
    });
    await setDoc(doc(db, "wallets/alice"), {
      userId: "alice",
      balanceKobo: 150000,
      currency: "NGN",
      status: "active",
    });
  });

  await assertSucceeds(getDoc(doc(customer("alice"), "users/alice")));
  await assertSucceeds(getDoc(doc(customer("alice"), "wallets/alice")));
  await assertFails(getDoc(doc(customer("bob"), "users/alice")));
  await assertFails(getDoc(doc(customer("bob"), "wallets/alice")));
});

test("blocks every client-side wallet balance change", async () => {
  await seed(async (db) => {
    await setDoc(doc(db, "wallets/alice"), {
      userId: "alice",
      balanceKobo: 150000,
      currency: "NGN",
      status: "active",
    });
  });

  await assertFails(updateDoc(doc(customer("alice"), "wallets/alice"), {
    balanceKobo: 999999999,
  }));
  await assertFails(setDoc(doc(customer("alice"), "wallets/alice"), {
    userId: "alice",
    balanceKobo: 999999999,
    currency: "NGN",
    status: "active",
  }));
});

test("allows only the approved customer profile fields to change", async () => {
  await seed(async (db) => {
    await setDoc(doc(db, "users/alice"), {
      uid: "alice",
      displayName: "Alice",
      phoneNumber: "+2348012345678",
      status: "active",
      emailVerified: false,
      updatedAt: new Date(),
    });
  });

  await assertSucceeds(updateDoc(doc(customer("alice"), "users/alice"), {
    displayName: "Alice Ade",
    updatedAt: serverTimestamp(),
  }));
  await assertFails(updateDoc(doc(customer("alice"), "users/alice"), {
    status: "suspended",
    updatedAt: serverTimestamp(),
  }));
});

test("requires ownership and an ownership filter for transaction history", async () => {
  await seed(async (db) => {
    await setDoc(doc(db, "wallet_transactions/wtx-alice"), {
      userId: "alice",
      type: "credit",
      amountKobo: 150000,
      status: "successful",
      createdAt: new Date(),
    });
    await setDoc(doc(db, "wallet_transactions/wtx-bob"), {
      userId: "bob",
      type: "credit",
      amountKobo: 250000,
      status: "successful",
      createdAt: new Date(),
    });
  });

  const aliceTransactions = collection(customer("alice"), "wallet_transactions");
  await assertSucceeds(getDoc(doc(customer("alice"), "wallet_transactions/wtx-alice")));
  await assertFails(getDoc(doc(customer("alice"), "wallet_transactions/wtx-bob")));
  await assertSucceeds(getDocs(query(
    aliceTransactions,
    where("userId", "==", "alice"),
  )));
  await assertFails(getDocs(aliceTransactions));
});

test("exposes only active customer catalogue records", async () => {
  await seed(async (db) => {
    await setDoc(doc(db, "data_plans/active-plan"), {active: true});
    await setDoc(doc(db, "data_plans/inactive-plan"), {active: false});
  });

  await assertSucceeds(getDoc(doc(customer("alice"), "data_plans/active-plan")));
  await assertFails(getDoc(doc(customer("alice"), "data_plans/inactive-plan")));

  const plans = collection(customer("alice"), "data_plans");
  await assertSucceeds(getDocs(query(plans, where("active", "==", true))));
  await assertFails(getDocs(plans));
});

test("allows a customer to mark only their own notification as read", async () => {
  await seed(async (db) => {
    await setDoc(doc(db, "notifications/alice-notification"), {
      userId: "alice",
      title: "Wallet funded",
      body: "Your wallet was funded.",
      readAt: null,
      createdAt: new Date(),
    });
  });

  await assertSucceeds(updateDoc(
    doc(customer("alice"), "notifications/alice-notification"),
    {readAt: serverTimestamp()},
  ));
  await assertFails(updateDoc(
    doc(customer("alice"), "notifications/alice-notification"),
    {title: "Forged title"},
  ));
  await assertFails(updateDoc(
    doc(customer("bob"), "notifications/alice-notification"),
    {readAt: serverTimestamp()},
  ));
});

test("blocks client creation of financial, provider, and administrative records", async () => {
  const alice = customer("alice");

  await assertFails(setDoc(doc(alice, "payment_transactions/fake-payment"), {
    userId: "alice",
    amountKobo: 100000,
    verificationStatus: "verified",
  }));
  await assertFails(setDoc(doc(alice, "wallet_transactions/fake-ledger-entry"), {
    userId: "alice",
    amountKobo: 100000,
    type: "credit",
  }));
  await assertFails(setDoc(doc(alice, "api_providers/fake-provider"), {
    status: "active",
  }));
  await assertFails(setDoc(doc(alice, "admin_users/alice"), {
    role: "super_admin",
  }));

  assert.ok(true);
});
