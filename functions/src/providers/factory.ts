import {defineSecret, defineString} from "firebase-functions/params";

import {
  MONNIFY_SANDBOX_BASE_URL,
  MonnifyPaymentAdapter,
} from "../providers/monnify-adapter";
import {
  VTPASS_SANDBOX_BASE_URL,
  VtpassVtuAdapter,
} from "../providers/vtpass-adapter";

/** Monnify secrets stored exclusively in Google Cloud Secret Manager. */
export const monnifyApiKey = defineSecret("MONNIFY_API_KEY");
export const monnifySecretKey = defineSecret("MONNIFY_SECRET_KEY");
export const monnifyContractCode = defineSecret("MONNIFY_CONTRACT_CODE");
export const monnifyBaseUrl = defineString("MONNIFY_BASE_URL", {
  default: MONNIFY_SANDBOX_BASE_URL,
});

/** VTpass secrets stored exclusively in Google Cloud Secret Manager. */
export const vtpassApiKey = defineSecret("VTPASS_API_KEY");
export const vtpassPublicKey = defineSecret("VTPASS_PUBLIC_KEY");
export const vtpassSecretKey = defineSecret("VTPASS_SECRET_KEY");
export const vtpassBaseUrl = defineString("VTPASS_BASE_URL", {
  default: VTPASS_SANDBOX_BASE_URL,
});

export const MONNIFY_SECRETS = [
  monnifyApiKey,
  monnifySecretKey,
  monnifyContractCode,
];

export const VTPASS_SECRETS = [
  vtpassApiKey,
  vtpassPublicKey,
  vtpassSecretKey,
];

/**
 * Instantiates the configured Monnify adapter from Secret Manager params.
 * @return Ready-to-use `MonnifyPaymentAdapter`.
 */
export function createMonnifyAdapter(): MonnifyPaymentAdapter {
  return new MonnifyPaymentAdapter({
    apiKey: monnifyApiKey.value(),
    secretKey: monnifySecretKey.value(),
    contractCode: monnifyContractCode.value(),
    baseUrl: monnifyBaseUrl.value(),
  });
}

/**
 * Instantiates the configured VTpass adapter from Secret Manager params.
 * @return Ready-to-use `VtpassVtuAdapter`.
 */
export function createVtpassAdapter(): VtpassVtuAdapter {
  return new VtpassVtuAdapter({
    apiKey: vtpassApiKey.value(),
    publicKey: vtpassPublicKey.value(),
    secretKey: vtpassSecretKey.value(),
    baseUrl: vtpassBaseUrl.value(),
  });
}
