import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import {createRequire} from "node:module";
import test from "node:test";

const require = createRequire(import.meta.url);
const {
  assertPositiveSafeKobo,
  e164ToNigerianLocal,
  koboToMajorUnitsString,
  normalizePhoneToE164,
  parseMajorUnitsToKobo,
} = require("../functions/lib/shared/money.js");
const {
  MonnifyPaymentAdapter,
  parseMonnifyWebhookEvent,
  verifyMonnifyWebhookSignature,
} = require("../functions/lib/providers/monnify-adapter.js");
const {
  VtpassVtuAdapter,
  generateVtpassRequestId,
  mapVtpassResponse,
} = require("../functions/lib/providers/vtpass-adapter.js");

function mockJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

test("parses and formats integer kobo without floating-point drift", () => {
  assert.equal(parseMajorUnitsToKobo("19.99"), 1999);
  assert.equal(parseMajorUnitsToKobo("1000"), 100000);
  assert.equal(parseMajorUnitsToKobo(250.5), 25050);
  assert.equal(koboToMajorUnitsString(1999), "19.99");
  assert.equal(koboToMajorUnitsString(0), "0.00");
  assert.equal(assertPositiveSafeKobo(500), 500);
  assert.throws(() => parseMajorUnitsToKobo("-10.00"));
  assert.throws(() => parseMajorUnitsToKobo("10.123"));
  assert.throws(() => assertPositiveSafeKobo(10.5));
  assert.throws(() => assertPositiveSafeKobo(0));
});

test("normalizes Nigerian phone numbers between local and E.164", () => {
  assert.equal(normalizePhoneToE164("08031234567"), "+2348031234567");
  assert.equal(normalizePhoneToE164("+234 803-123-4567"), "+2348031234567");
  assert.equal(normalizePhoneToE164("2348031234567"), "+2348031234567");
  assert.equal(e164ToNigerianLocal("+2348031234567"), "08031234567");
  assert.throws(() => e164ToNigerianLocal("+233201234567"));
});

test("verifies Monnify HMAC-SHA512 webhook signatures strictly", () => {
  const secret = "test-monnify-secret";
  const rawBody = Buffer.from(
    JSON.stringify({eventType: "SUCCESSFUL_TRANSACTION", eventData: {}}),
  );
  const validSig = createHmac("sha512", secret).update(rawBody).digest("hex");

  assert.equal(verifyMonnifyWebhookSignature(rawBody, validSig, secret), true);
  assert.equal(
    verifyMonnifyWebhookSignature(
      Buffer.from(rawBody.toString("utf8") + " "),
      validSig,
      secret,
    ),
    false,
  );
  assert.equal(verifyMonnifyWebhookSignature(rawBody, "bad-sig", secret), false);
  assert.equal(verifyMonnifyWebhookSignature(rawBody, undefined, secret), false);
});

test("parses Monnify SUCCESSFUL_TRANSACTION webhooks and ignores others", () => {
  const event = parseMonnifyWebhookEvent({
    eventType: "SUCCESSFUL_TRANSACTION",
    eventData: {
      transactionReference: "MNFY|12|34",
      paymentReference: "PAY-1",
      amountPaid: "1500.75",
      currency: "NGN",
      paidOn: "2026-12-21T19:00:00Z",
      product: {reference: "MXVA-user-1"},
    },
  });

  assert.deepEqual(event, {
    eventType: "SUCCESSFUL_TRANSACTION",
    providerEventId: "MNFY|12|34",
    providerReference: "MNFY|12|34",
    paymentReference: "PAY-1",
    virtualAccountProviderId: "MXVA-user-1",
    amountKobo: 150075,
    currency: "NGN",
    occurredAt: "2026-12-21T19:00:00Z",
  });

  assert.equal(
    parseMonnifyWebhookEvent({eventType: "SETTLEMENT_COMPLETED"}),
    null,
  );
});

test("Monnify adapter authenticates, creates reserved account, and verifies", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({url, init});
    if (url.endsWith("/api/v1/auth/login")) {
      return mockJsonResponse({
        requestSuccessful: true,
        responseBody: {accessToken: "tok-123", expiresIn: 3600},
      });
    }
    if (url.endsWith("/api/v2/bank-transfer/reserved-accounts")) {
      const body = JSON.parse(init.body);
      assert.equal(body.contractCode, "1234567890");
      assert.equal(body.bvn, "22222222222");
      return mockJsonResponse({
        requestSuccessful: true,
        responseBody: {
          accountReference: "MXVA-u1",
          currencyCode: "NGN",
          status: "ACTIVE",
          accounts: [
            {
              bankCode: "50515",
              bankName: "Moniepoint Microfinance Bank",
              accountNumber: "6000000001",
              accountName: "Test User",
            },
          ],
        },
      });
    }
    if (url.includes("/api/v2/merchant/transactions/query")) {
      assert.ok(url.includes("MNFY%7C12%7C34"));
      return mockJsonResponse({
        requestSuccessful: true,
        responseBody: {
          transactionReference: "MNFY|12|34",
          amountPaid: 2000,
          currency: "NGN",
          paymentStatus: "PAID",
          paidOn: "2026-12-21T19:00:00Z",
          product: {reference: "MXVA-u1"},
        },
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const adapter = new MonnifyPaymentAdapter({
    apiKey: "MK_TEST_KEY",
    secretKey: "TEST_SECRET",
    contractCode: "1234567890",
    fetchImpl,
  });

  const va = await adapter.createDedicatedVirtualAccount({
    countryCode: "NG",
    currency: "NGN",
    internalReference: "MXVA-u1",
    idempotencyKey: "key-123456789012345",
    userId: "u1",
    customerEmail: "user@example.com",
    customerName: "Test User",
    customerPhoneE164: "+2348031234567",
    bvn: "22222222222",
  });
  assert.equal(va.bankCode, "50515");
  assert.equal(va.status, "active");

  const verified = await adapter.verifyIncomingPayment({
    providerEventId: "MNFY|12|34",
    providerReference: "MNFY|12|34",
    virtualAccountProviderId: "MXVA-u1",
  });
  assert.equal(verified.amountKobo, 200000);
  assert.equal(verified.providerStatus, "successful");
  // Login called only once thanks to token caching.
  assert.equal(calls.length, 3);
});

test("VTpass generates Lagos-prefixed request_id and maps statuses safely", () => {
  const reqId = generateVtpassRequestId(new Date("2026-12-21T18:30:00Z"));
  // 18:30 UTC == 19:30 Africa/Lagos (GMT+1)
  assert.match(reqId, /^202612211930mx[a-f0-9]{12}$/);

  assert.equal(
    mapVtpassResponse({
      code: "000",
      content: {transactions: {status: "delivered", transactionId: "tx1"}},
    }).providerStatus,
    "successful",
  );
  assert.equal(
    mapVtpassResponse({
      code: "000",
      content: {transactions: {status: "pending"}},
    }).providerStatus,
    "pending",
  );
  assert.equal(mapVtpassResponse({code: "099"}).providerStatus, "pending");
  assert.equal(mapVtpassResponse({code: "016"}).providerStatus, "failed");
  assert.equal(mapVtpassResponse({code: "040"}).providerStatus, "failed");
  assert.equal(mapVtpassResponse({code: "015"}).providerStatus, "unknown");
});

test("VTpass adapter handles airtime, data, variations, requery, and timeout", async () => {
  const fetchImpl = async (url, init) => {
    if (url.includes("/service-variations?serviceID=etisalat-data")) {
      assert.equal(init.headers["public-key"], "PK_TEST");
      return mockJsonResponse({
        content: {
          variations: [
            {
              variation_code: "eti-1gb",
              name: "9mobile 1GB",
              variation_amount: "1000.00",
              fixedPrice: "Yes",
            },
          ],
        },
      });
    }
    if (url.endsWith("/pay")) {
      assert.equal(init.headers["secret-key"], "SK_TEST");
      const body = JSON.parse(init.body);
      if (body.serviceID === "mtn") {
        assert.equal(body.phone, "08031234567");
        assert.equal(body.amount, "500.00");
        return mockJsonResponse({
          code: "000",
          content: {transactions: {status: "delivered", transactionId: "vt-1"}},
        });
      }
      if (body.serviceID === "airtel-data") {
        throw new Error("socket hang up");
      }
    }
    if (url.endsWith("/requery")) {
      return mockJsonResponse({
        code: "000",
        content: {transactions: {status: "failed", transactionId: "vt-2"}},
      });
    }
    throw new Error(`Unexpected VTpass call: ${url}`);
  };

  const adapter = new VtpassVtuAdapter({
    apiKey: "AK_TEST",
    publicKey: "PK_TEST",
    secretKey: "SK_TEST",
    fetchImpl,
  });

  const variations = await adapter.fetchDataPlanVariations("9mobile");
  assert.equal(variations.length, 1);
  assert.equal(variations[0].supplierPriceKobo, 100000);

  const airtime = await adapter.purchaseAirtime({
    countryCode: "NG",
    currency: "NGN",
    internalReference: "202612211930mx000000000001",
    idempotencyKey: "key-123456789012345",
    amountKobo: 50000,
    networkCode: "mtn",
    recipientPhoneE164: "+2348031234567",
  });
  assert.equal(airtime.providerStatus, "successful");

  // Network timeout must return unknown (never blind retry).
  const timeoutResult = await adapter.purchaseData({
    countryCode: "NG",
    currency: "NGN",
    internalReference: "202612211930mx000000000002",
    idempotencyKey: "key-123456789012346",
    networkCode: "airtel",
    providerPlanId: "airt-1gb",
    recipientPhoneE164: "+2348031234567",
    sellingPriceKobo: 120000,
  });
  assert.equal(timeoutResult.providerStatus, "unknown");

  const requery = await adapter.getTransactionStatus({
    internalReference: "202612211930mx000000000002",
    providerReference: null,
  });
  assert.equal(requery.providerStatus, "failed");
});
