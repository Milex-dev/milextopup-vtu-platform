import 'dart:math';

/// Pure domain helpers and validation rules for MilexTopup financial flows.
/// Contains zero Firebase dependencies so every rule is unit-testable.
abstract final class VtuModels {
  static final _decimalMoneyPattern = RegExp(r'^\d+(?:\.\d{1,2})?$');
  static final _digits11Pattern = RegExp(r'^\d{11}$');
  static final _idempotencyKeyPattern = RegExp(
    r'^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$',
  );

  static const int minAirtimeKobo = 5000; // ₦50.00
  static const int maxAirtimeKobo = 5000000; // ₦50,000.00

  static const List<NetworkOption> supportedNetworks = [
    NetworkOption(code: 'mtn', label: 'MTN'),
    NetworkOption(code: 'airtel', label: 'Airtel'),
    NetworkOption(code: 'glo', label: 'Glo'),
    NetworkOption(code: '9mobile', label: '9mobile'),
  ];

  static const List<int> quickAirtimeAmountsKobo = [
    10000, // ₦100
    20000, // ₦200
    50000, // ₦500
    100000, // ₦1,000
    200000, // ₦2,000
    500000, // ₦5,000
  ];

  /// Parses a Naira text input strictly into integer kobo without floats.
  /// Returns `null` for invalid, negative, or >2 decimal inputs.
  static int? parseNairaToKobo(String? input) {
    final cleaned = (input ?? '').trim().replaceAll(',', '');
    if (!_decimalMoneyPattern.hasMatch(cleaned)) {
      return null;
    }
    final parts = cleaned.split('.');
    final whole = int.tryParse(parts[0]);
    if (whole == null) {
      return null;
    }
    final fractionText = parts.length == 2 ? parts[1].padRight(2, '0') : '00';
    final fraction = int.tryParse(fractionText);
    if (fraction == null) {
      return null;
    }
    return whole * 100 + fraction;
  }

  static String? validateAirtimeAmount(String? value) {
    final kobo = parseNairaToKobo(value);
    if (kobo == null || kobo <= 0) {
      return 'Enter a valid amount in Naira.';
    }
    if (kobo < minAirtimeKobo || kobo > maxAirtimeKobo) {
      return 'Enter an amount between ₦50 and ₦50,000.';
    }
    return null;
  }

  /// Validates an 11-digit Nigerian BVN or NIN.
  static String? validateElevenDigitId(String? value, {required String label}) {
    final cleaned = (value ?? '').trim();
    if (!_digits11Pattern.hasMatch(cleaned)) {
      return '$label must be exactly 11 digits.';
    }
    return null;
  }

  /// Generates a cryptographically random 32-character safe idempotency key.
  static String generateIdempotencyKey({String prefix = 'mx'}) {
    const alphabet =
        'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    final random = Random.secure();
    final buffer = StringBuffer('${prefix}_');
    for (var i = 0; i < 29; i++) {
      buffer.write(alphabet[random.nextInt(alphabet.length)]);
    }
    return buffer.toString();
  }

  static bool isValidIdempotencyKey(String key) {
    return _idempotencyKeyPattern.hasMatch(key);
  }

  static String networkLabel(String? code) {
    final key = (code ?? '').trim().toLowerCase();
    for (final net in supportedNetworks) {
      if (net.code == key) {
        return net.label;
      }
    }
    if (key == 'etisalat') {
      return '9mobile';
    }
    return key.isEmpty ? 'Network' : key.toUpperCase();
  }

  static String readableStatus(String? status) {
    return switch ((status ?? '').trim().toLowerCase()) {
      'successful' || 'completed' || 'verified' || 'active' => 'Successful',
      'failed' => 'Failed',
      'reconciliation_required' => 'Pending check',
      'processing' || 'pending' => 'Processing',
      _ => (status ?? 'Unknown'),
    };
  }
}

class NetworkOption {
  const NetworkOption({required this.code, required this.label});

  final String code;
  final String label;
}
