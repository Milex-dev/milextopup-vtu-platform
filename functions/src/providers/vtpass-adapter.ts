import {randomBytes} from "node:crypto";

import {
  assertPositiveSafeKobo,
  e164ToNigerianLocal,
  koboToMajorUnitsString,
  parseMajorUnitsToKobo,
} from "../shared/money";
import {
  AirtimePurchaseRequest,
  DataPurchaseRequest,
  VtuDataPlanVariation,
  VtuProviderAdapter,
  VtuProviderResult,
  VtuTransactionStatusRequest,
} from "./contracts";
import {FetchLike} from "./monnify-adapter";

export const VTPASS_SANDBOX_BASE_URL = "https://sandbox.vtpass.com/api";
export const VTPASS_LIVE_BASE_URL = "https://vtpass.com/api";

export const VTPASS_AIRTIME_SERVICE_IDS: Readonly<Record<string, string>> = {
  "mtn": "mtn",
  "airtel": "airtel",
  "glo": "glo",
  "9mobile": "etisalat",
  "etisalat": "etisalat",
};

export const VTPASS_DATA_SERVICE_IDS: Readonly<Record<string, string>> = {
  "mtn": "mtn-data",
  "airtel": "airtel-data",
  "glo": "glo-data",
  "9mobile": "etisalat-data",
  "etisalat": "etisalat-data",
};

export interface VtpassConfig {
  apiKey: string;
  publicKey: string;
  secretKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

interface VtpassTransactionDetails {
  status?: string;
  transactionId?: string;
  response_description?: string;
}

interface VtpassPayResponse {
  code?: string;
  response_description?: string;
  requestId?: string;
  content?: {
    transactions?: VtpassTransactionDetails;
  };
}

interface VtpassVariationItem {
  variation_code?: string;
  name?: string;
  variation_amount?: string | number;
  fixedPrice?: string;
}

interface VtpassVariationsResponse {
  response_description?: string;
  content?: {
    variations?: VtpassVariationItem[];
    varations?: VtpassVariationItem[];
  };
}

/**
 * Generates a VTpass-compliant `request_id` prefixed with `YYYYMMDDHHmm` in
 * `Africa/Lagos` (GMT+1) followed by a cryptographically random suffix.
 * @param now Optional clock override for deterministic tests.
 * @return Unique VTpass `request_id`.
 */
export function generateVtpassRequestId(now: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  const parts = Object.fromEntries(
    formatter.formatToParts(now).map((part) => [part.type, part.value]),
  );
  const hour = parts.hour === "24" ? "00" : parts.hour;
  const prefix =
    `${parts.year}${parts.month}${parts.day}${hour}${parts.minute}`;
  const suffix = randomBytes(6).toString("hex");
  return `${prefix}mx${suffix}`;
}

/**
 * Maps a VTpass response into our strict provider-neutral status.
 * Any ambiguous code, timeout, or initiated/pending state is treated as
 * `pending` or `unknown` so the caller MUST reconcile rather than retry.
 * @param payload Parsed VTpass response body.
 * @return Normalized VTU result.
 */
export function mapVtpassResponse(
  payload: VtpassPayResponse,
): VtuProviderResult {
  const code = (payload.code ?? "").trim();
  const tx = payload.content?.transactions;
  const txStatus = (tx?.status ?? "").trim().toLowerCase();
  const providerReference = tx?.transactionId ?? payload.requestId ?? null;
  const message = payload.response_description ?? null;

  if (code === "000" && txStatus === "delivered") {
    return {
      providerReference,
      providerStatus: "successful",
      providerStatusMessage: message,
    };
  }

  if (
    code === "016" ||
    code === "040" ||
    txStatus === "failed" ||
    txStatus === "reversed"
  ) {
    return {
      providerReference,
      providerStatus: "failed",
      providerStatusMessage: message,
    };
  }

  if (
    code === "099" ||
    txStatus === "pending" ||
    txStatus === "initiated" ||
    (code === "000" && txStatus === "")
  ) {
    return {
      providerReference,
      providerStatus: "pending",
      providerStatusMessage: message,
    };
  }

  return {
    providerReference,
    providerStatus: "unknown",
    providerStatusMessage: message ?? `Unrecognized VTpass code: ${code}`,
  };
}

/**
 * Reads a required config string or throws immediately.
 * @param value Untrusted string value.
 * @param name Name of the config field.
 * @return Trimmed non-empty string.
 */
function requireConfig(value: string, name: string): string {
  if (!value || value.trim().length === 0) {
    throw new TypeError(`VTpass configuration "${name}" is required.`);
  }
  return value.trim();
}

/**
 * Resolves a neutral network code (e.g. `"9mobile"`) to a VTpass service ID.
 * @param table Airtime or data mapping table.
 * @param networkCode Lowercase or mixed-case network identifier.
 * @return VTpass `serviceID`.
 */
function resolveServiceId(
  table: Readonly<Record<string, string>>,
  networkCode: string,
): string {
  const key = networkCode.trim().toLowerCase();
  const serviceId = table[key];
  if (!serviceId) {
    throw new TypeError(`Unsupported VTpass network code: "${networkCode}".`);
  }
  return serviceId;
}

/**
 * Server-only VTpass implementation of `VtuProviderAdapter`.
 */
export class VtpassVtuAdapter implements VtuProviderAdapter {
  public readonly providerName = "vtpass";

  private readonly apiKey: string;
  private readonly publicKey: string;
  private readonly secretKey: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;

  /**
   * Creates a VTpass adapter from Secret Manager-backed configuration.
   * @param config VTpass credentials and environment options.
   */
  constructor(config: VtpassConfig) {
    this.apiKey = requireConfig(config.apiKey, "apiKey");
    this.publicKey = requireConfig(config.publicKey, "publicKey");
    this.secretKey = requireConfig(config.secretKey, "secretKey");
    this.baseUrl = (config.baseUrl ?? VTPASS_SANDBOX_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.timeoutMs = config.timeoutMs ?? 20_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  /**
   * Purchases Nigerian airtime via VTpass `POST /pay`.
   * Network timeouts return `unknown` so callers reconcile instead of retrying.
   * @param input Airtime purchase request.
   * @return Normalized VTU outcome.
   */
  async purchaseAirtime(
    input: AirtimePurchaseRequest,
  ): Promise<VtuProviderResult> {
    assertPositiveSafeKobo(input.amountKobo, "amountKobo");
    const serviceID = resolveServiceId(
      VTPASS_AIRTIME_SERVICE_IDS,
      input.networkCode,
    );
    const localPhone = e164ToNigerianLocal(input.recipientPhoneE164);

    return this.postTransaction("/pay", {
      request_id: input.internalReference,
      serviceID,
      amount: koboToMajorUnitsString(input.amountKobo),
      phone: localPhone,
    });
  }

  /**
   * Purchases a Nigerian data bundle via VTpass `POST /pay`.
   * Network timeouts return `unknown` so callers reconcile instead of retrying.
   * @param input Data purchase request with server-resolved `providerPlanId`.
   * @return Normalized VTU outcome.
   */
  async purchaseData(input: DataPurchaseRequest): Promise<VtuProviderResult> {
    assertPositiveSafeKobo(input.sellingPriceKobo, "sellingPriceKobo");
    const serviceID = resolveServiceId(
      VTPASS_DATA_SERVICE_IDS,
      input.networkCode,
    );
    const localPhone = e164ToNigerianLocal(input.recipientPhoneE164);
    const variationCode = input.providerPlanId.trim();
    if (!variationCode) {
      throw new TypeError(
        "providerPlanId (VTpass variation_code) is required.",
      );
    }

    return this.postTransaction("/pay", {
      request_id: input.internalReference,
      serviceID,
      billersCode: localPhone,
      variation_code: variationCode,
      phone: localPhone,
    });
  }

  /**
   * Checks the authoritative status of a prior VTpass purchase via `/requery`.
   * @param input Contains the original `internalReference` (`request_id`).
   * @return Normalized VTU status.
   */
  async getTransactionStatus(
    input: VtuTransactionStatusRequest,
  ): Promise<VtuProviderResult> {
    return this.postTransaction("/requery", {
      request_id: input.internalReference,
    });
  }

  /**
   * Retrieves the live data-plan variations for a Nigerian network.
   * Caller must separate supplier codes/prices into backend-only storage.
   * @param networkCode Network identifier (`mtn`, `airtel`, `glo`, `9mobile`).
   * @return Normalized list of plan variations.
   */
  async fetchDataPlanVariations(
    networkCode: string,
  ): Promise<VtuDataPlanVariation[]> {
    const serviceID = resolveServiceId(VTPASS_DATA_SERVICE_IDS, networkCode);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const url =
        `${this.baseUrl}/service-variations?serviceID=` +
        encodeURIComponent(serviceID);
      const response = await this.fetchImpl(url, {
        method: "GET",
        headers: {
          "api-key": this.apiKey,
          "public-key": this.publicKey,
        },
        signal: controller.signal,
      });

      if (!response.ok) {
        throw new Error(
          `VTpass service-variations failed with HTTP ${response.status}.`,
        );
      }

      const payload = (await response.json()) as VtpassVariationsResponse;
      const items =
        payload.content?.variations ?? payload.content?.varations ?? [];

      return items
        .filter(
          (item) =>
            typeof item.variation_code === "string" &&
            item.variation_code.trim().length > 0 &&
            typeof item.name === "string" &&
            item.variation_amount !== undefined,
        )
        .map((item) => ({
          providerPlanId: item.variation_code!.trim(),
          name: item.name!.trim(),
          supplierPriceKobo: parseMajorUnitsToKobo(item.variation_amount!),
          fixedPrice: String(item.fixedPrice ?? "Yes").toLowerCase() === "yes",
        }));
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Posts to `/pay` or `/requery`. Transport errors and invalid JSON become
   * `unknown` so no purchase is ever blindly retried after an uncertain call.
   * @param path `/pay` or `/requery`.
   * @param body JSON body to submit.
   * @return Normalized VTU result.
   */
  private async postTransaction(
    path: "/pay" | "/requery",
    body: Record<string, unknown>,
  ): Promise<VtuProviderResult> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: "POST",
        headers: {
          "api-key": this.apiKey,
          "secret-key": this.secretKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const payload = (await response.json()) as VtpassPayResponse;
      if (!response.ok && !payload.code) {
        return {
          providerReference: null,
          providerStatus: "unknown",
          providerStatusMessage: `VTpass HTTP ${response.status}`,
        };
      }

      return mapVtpassResponse(payload);
    } catch (error) {
      return {
        providerReference: null,
        providerStatus: "unknown",
        providerStatusMessage:
          error instanceof Error ? error.message : "VTpass transport error",
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
