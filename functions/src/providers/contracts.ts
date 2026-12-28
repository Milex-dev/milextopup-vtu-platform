/** Identifies the market context supplied to every provider operation. */
export interface ProviderOperationContext {
  countryCode: string;
  currency: string;
  internalReference: string;
  idempotencyKey: string;
}

/** A dedicated account obtained from a verified payment provider response. */
export interface DedicatedVirtualAccount {
  accountName: string;
  accountNumber: string;
  bankCode: string;
  bankName: string;
  currency: string;
  providerAccountId: string;
  providerName: string;
  status: "active" | "inactive" | "pending";
}

/** Parameters for requesting a customer's permanent virtual account. */
export interface CreateDedicatedVirtualAccountInput
  extends ProviderOperationContext {
  customerEmail: string;
  customerName: string;
  customerPhoneE164: string | null;
  userId: string;
  /** Optional 11-digit BVN passed in-memory only; never persisted or logged. */
  bvn?: string;
  /** Optional 11-digit NIN passed in-memory only; never persisted or logged. */
  nin?: string;
}

/** A payment event after signature checking and provider verification. */
export interface VerifiedIncomingPayment {
  amountKobo: number;
  currency: string;
  occurredAt: string;
  providerEventId: string;
  providerReference: string;
  providerStatus: "failed" | "pending" | "successful" | "unknown";
  virtualAccountProviderId: string;
}

/** Parameters used to verify a provider-originated incoming payment. */
export interface VerifyIncomingPaymentInput {
  providerEventId: string;
  providerReference: string;
  virtualAccountProviderId: string;
}

/**
 * The only payment-provider capabilities the application may depend on.
 * Credentials, signature handling, webhook parsing, and HTTP details stay in
 * the provider implementation and are never made available to Flutter.
 */
export interface PaymentProviderAdapter {
  readonly providerName: string;

  createDedicatedVirtualAccount(
    input: CreateDedicatedVirtualAccountInput,
  ): Promise<DedicatedVirtualAccount>;

  verifyIncomingPayment(
    input: VerifyIncomingPaymentInput,
  ): Promise<VerifiedIncomingPayment>;
}

/** A request to purchase airtime through the selected VTU provider. */
export interface AirtimePurchaseRequest extends ProviderOperationContext {
  amountKobo: number;
  networkCode: string;
  recipientPhoneE164: string;
}

/** A request to purchase one centrally managed data plan. */
export interface DataPurchaseRequest extends ProviderOperationContext {
  networkCode: string;
  providerPlanId: string;
  recipientPhoneE164: string;
  sellingPriceKobo: number;
}

/** A normalized data-plan variation returned from a VTU provider catalogue. */
export interface VtuDataPlanVariation {
  providerPlanId: string;
  name: string;
  supplierPriceKobo: number;
  fixedPrice: boolean;
}

/** A normalized outcome for an airtime or data provider operation. */
export interface VtuProviderResult {
  providerReference: string | null;
  providerStatus: "failed" | "pending" | "successful" | "unknown";
  providerStatusMessage: string | null;
}

/** Parameters to reconcile an uncertain provider operation. */
export interface VtuTransactionStatusRequest {
  internalReference: string;
  providerReference: string | null;
}

/**
 * The VTU provider boundary. Adapters must map their proprietary request and
 * response formats to these types, preserve our internal reference, and never
 * blindly retry an `unknown` result.
 */
export interface VtuProviderAdapter {
  readonly providerName: string;

  purchaseAirtime(input: AirtimePurchaseRequest): Promise<VtuProviderResult>;

  purchaseData(input: DataPurchaseRequest): Promise<VtuProviderResult>;

  getTransactionStatus(
    input: VtuTransactionStatusRequest,
  ): Promise<VtuProviderResult>;

  fetchDataPlanVariations?(
    networkCode: string,
  ): Promise<VtuDataPlanVariation[]>;
}
