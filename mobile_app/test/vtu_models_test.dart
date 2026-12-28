import 'package:flutter_test/flutter_test.dart';
import 'package:vtu/features/services/domain/vtu_models.dart';

void main() {
  group('VtuModels.parseNairaToKobo', () {
    test('parses integer and decimal Naira values without float drift', () {
      expect(VtuModels.parseNairaToKobo('19.99'), 1999);
      expect(VtuModels.parseNairaToKobo('1,250.50'), 125050);
      expect(VtuModels.parseNairaToKobo('500'), 50000);
      expect(VtuModels.parseNairaToKobo('100.5'), 10050);
    });

    test('rejects invalid, negative, or >2 decimal inputs', () {
      expect(VtuModels.parseNairaToKobo(''), isNull);
      expect(VtuModels.parseNairaToKobo('-50'), isNull);
      expect(VtuModels.parseNairaToKobo('10.123'), isNull);
      expect(VtuModels.parseNairaToKobo('abc'), isNull);
    });
  });

  group('VtuModels.validateAirtimeAmount', () {
    test('enforces ₦50 to ₦50,000 range', () {
      expect(VtuModels.validateAirtimeAmount('49'), isNotNull);
      expect(VtuModels.validateAirtimeAmount('50'), isNull);
      expect(VtuModels.validateAirtimeAmount('50000'), isNull);
      expect(VtuModels.validateAirtimeAmount('50001'), isNotNull);
    });
  });

  group('VtuModels.validateElevenDigitId', () {
    test('accepts only 11-digit numeric BVN/NIN values', () {
      expect(
        VtuModels.validateElevenDigitId('22222222222', label: 'BVN'),
        isNull,
      );
      expect(
        VtuModels.validateElevenDigitId('1234567890', label: 'NIN'),
        isNotNull,
      );
      expect(
        VtuModels.validateElevenDigitId('1234567890a', label: 'NIN'),
        isNotNull,
      );
    });
  });

  group('VtuModels.generateIdempotencyKey', () {
    test('generates unique keys matching backend guard pattern', () {
      final first = VtuModels.generateIdempotencyKey(prefix: 'air');
      final second = VtuModels.generateIdempotencyKey(prefix: 'air');
      expect(VtuModels.isValidIdempotencyKey(first), isTrue);
      expect(VtuModels.isValidIdempotencyKey(second), isTrue);
      expect(first, isNot(equals(second)));
    });
  });

  group('VtuModels labels', () {
    test('maps network and transaction status labels clearly', () {
      expect(VtuModels.networkLabel('etisalat'), '9mobile');
      expect(VtuModels.networkLabel('mtn'), 'MTN');
      expect(VtuModels.readableStatus('reconciliation_required'), 'Pending check');
      expect(VtuModels.readableStatus('completed'), 'Successful');
      expect(VtuModels.readableStatus('failed'), 'Failed');
    });
  });
}
