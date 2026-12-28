import {createHmac, timingSafeEqual} from "node:crypto";

import {parseMajorUnitsToKobo} from "../shared/money";
import {
  CreateDedicatedVirtualAccountInput,
  DedicatedVirtualAccount,
  PaymentProviderAdapter,
  VerifiedIncomingPayment,
  VerifyIncomingPaymentInput,
} from "./contracts";

export const MONNIFY_SANDBOX_BASE_URL = "https://sandbox.monnify.com";
export const MONNIFY_LIVE_BASE_URL = "https://api.monnify.com";

export type FetchLike = typeof fetch;

export interface MonnifyConfig {
  apiKey: string;
  secretKey: string;
  contractCode: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: FetchLike;
}

export interface MonnifyWebhookEvent {
  eventType: string;
  providerEventId: string;
  providerReference: string;
  paymentReference: string;
  virtualAccountProviderId: string;
  amountKobo: number;
  currency: string;
  occurredAt: string;
}

interface MonnifyEnvelope<T> {
  requestSuccessful?: boolean;
  responseMessage?: string;
  responseCode?: string;
  responseBody?: T;
}

interface MonnifyAuthBody {
  accessToken?: string;
  expiresIn?: number;
}

interface MonnifyReservedAccountItem {
  bankCode?: string;
  bankName?: string;
  accountNumber?: string;
  accountName?: string;
}

interface MonnifyReservedAccountBody {
  accountReference?: string;
  accountName?: string;
  currencyCode?: string;
  status?: string;
  accounts?: MonnifyReservedAccountItem[];
}

interface MonnifyTransactionQueryBody {
  transactionReference?: string;
  paymentReference?: string;
  amountPaid?: number | string;
  totalPayable?: number | string;
  currency?: string;
  paymentStatus?: string;
  paidOn?: string;
  product?: {
    reference?: string;
    type?: string;
  };
}

/**
 * Verifies a Monnify webhook's `monnify-signature` header using constant-time
 * HMAC-SHA512 over the raw, unparsed request body bytes.
 * @param rawBody Exact raw request body bytes.
 * @param signatureHeader Value of the `monnify-signature` HTTP header.
 * @param secretKey Monnify client secret key.
 * @return True if the signature matches.
 */
export function verifyMonnifyWebhookSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  secretKey: string,
): boolean {
  if (!signatureHeader || !secretKey) {
    return false;
  }

  const normalized = signatureHeader.trim().toLowerCase();
  if (!/^[a-f0-9]{128}$/.test(normalized)) {
    return false;
  }

  const expectedHex = createHmac("sha512", secretKey)
    .update(rawBody)
    .digest("hex");

  return timingSafeEqual(
    Buffer.from(expectedHex, "hex"),
    Buffer.from(normalized, "hex"),
  );
}

/**
 * Parses and minimally validates a Monnify webhook payload.
 * Financial truth is still verified independently via `verifyIncomingPayment`.
 * @param payload Parsed JSON webhook payload.
 * @return Normalized event fields or null for unsupported event types.
 */
export function parseMonnifyWebhookEvent(
  payload: unknown,
): MonnifyWebhookEvent | null {
  if (!payload || typeof payload !== "object") {
    throw new TypeError("Monnify webhook payload must be an object.");
  }

  const root = payload as Record<string, unknown>;
  const eventType =
    typeof root.eventType === "string" ? root.eventType.trim() : "";
  if (eventType !== "SUCCESSFUL_TRANSACTION") {
    return null;
  }

  const eventData = root.eventData;
  if (!eventData || typeof eventData !== "object") {
    throw new TypeError("Monnify webhook eventData is missing.");
  }

  const data = eventData as Record<string, unknown>;
  const transactionReference = readNonEmptyString(
    data.transactionReference,
    "eventData.transactionReference",
  );
  const paymentReference =
    typeof data.paymentReference === "string" &&
    data.paymentReference.trim().length > 0 ?
      data.paymentReference.trim() :
      transactionReference;

  const product =
    data.product && typeof data.product === "object" ?
      (data.product as Record<string, unknown>) :
      null;
  const virtualAccountProviderId = readNonEmptyString(
    product?.reference,
    "eventData.product.reference",
  );

  const amountRaw = data.amountPaid;
  if (typeof amountRaw !== "number" && typeof amountRaw !== "string") {
    throw new TypeError("eventData.amountPaid is missing or invalid.");
  }

  const currency =
    typeof data.currency === "string" && data.currency.trim().length > 0 ?
      data.currency.trim().toUpperCase() :
      "NGN";
  const occurredAt =
    typeof data.paidOn === "string" && data.paidOn.trim().length > 0 ?
      data.paidOn.trim() :
      new Date().toISOString();

  return {
    eventType,
    providerEventId: transactionReference,
    providerReference: transactionReference,
    paymentReference,
    virtualAccountProviderId,
    amountKobo: parseMajorUnitsToKobo(amountRaw),
    currency,
    occurredAt,
  };
}

/**
 * Throws if a required string field is missing or blank.
 * @param value Untrusted field value.
 * @param fieldName Name of field for error reporting.
 * @return Trimmed non-empty string.
 */
function readNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new TypeError(`Monnify field ${fieldName} is required.`);
  }
  return value.trim();
}

/**
 * Maps a Monnify payment status into the provider-neutral contract.
 * @param status Raw Monnify `paymentStatus`.
 * @return Normalized status.
 */
function mapMonnifyPaymentStatus(
  status: string | undefined,
): VerifiedIncomingPayment["providerStatus"] {
  switch ((status ?? "").toUpperCase()) {
  case "PAID":
    return "successful";
  case "PENDING":
  case "PARTIALLY_PAID":
    return "pending";
  case "FAILED":
  case "EXPIRED":
  case "CANCELLED":
  case "REVERSED":
    return "failed";
  default:
    return "unknown";
  }
}

/**
 * Server-only Monnify implementation of `PaymentProviderAdapter`.
 */
export class MonnifyPaymentAdapter implements PaymentProviderAdapter {
  public readonly providerName = "monnify";

  private readonly apiKey: string;
  private readonly secretKey: string;
  private readonly contractCode: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchLike;
  private cachedToken: {value: string; expiresAtMs: number} | null = null;

  /**
   * Creates a Monnify adapter from Secret Manager-backed configuration.
   * @param config Monnify credentials and environment options.
   */
  constructor(config: MonnifyConfig) {
    this.apiKey = readNonEmptyString(config.apiKey, "apiKey");
    this.secretKey = readNonEmptyString(config.secretKey, "secretKey");
    this.contractCode = readNonEmptyString(config.contractCode, "contractCode");
    this.baseUrl = (config.baseUrl ?? MONNIFY_SANDBOX_BASE_URL).replace(
      /\/+$/,
      "",
    );
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  /**
   * Authenticates with Monnify and caches the bearer token briefly in memory.
   * @return A valid Monnify access token.
   */
  private async getAccessToken(): Promise<string> {
    if (this.cachedToken && Date.now() < this.cachedToken.expiresAtMs) {
      return this.cachedToken.value;
    }

    const basic = Buffer.from(`${this.apiKey}:${this.secretKey}`).toString(
      "base64",
    );
    const response = await this.requestJson<MonnifyAuthBody>(
      "POST",
      "/api/v1/auth/login",
      {Authorization: `Basic ${basic}`},
    );

    const token = response.accessToken;
    if (!token) {
      throw new Error("Monnify login response did not include accessToken.");
    }

    const ttlSeconds = Math.max(60, (response.expiresIn ?? 3600) - 120);
    this.cachedToken = {
      value: token,
      expiresAtMs: Date.now() + ttlSeconds * 1000,
    };
    return token;
  }

  /**
   * Creates a permanent dedicated reserved virtual account via Monnify v2.
   * BVN or NIN is forwarded in-memory only and never logged or stored.
   * @param input Customer details and internal reference.
   * @return Normalized dedicated virtual account.
   */
  async createDedicatedVirtualAccount(
    input: CreateDedicatedVirtualAccountInput,
  ): Promise<DedicatedVirtualAccount> {
    const bvn = input.bvn?.trim();
    const nin = input.nin?.trim();
    if (!bvn && !nin) {
      throw new TypeError(
        "Monnify reserved accounts require either a valid BVN or NIN.",
      );
    }
    if (bvn && !/^\d{11}$/.test(bvn)) {
      throw new TypeError("BVN must be exactly 11 digits.");
    }
    if (nin && !/^\d{11}$/.test(nin)) {
      throw new TypeError("NIN must be exactly 11 digits.");
    }

    const token = await this.getAccessToken();
    const body: Record<string, unknown> = {
      accountReference: input.internalReference,
      accountName: input.customerName,
      currencyCode: input.currency,
      contractCode: this.contractCode,
      customerEmail: input.customerEmail,
      customerName: input.customerName,
      getAllAvailableBanks: true,
    };
    if (bvn) {
      body.bvn = bvn;
    }
    if (nin) {
      body.nin = nin;
    }

    const data = await this.requestJson<MonnifyReservedAccountBody>(
      "POST",
      "/api/v2/bank-transfer/reserved-accounts",
      {Authorization: `Bearer ${token}`},
      body,
    );

    const primaryAccount = data.accounts?.find(
      (acct) =>
        typeof acct.accountNumber === "string" &&
        acct.accountNumber.trim().length > 0 &&
        typeof acct.bankName === "string" &&
        acct.bankName.trim().length > 0,
    );
    if (!primaryAccount?.accountNumber || !primaryAccount.bankName) {
      throw new Error(
        "Monnify did not return an active dedicated bank account.",
      );
    }

    const rawStatus = (data.status ?? "").toUpperCase();
    const status: DedicatedVirtualAccount["status"] =
      rawStatus === "ACTIVE" ?
        "active" :
        rawStatus === "PENDING" ?
          "pending" :
          "inactive";

    return {
      accountName: primaryAccount.accountName ?? input.customerName,
      accountNumber: primaryAccount.accountNumber.trim(),
      bankCode: (primaryAccount.bankCode ?? "").trim(),
      bankName: primaryAccount.bankName.trim(),
      currency: (data.currencyCode ?? input.currency).toUpperCase(),
      providerAccountId: (data.accountReference ?? input.internalReference)
        .trim(),
      providerName: this.providerName,
      status,
    };
  }

  /**
   * Independently verifies an incoming Monnify payment before wallet credit.
   * @param input Provider transaction reference and event identifiers.
   * @return Verified payment outcome in integer kobo.
   */
  async verifyIncomingPayment(
    input: VerifyIncomingPaymentInput,
  ): Promise<VerifiedIncomingPayment> {
    const token = await this.getAccessToken();
    const encodedRef = encodeURIComponent(input.providerReference);
    const data = await this.requestJson<MonnifyTransactionQueryBody>(
      "GET",
      `/api/v2/merchant/transactions/query?transactionReference=${encodedRef}`,
      {Authorization: `Bearer ${token}`},
    );

    const amountRaw = data.amountPaid;
    if (typeof amountRaw !== "number" && typeof amountRaw !== "string") {
      throw new Error("Monnify verify response omitted amountPaid.");
    }

    return {
      amountKobo: parseMajorUnitsToKobo(amountRaw),
      currency: (data.currency ?? "NGN").toUpperCase(),
      occurredAt: data.paidOn ?? new Date().toISOString(),
      providerEventId: input.providerEventId,
      providerReference: data.transactionReference ?? input.providerReference,
      providerStatus: mapMonnifyPaymentStatus(data.paymentStatus),
      virtualAccountProviderId:
        data.product?.reference ?? input.virtualAccountProviderId,
    };
  }

  /**
   * Executes a timed JSON request against Monnify and unwraps `responseBody`.
   * @param method HTTP method.
   * @param path API path beginning with `/`.
   * @param headers Additional request headers.
   * @param body Optional JSON request payload.
   * @return The unwrapped `responseBody`.
   */
  private async requestJson<T>(
    method: "GET" | "POST",
    path: string,
    headers: Record<string, string>,
    body?: Record<string, unknown>,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: {
          "Content-Type": "application/json",
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });

      const envelope = (await response.json()) as MonnifyEnvelope<T>;
      if (
        !response.ok ||
        envelope.requestSuccessful !== true ||
        envelope.responseBody === undefined
      ) {
        throw new Error(
          `Monnify request failed (${response.status}): ` +
            `${envelope.responseMessage ?? "unknown error"}`,
        );
      }

      return envelope.responseBody;
    } finally {
      clearTimeout(timer);
    }
  }
}
