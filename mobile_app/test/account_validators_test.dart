import 'package:flutter_test/flutter_test.dart';
import 'package:vtu/features/account/domain/account_validators.dart';

void main() {
  group('AccountValidators.validateEmail', () {
    test('accepts valid email addresses', () {
      expect(AccountValidators.validateEmail('user@example.com'), isNull);
      expect(AccountValidators.validateEmail(' test.user+1@milex.ng '), isNull);
    });

    test('rejects empty or malformed addresses', () {
      expect(AccountValidators.validateEmail(''), isNotNull);
      expect(AccountValidators.validateEmail('not-an-email'), isNotNull);
      expect(AccountValidators.validateEmail('a@b'), isNotNull);
    });
  });

  group('AccountValidators.validatePassword', () {
    test('enforces 12 characters minimum for sign up', () {
      expect(
        AccountValidators.validatePassword('short123456', isSignUp: true),
        isNotNull,
      );
      expect(
        AccountValidators.validatePassword('strongpass12', isSignUp: true),
        isNull,
      );
    });

    test('allows existing passwords on sign in', () {
      expect(AccountValidators.validatePassword('', isSignUp: false), isNotNull);
      expect(
        AccountValidators.validatePassword('existing1', isSignUp: false),
        isNull,
      );
    });
  });

  group('AccountValidators.normalizePhoneToE164', () {
    test('normalizes Nigerian local and international formats', () {
      expect(
        AccountValidators.normalizePhoneToE164('08031234567'),
        '+2348031234567',
      );
      expect(
        AccountValidators.normalizePhoneToE164('2348031234567'),
        '+2348031234567',
      );
      expect(
        AccountValidators.normalizePhoneToE164('+234 803-123-4567'),
        '+2348031234567',
      );
    });

    test('accepts valid West African E.164 numbers', () {
      expect(
        AccountValidators.normalizePhoneToE164('+233201234567'),
        '+233201234567',
      );
    });

    test('rejects invalid phone numbers', () {
      expect(AccountValidators.normalizePhoneToE164(''), isNull);
      expect(AccountValidators.normalizePhoneToE164('0803123'), isNull);
      expect(AccountValidators.normalizePhoneToE164('abc12345678'), isNull);
    });
  });

  group('AccountValidators.formatKobo', () {
    test('formats integer kobo accurately with thousands separators', () {
      expect(AccountValidators.formatKobo(0), '₦0.00');
      expect(AccountValidators.formatKobo(50), '₦0.50');
      expect(AccountValidators.formatKobo(125000), '₦1,250.00');
      expect(AccountValidators.formatKobo(123456789), '₦1,234,567.89');
      expect(AccountValidators.formatKobo(-5050), '-₦50.50');
      expect(AccountValidators.formatKobo(5000, currency: 'GHS'), 'GHS 50.00');
    });
  });
}
