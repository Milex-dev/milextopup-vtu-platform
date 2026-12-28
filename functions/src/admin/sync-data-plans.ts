import {FieldValue} from "firebase-admin/firestore";
import {HttpsError, onCall} from "firebase-functions/v2/https";

import {firestore} from "../firebase";
import {VtuProviderAdapter} from "../providers/contracts";
import {createVtpassAdapter, VTPASS_SECRETS} from "../providers/factory";
import {VTPASS_DATA_SERVICE_IDS} from "../providers/vtpass-adapter";
import {appendAudit} from "../shared/audit";
import {
  requireAuthenticatedUser,
  requireFreshAppCheck,
  securityCriticalCallableOptions,
} from "../shared/callable-guard";
import {assertPositiveSafeKobo} from "../shared/money";

const ALLOWED_ADMIN_ROLES = new Set(["super_admin", "operations"]);

const NETWORK_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  "mtn": "MTN",
  "airtel": "Airtel",
  "glo": "Glo",
  "9mobile": "9mobile",
};

const NETWORK_SORT_BASE: Readonly<Record<string, number>> = {
  "mtn": 100,
  "airtel": 200,
  "glo": 300,
  "9mobile": 400,
};

export interface SyncDataPlansInput {
  networks?: string[];
  markupKobo?: number;
  markupBps?: number;
}

export interface SyncDataPlansResult {
  networksSynced: string[];
  plansSynced: number;
  provider: string;
}

/**
 * Converts a provider variation code into a deterministic, safe document ID.
 * @param networkCode Normalized network identifier.
 * @param providerPlanId Provider-assigned variation code.
 * @return Firestore-safe document ID.
 */
function buildPlanDocId(networkCode: string, providerPlanId: string): string {
  const slug = providerPlanId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (!slug) {
    throw new TypeError(`Invalid variation code: "${providerPlanId}".`);
  }
  return `${networkCode}-${slug}`;
}

/**
 * Computes integer-kobo selling price with flat kobo and/or basis-point
 * markup. Strictly integer arithmetic (rounds up percentage markup by 1 kobo).
 * @param supplierCostKobo Positive integer supplier price in kobo.
 * @param markupKobo Optional flat integer kobo markup (>= 0).
 * @param markupBps Optional basis-point markup (100 bps = 1%, integer >= 0).
 * @return Selling price in positive integer kobo.
 */
export function computeSellingPriceKobo(
  supplierCostKobo: number,
  markupKobo = 0,
  markupBps = 0,
): number {
  const base = assertPositiveSafeKobo(supplierCostKobo, "supplierCostKobo");
  if (!Number.isSafeInteger(markupKobo) || markupKobo < 0) {
    throw new TypeError("markupKobo must be a non-negative safe integer.");
  }
  if (!Number.isSafeInteger(markupBps) || markupBps < 0 || markupBps > 5000) {
    throw new TypeError(
      "markupBps must be an integer between 0 and 5000 (50%).",
    );
  }
  const pctMarkup =
    markupBps === 0 ? 0 : Math.ceil((base * markupBps) / 10000);
  const total = base + markupKobo + pctMarkup;
  if (!Number.isSafeInteger(total)) {
    throw new RangeError("Computed selling price exceeds safe integer kobo.");
  }
  return total;
}

/**
 * Extracts a concise data-size label (e.g. "1.5GB", "500MB") when present.
 * @param name Human-readable plan name from VTpass.
 * @return Extracted size label or the original name.
 */
function extractDataSize(name: string): string {
  const match = /\b\d+(?:\.\d+)?\s?(?:MB|GB|TB)\b/i.exec(name);
  return match ? match[0].replace(/\s+/g, "").toUpperCase() : name;
}

/**
 * Extracts a concise validity phrase (e.g. "30 Days", "7 Days") when present.
 * @param name Human-readable plan name from VTpass.
 * @return Extracted validity phrase or `"Standard"`.
 */
function extractValidity(name: string): string {
  const pattern =
    /\b(\d+\s?(?:hour|hours|hr|hrs|day|days|week|weeks|month|months|year))\b/i;
  const match = pattern.exec(name);
  if (match) {
    return match[1];
  }
  if (/monthly/i.test(name)) {
    return "30 days";
  }
  if (/weekly/i.test(name)) {
    return "7 days";
  }
  if (/daily/i.test(name)) {
    return "1 day";
  }
  return "Standard";
}

/**
 * Verifies both Firebase custom claim (`admin === true`) AND an active
 * `admin_users/{uid}` Firestore record before running an admin command.
 * @param userId Authenticated Firebase UID.
 * @param claims Decoded Firebase Auth custom claims.
 */
export async function assertActiveAdmin(
  userId: string,
  claims: Record<string, unknown>,
): Promise<void> {
  if (claims.admin !== true) {
    throw new HttpsError(
      "permission-denied",
      "Administrator privileges are required.",
    );
  }

  const adminSnap = await firestore.doc(`admin_users/${userId}`).get();
  const data = adminSnap.data();
  if (
    !adminSnap.exists ||
    !data ||
    data.status !== "active" ||
    !ALLOWED_ADMIN_ROLES.has(String(data.role ?? ""))
  ) {
    throw new HttpsError(
      "permission-denied",
      "Active administrator account record is required.",
    );
  }
}

/**
 * Synchronizes active VTpass data-plan variations into Firestore:
 * - `networks/{networkCode}` (customer-readable active networks)
 * - `data_plans/{planId}` (customer-readable selling price only; NO supplier
 *   cost or `variation_code`)
 * - `provider_data_plans/{planId}` (backend-only supplier code & cost)
 * @param adminUid Verified active admin UID.
 * @param claims Firebase Auth custom claims.
 * @param input Network filter and integer markup options.
 * @param adapter VTU provider adapter implementing `fetchDataPlanVariations`.
 * @return Summary of synced networks and plan count.
 */
export async function syncDataPlansCore(
  adminUid: string,
  claims: Record<string, unknown>,
  input: SyncDataPlansInput,
  adapter: VtuProviderAdapter,
): Promise<SyncDataPlansResult> {
  await assertActiveAdmin(adminUid, claims);

  if (typeof adapter.fetchDataPlanVariations !== "function") {
    throw new HttpsError(
      "unimplemented",
      "Configured VTU provider does not support variation sync.",
    );
  }

  const rawNetworks =
    input.networks && input.networks.length > 0 ?
      input.networks :
      Object.keys(NETWORK_DISPLAY_NAMES);
  const networks = [...new Set(rawNetworks.map((n) => n.trim().toLowerCase()))];

  for (const net of networks) {
    if (!VTPASS_DATA_SERVICE_IDS[net] || !NETWORK_DISPLAY_NAMES[net]) {
      throw new HttpsError(
        "invalid-argument",
        `Unsupported network code: "${net}".`,
      );
    }
  }

  const markupKobo = input.markupKobo ?? 0;
  const markupBps = input.markupBps ?? 0;
  try {
    computeSellingPriceKobo(100, markupKobo, markupBps);
  } catch (error) {
    throw new HttpsError(
      "invalid-argument",
      error instanceof Error ? error.message : "Invalid markup configuration.",
    );
  }

  let plansSynced = 0;

  for (const networkCode of networks) {
    const variations = await adapter.fetchDataPlanVariations(networkCode);
    const batch = firestore.batch();
    const timestamp = FieldValue.serverTimestamp();
    const baseSort = NETWORK_SORT_BASE[networkCode] ?? 500;

    batch.set(
      firestore.doc(`networks/${networkCode}`),
      {
        countryCode: "NG",
        networkCode,
        displayName: NETWORK_DISPLAY_NAMES[networkCode],
        active: true,
        sortOrder: Math.floor(baseSort / 100),
        updatedAt: timestamp,
      },
      {merge: true},
    );

    variations.forEach((variation, index) => {
      if (variation.supplierPriceKobo <= 0) {
        return;
      }
      const planId = buildPlanDocId(networkCode, variation.providerPlanId);
      const sellingPriceKobo = computeSellingPriceKobo(
        variation.supplierPriceKobo,
        markupKobo,
        markupBps,
      );

      // Customer-readable catalogue: no supplier cost or variation_code.
      batch.set(
        firestore.doc(`data_plans/${planId}`),
        {
          countryCode: "NG",
          networkId: networkCode,
          name: variation.name,
          dataSize: extractDataSize(variation.name),
          validity: extractValidity(variation.name),
          sellingPriceKobo,
          currency: "NGN",
          active: true,
          sortOrder: baseSort + index,
          updatedAt: timestamp,
        },
        {merge: true},
      );

      // Backend-only mapping table for fulfilment.
      batch.set(
        firestore.doc(`provider_data_plans/${planId}`),
        {
          provider: adapter.providerName,
          providerPlanId: variation.providerPlanId,
          supplierCostKobo: variation.supplierPriceKobo,
          fixedPrice: variation.fixedPrice,
          active: true,
          updatedAt: timestamp,
        },
        {merge: true},
      );

      plansSynced++;
    });

    await batch.commit();
  }

  await firestore.runTransaction(async (transaction) => {
    appendAudit(transaction, {
      actorType: "admin",
      actorId: adminUid,
      action: "catalogue.data_plans_synced",
      resourceType: "data_plans",
      resourceId: networks.join(","),
      metadata: {
        provider: adapter.providerName,
        plansSynced,
        markupKobo,
        markupBps,
      },
    });
  });

  return {
    networksSynced: networks,
    plansSynced,
    provider: adapter.providerName,
  };
}

/**
 * Admin-only callable endpoint to sync VTpass data plans into Firestore.
 */
export const syncDataPlans = onCall(
  {
    ...securityCriticalCallableOptions,
    secrets: VTPASS_SECRETS,
  },
  async (request) => {
    requireFreshAppCheck(request);
    const adminUid = requireAuthenticatedUser(request);
    const body = (request.data ?? {}) as Record<string, unknown>;
    const claims = (request.auth?.token ?? {}) as Record<string, unknown>;

    const networks = Array.isArray(body.networks) ?
      body.networks.filter((item): item is string => typeof item === "string") :
      undefined;

    return syncDataPlansCore(
      adminUid,
      claims,
      {
        networks,
        markupKobo:
          typeof body.markupKobo === "number" ? body.markupKobo : undefined,
        markupBps:
          typeof body.markupBps === "number" ? body.markupBps : undefined,
      },
      createVtpassAdapter(),
    );
  },
);
