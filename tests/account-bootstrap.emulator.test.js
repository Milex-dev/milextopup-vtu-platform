import assert from "node:assert/strict";
import test from "node:test";

import {initializeTestEnvironment} from "@firebase/rules-unit-testing";
import {doc, getDoc} from "firebase/firestore";

const projectId = process.env.GCLOUD_PROJECT || "your-firebase-project";
const testEnvironment = await initializeTestEnvironment({
  projectId,
  firestore: {
    host: "127.0.0.1",
    port: 8080,
  },
});

async function readBootstrapDocuments(uid) {
  let documents;
  return testEnvironment.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    const [profile, wallet, virtualAccount] = await Promise.all([
      getDoc(doc(db, `users/${uid}`)),
      getDoc(doc(db, `wallets/${uid}`)),
      getDoc(doc(db, `virtual_accounts/${uid}`)),
    ]);
    documents = {profile, wallet, virtualAccount};
  }).then(() => documents);
}

async function waitForBootstrap(uid, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const documents = await readBootstrapDocuments(uid);
    if (documents.profile.exists() && documents.wallet.exists()) {
      return documents;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  throw new Error("The account-bootstrap function did not finish within 15 seconds.");
}

test.after(async () => {
  await testEnvironment.cleanup();
});

test("creates a profile and zero-balance wallet for a new Auth user", async () => {
  const email = `bootstrap-${Date.now()}@example.test`;
  const response = await fetch(
    "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp?key=local-test-key",
    {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({
        email,
        password: "LocalTestOnly-123!",
        returnSecureToken: true,
      }),
    },
  );

  if (!response.ok) {
    throw new Error(`Authentication Emulator sign-up failed: ${await response.text()}`);
  }
  const {localId: uid} = await response.json();
  assert.equal(typeof uid, "string");

  const {profile, wallet, virtualAccount} = await waitForBootstrap(uid);

  assert.deepEqual(profile.data(), {
    uid,
    email,
    displayName: null,
    phoneNumber: null,
    photoUrl: null,
    status: "active",
    emailVerified: false,
    createdAt: profile.data().createdAt,
    updatedAt: profile.data().updatedAt,
  });
  assert.equal(wallet.data().userId, uid);
  assert.equal(wallet.data().balanceKobo, 0);
  assert.equal(wallet.data().currency, "NGN");
  assert.equal(wallet.data().status, "active");
  assert.equal(virtualAccount.exists(), false);
});
