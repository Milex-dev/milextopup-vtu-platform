import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:material_ui/material_ui.dart';

import '../../../app/firebase/milex_functions_client.dart';
import '../../account/domain/account_validators.dart';
import '../../services/domain/vtu_models.dart';

class TransactionsHistoryScreen extends StatelessWidget {
  const TransactionsHistoryScreen({required this.userId, super.key});

  final String userId;

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 4,
      child: Column(
        children: [
          const TabBar(
            tabs: [
              Tab(text: 'Wallet'),
              Tab(text: 'Payments'),
              Tab(text: 'Airtime'),
              Tab(text: 'Data'),
            ],
          ),
          Expanded(
            child: TabBarView(
              children: [
                _HistoryList(
                  userId: userId,
                  collection: 'wallet_transactions',
                  amountField: 'amountKobo',
                  emptyMessage: 'No wallet entries yet.',
                ),
                _HistoryList(
                  userId: userId,
                  collection: 'payment_transactions',
                  amountField: 'amountKobo',
                  emptyMessage: 'No incoming payments yet.',
                ),
                _HistoryList(
                  userId: userId,
                  collection: 'airtime_transactions',
                  amountField: 'amountKobo',
                  emptyMessage: 'No airtime purchases yet.',
                  allowReconcile: true,
                ),
                _HistoryList(
                  userId: userId,
                  collection: 'data_transactions',
                  amountField: 'sellingPriceKobo',
                  emptyMessage: 'No data purchases yet.',
                  allowReconcile: true,
                ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}

class _HistoryList extends StatefulWidget {
  const _HistoryList({
    required this.userId,
    required this.collection,
    required this.amountField,
    required this.emptyMessage,
    this.allowReconcile = false,
  });

  final String userId;
  final String collection;
  final String amountField;
  final String emptyMessage;
  final bool allowReconcile;

  @override
  State<_HistoryList> createState() => _HistoryListState();
}

class _HistoryListState extends State<_HistoryList> {
  final _functions = MilexFunctionsClient();
  String? _reconcilingId;

  Future<void> _reconcile(String transactionId) async {
    setState(() => _reconcilingId = transactionId);
    try {
      final result = await _functions.reconcileVtuTransaction(
        collection: widget.collection,
        transactionId: transactionId,
      );
      if (!mounted) {
        return;
      }
      final message = result.refunded
          ? 'Confirmed failed — wallet refunded.'
          : 'Status: ${VtuModels.readableStatus(result.outcome)}';
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(SnackBar(content: Text(message)));
    } catch (error) {
      if (!mounted) {
        return;
      }
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(MilexFunctionsClient.readableError(error))),
      );
    } finally {
      if (mounted) {
        setState(() => _reconcilingId = null);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    // Matches deployed composite index: userId ASC, createdAt DESC.
    final query = FirebaseFirestore.instance
        .collection(widget.collection)
        .where('userId', isEqualTo: widget.userId)
        .orderBy('createdAt', descending: true)
        .limit(30);

    return StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
      stream: query.snapshots(),
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return const Center(
            child: Padding(
              padding: EdgeInsets.all(24),
              child: Text('Could not load transaction history right now.'),
            ),
          );
        }
        if (snapshot.connectionState == ConnectionState.waiting &&
            !snapshot.hasData) {
          return const Center(child: CircularProgressIndicator());
        }

        final docs = snapshot.data?.docs ?? [];
        if (docs.isEmpty) {
          return Center(
            child: Padding(
              padding: const EdgeInsets.all(24),
              child: Text(
                widget.emptyMessage,
                style: const TextStyle(color: Color(0xFF64748B)),
              ),
            ),
          );
        }

        return ListView.separated(
          padding: const EdgeInsets.all(16),
          itemCount: docs.length,
          separatorBuilder: (_, _) => const SizedBox(height: 8),
          itemBuilder: (context, index) {
            final doc = docs[index];
            final data = doc.data();
            final amountKobo = data[widget.amountField] as int? ?? 0;
            final currency = '${data['currency'] ?? 'NGN'}';
            final status =
                '${data['status'] ?? data['verificationStatus'] ?? ''}';
            final needsCheck =
                widget.allowReconcile &&
                (status == 'reconciliation_required' || status == 'processing');
            final title = _rowTitle(widget.collection, data);
            final subtitle =
                '${VtuModels.readableStatus(status)} • '
                '${data['internalReference'] ?? data['reference'] ?? data['providerReference'] ?? ''}';

            return Card(
              child: ListTile(
                title: Text(
                  title,
                  style: const TextStyle(fontWeight: FontWeight.w700),
                ),
                subtitle: Text(
                  subtitle,
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                ),
                trailing: needsCheck
                    ? TextButton(
                        onPressed: _reconcilingId == doc.id
                            ? null
                            : () => _reconcile(doc.id),
                        child: _reconcilingId == doc.id
                            ? const SizedBox(
                                width: 16,
                                height: 16,
                                child: CircularProgressIndicator(
                                  strokeWidth: 2,
                                ),
                              )
                            : const Text('Check'),
                      )
                    : Text(
                        AccountValidators.formatKobo(
                          amountKobo,
                          currency: currency,
                        ),
                        style: const TextStyle(fontWeight: FontWeight.w700),
                      ),
              ),
            );
          },
        );
      },
    );
  }

  String _rowTitle(String collection, Map<String, dynamic> data) {
    return switch (collection) {
      'wallet_transactions' => '${data['type'] ?? 'entry'}'.toUpperCase(),
      'payment_transactions' => 'Wallet funding (${data['provider'] ?? 'bank'})',
      'airtime_transactions' =>
        '${VtuModels.networkLabel(data['networkId'] as String?)} Airtime • '
            '${data['recipientPhoneE164'] ?? ''}',
      'data_transactions' =>
        '${VtuModels.networkLabel(data['networkId'] as String?)} Data • '
            '${data['recipientPhoneE164'] ?? ''}',
      _ => 'Transaction',
    };
  }
}
