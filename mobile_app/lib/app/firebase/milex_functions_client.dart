import 'package:cloud_functions/cloud_functions.dart';

import '../app_environment.dart';
import '../../features/services/domain/vtu_models.dart';

class CallableOutcome {
  const CallableOutcome({
    required this.transactionId,
    required this.internalReference,
    required this.status,
    required this.message,
  });

  final String transactionId;
  final String internalReference;
  final String status;
  final String message;
}

class ReconcileOutcome {
  const ReconcileOutcome({
    required this.outcome,
    required this.refunded,
  });

  final String outcome;
  final bool refunded;
}

/// Centralized client for MilexTopup Cloud Functions in `africa-south1`.
/// Non-emulator builds always attach limited-use App Check tokens matching
/// `consumeAppCheckToken: true` on the backend.
class MilexFunctionsClient {
  MilexFunctionsClient({FirebaseFunctions? functions})
    : _functions =
          functions ?? FirebaseFunctions.instanceFor(region: 'africa-south1');

  final FirebaseFunctions _functions;

  HttpsCallable _secureCallable(String name) {
    return _functions.httpsCallable(
      name,
      options: HttpsCallableOptions(
        limitedUseAppCheckToken: !AppEnvironment.useFirebaseEmulators,
      ),
    );
  }

  Future<Map<String, dynamic>> provisionVirtualAccount({
    required String idempotencyKey,
    String? bvn,
    String? nin,
  }) async {
    final payload = <String, dynamic>{
      'idempotencyKey': idempotencyKey,
      if (bvn != null && bvn.trim().isNotEmpty) 'bvn': bvn.trim(),
      if (nin != null && nin.trim().isNotEmpty) 'nin': nin.trim(),
    };
    final result = await _secureCallable(
      'provisionVirtualAccount',
    ).call<Map<dynamic, dynamic>>(payload);
    return Map<String, dynamic>.from(result.data);
  }

  Future<CallableOutcome> purchaseAirtime({
    required String idempotencyKey,
    required String networkCode,
    required String recipientPhone,
    required int amountKobo,
  }) async {
    final result = await _secureCallable(
      'purchaseAirtime',
    ).call<Map<dynamic, dynamic>>({
      'idempotencyKey': idempotencyKey,
      'networkCode': networkCode,
      'recipientPhone': recipientPhone,
      'amountKobo': amountKobo,
    });
    final data = result.data;
    return CallableOutcome(
      transactionId: '${data['transactionId'] ?? ''}',
      internalReference: '${data['internalReference'] ?? ''}',
      status: '${data['status'] ?? 'reconciliation_required'}',
      message: '${data['message'] ?? 'Request received.'}',
    );
  }

  Future<CallableOutcome> purchaseData({
    required String idempotencyKey,
    required String planId,
    required String recipientPhone,
  }) async {
    final result = await _secureCallable(
      'purchaseData',
    ).call<Map<dynamic, dynamic>>({
      'idempotencyKey': idempotencyKey,
      'planId': planId,
      'recipientPhone': recipientPhone,
    });
    final data = result.data;
    return CallableOutcome(
      transactionId: '${data['transactionId'] ?? ''}',
      internalReference: '${data['internalReference'] ?? ''}',
      status: '${data['status'] ?? 'reconciliation_required'}',
      message: '${data['message'] ?? 'Request received.'}',
    );
  }

  Future<ReconcileOutcome> reconcileVtuTransaction({
    required String collection,
    required String transactionId,
  }) async {
    final result = await _secureCallable(
      'reconcileVtuTransaction',
    ).call<Map<dynamic, dynamic>>({
      'collection': collection,
      'transactionId': transactionId,
    });
    final data = result.data;
    return ReconcileOutcome(
      outcome: '${data['outcome'] ?? 'reconciliation_required'}',
      refunded: data['refunded'] == true,
    );
  }

  Future<Map<String, dynamic>> createSupportTicket({
    required String idempotencyKey,
    required String subject,
    required String message,
    required String category,
    String? relatedTransactionId,
  }) async {
    final payload = <String, dynamic>{
      'idempotencyKey': idempotencyKey,
      'subject': subject.trim(),
      'message': message.trim(),
      'category': category,
      if (relatedTransactionId != null && relatedTransactionId.trim().isNotEmpty)
        'relatedTransactionId': relatedTransactionId.trim(),
    };
    final result = await _secureCallable(
      'createSupportTicket',
    ).call<Map<dynamic, dynamic>>(payload);
    return Map<String, dynamic>.from(result.data);
  }

  static String readableError(Object error) {
    if (error is FirebaseFunctionsException) {
      return switch (error.code) {
        'unauthenticated' => 'Please sign in again to continue.',
        'permission-denied' =>
          error.message ?? 'You do not have permission for this action.',
        'failed-precondition' =>
          error.message ?? 'This request cannot be completed right now.',
        'invalid-argument' => error.message ?? 'Please check your input.',
        'not-found' => error.message ?? 'The selected item is unavailable.',
        'unavailable' =>
          'Service is temporarily unavailable. Check your connection.',
        'aborted' =>
          'Security verification token was already used. Please try again.',
        _ => error.message ?? 'We could not complete that request.',
      };
    }
    return 'We could not complete that request. Please try again.';
  }

  static String newKey(String prefix) {
    return VtuModels.generateIdempotencyKey(prefix: prefix);
  }
}
