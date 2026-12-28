const E164_PATTERN = /^\+[1-9]\d{7,14}$/;
const NG_LOCAL_PATTERN = /^0[789][01]\d{8}$/;
const NG_INTL_DIGITS_PATTERN = /^234[789][01]\d{8}$/;
const NG_E164_PATTERN = /^\+234([789][01]\d{8})$/;
const DECIMAL_MONEY_PATTERN = /^\d+(?:\.\d{1,2})?$/;

/**
 * Validates that a monetary amount is a safe integer kobo value.
 * @param amountKobo Untrusted numeric value to validate.
 * @param label Field name for error messages.
 * @return The validated safe integer kobo value.
 */
export function assertPositiveSafeKobo(
  amountKobo: unknown,
  label = "amountKobo",
): number {
  if (
    typeof amountKobo !== "number" ||
    !Number.isSafeInteger(amountKobo) ||
    amountKobo <= 0
  ) {
    throw new TypeError(`${label} must be a positive safe integer in kobo.`);
  }
  return amountKobo;
}

/**
 * Parses a Naira (or similar 2-decimal major-unit) value into integer kobo
 * strictly via string arithmetic so floating-point rounding never occurs.
 * Rejects negative values and values with more than 2 decimal places.
 * @param value Numeric or string major-unit amount from a provider API.
 * @return Integer kobo value.
 */
export function parseMajorUnitsToKobo(value: number | string): number {
  const raw = typeof value === "number" ? value.toString() : value.trim();
  if (!DECIMAL_MONEY_PATTERN.test(raw)) {
    throw new TypeError(`Invalid monetary amount: "${raw}".`);
  }

  const [wholePart, fractionPart = ""] = raw.split(".");
  const paddedFraction = fractionPart.padEnd(2, "0");
  const koboDigits = `${wholePart}${paddedFraction}`.replace(/^0+/, "") || "0";
  const maxSafeDigits = String(Number.MAX_SAFE_INTEGER);

  if (
    koboDigits.length > maxSafeDigits.length ||
    (koboDigits.length === maxSafeDigits.length && koboDigits > maxSafeDigits)
  ) {
    throw new RangeError(
      `Monetary amount exceeds safe integer kobo: "${raw}".`,
    );
  }
  return Number(koboDigits);
}

/**
 * Formats integer kobo into an exact 2-decimal Naira numeric string
 * (e.g. `125050` -> `"1250.50"`) without floating-point division.
 * @param kobo Positive or zero integer kobo value.
 * @return Exact decimal major-unit string.
 */
export function koboToMajorUnitsString(kobo: number): string {
  if (!Number.isSafeInteger(kobo) || kobo < 0) {
    throw new TypeError("kobo must be a non-negative safe integer.");
  }
  const whole = Math.floor(kobo / 100);
  const remainder = String(kobo % 100).padStart(2, "0");
  return `${whole}.${remainder}`;
}

/**
 * Normalizes a Nigerian local/international or general E.164 phone number.
 * @param input User-supplied phone number string.
 * @return Normalized E.164 phone number (e.g. `"+2348031234567"`).
 */
export function normalizePhoneToE164(input: string): string {
  const cleaned = input.trim().replace(/[\s\-()]/g, "");
  if (NG_LOCAL_PATTERN.test(cleaned)) {
    return `+234${cleaned.slice(1)}`;
  }
  if (NG_INTL_DIGITS_PATTERN.test(cleaned)) {
    return `+${cleaned}`;
  }
  if (E164_PATTERN.test(cleaned)) {
    return cleaned;
  }
  throw new TypeError("Recipient phone number is not valid.");
}

/**
 * Converts a Nigerian E.164 phone number (`+2348031234567`) into the 11-digit
 * local format (`08031234567`) required by Nigerian VTU gateways like VTpass.
 * @param phoneE164 Normalized E.164 phone number.
 * @return 11-digit Nigerian local phone number.
 */
export function e164ToNigerianLocal(phoneE164: string): string {
  const match = NG_E164_PATTERN.exec(phoneE164);
  if (!match) {
    throw new TypeError(
      "Phone number must be a valid Nigerian E.164 number (+234...).",
    );
  }
  return `0${match[1]}`;
}
