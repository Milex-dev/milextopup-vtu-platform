/// Pure validation and formatting helpers for customer account flows.
/// Kept free of Firebase dependencies so they can be unit-tested directly.
abstract final class AccountValidators {
  static final _emailPattern = RegExp(r'^[^@\s]+@[^@\s]+\.[^@\s]+$');
  static final _localNgPhonePattern = RegExp(r'^0[789][01]\d{8}$');
  static final _intlNgDigitsPattern = RegExp(r'^234[789][01]\d{8}$');
  static final _e164Pattern = RegExp(r'^\+[1-9]\d{7,14}$');

  static String? validateEmail(String? value) {
    final email = value?.trim() ?? '';
    if (email.isEmpty) {
      return 'Enter your email address.';
    }
    if (!_emailPattern.hasMatch(email)) {
      return 'Enter a valid email address.';
    }
    return null;
  }

  static String? validatePassword(String? value, {required bool isSignUp}) {
    final password = value ?? '';
    if (password.isEmpty) {
      return 'Enter your password.';
    }
    if (isSignUp && password.length < 12) {
      return 'Use at least 12 characters.';
    }
    if (!isSignUp && password.length < 6) {
      return 'Enter your account password.';
    }
    return null;
  }

  static String? validateDisplayName(String? value) {
    final name = value?.trim() ?? '';
    if (name.length < 2) {
      return 'Enter your full name (at least 2 characters).';
    }
    if (name.length > 80) {
      return 'Name must be 80 characters or fewer.';
    }
    return null;
  }

  /// Normalizes Nigerian local/international or general E.164 numbers.
  /// Returns `null` when the input is not a valid phone number.
  static String? normalizePhoneToE164(String? value) {
    if (value == null) {
      return null;
    }
    final cleaned = value.trim().replaceAll(RegExp(r'[\s\-()]'), '');
    if (cleaned.isEmpty) {
      return null;
    }

    if (_localNgPhonePattern.hasMatch(cleaned)) {
      return '+234${cleaned.substring(1)}';
    }
    if (_intlNgDigitsPattern.hasMatch(cleaned)) {
      return '+$cleaned';
    }
    if (_e164Pattern.hasMatch(cleaned)) {
      return cleaned;
    }
    return null;
  }

  static String? validatePhoneNumber(String? value) {
    if (normalizePhoneToE164(value) == null) {
      return 'Enter a valid Nigerian (e.g. 08031234567) or E.164 number.';
    }
    return null;
  }

  /// Formats an integer kobo balance into Naira display text without floats.
  static String formatKobo(int kobo, {String currency = 'NGN'}) {
    final symbol = currency == 'NGN' ? '₦' : '$currency ';
    final sign = kobo < 0 ? '-' : '';
    final absoluteKobo = kobo.abs();
    final whole = absoluteKobo ~/ 100;
    final fraction = (absoluteKobo % 100).toString().padLeft(2, '0');
    final groupedWhole = _groupThousands(whole.toString());
    return '$sign$symbol$groupedWhole.$fraction';
  }

  static String _groupThousands(String digits) {
    if (digits.length <= 3) {
      return digits;
    }
    final buffer = StringBuffer();
    for (var i = 0; i < digits.length; i++) {
      final remaining = digits.length - i;
      buffer.write(digits[i]);
      if (remaining > 1 && remaining % 3 == 1) {
        buffer.write(',');
      }
    }
    return buffer.toString();
  }
}
