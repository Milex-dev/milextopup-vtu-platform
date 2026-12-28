import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:material_ui/material_ui.dart';

import '../../../app/firebase/milex_functions_client.dart';

class SupportScreen extends StatefulWidget {
  const SupportScreen({required this.userId, super.key});

  final String userId;

  @override
  State<SupportScreen> createState() => _SupportScreenState();
}

class _SupportScreenState extends State<SupportScreen> {
  Future<void> _openNewTicketSheet() async {
    final created = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => const _NewTicketSheet(),
    );

    if (created == true && mounted) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Support ticket submitted.')));
    }
  }

  @override
  Widget build(BuildContext context) {
    // Matches deployed composite index: support_tickets (userId ASC, updatedAt DESC).
    final ticketsQuery = FirebaseFirestore.instance
        .collection('support_tickets')
        .where('userId', isEqualTo: widget.userId)
        .orderBy('updatedAt', descending: true)
        .limit(30);

    return Scaffold(
      appBar: AppBar(title: const Text('Support & help')),
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _openNewTicketSheet,
        icon: const Icon(Icons.add_comment_outlined),
        label: const Text('New ticket'),
      ),
      body: SafeArea(
        child: StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
          stream: ticketsQuery.snapshots(),
          builder: (context, snapshot) {
            if (snapshot.hasError) {
              return const Center(
                child: Padding(
                  padding: EdgeInsets.all(24),
                  child: Text('Could not load your support tickets right now.'),
                ),
              );
            }
            if (snapshot.connectionState == ConnectionState.waiting &&
                !snapshot.hasData) {
              return const Center(child: CircularProgressIndicator());
            }

            final docs = snapshot.data?.docs ?? [];
            if (docs.isEmpty) {
              return const Center(
                child: Padding(
                  padding: EdgeInsets.all(28),
                  child: Text(
                    'No support tickets yet. Tap "New ticket" if you need help '
                    'with a payment, airtime, data, or account issue.',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Color(0xFF64748B)),
                  ),
                ),
              );
            }

            return ListView.separated(
              padding: const EdgeInsets.fromLTRB(16, 16, 16, 88),
              itemCount: docs.length,
              separatorBuilder: (_, _) => const SizedBox(height: 8),
              itemBuilder: (context, index) {
                final data = docs[index].data();
                final status = '${data['status'] ?? 'open'}'.toUpperCase();
                final category = '${data['category'] ?? 'other'}';
                final relatedRef = data['relatedTransactionId'] as String?;

                return Card(
                  child: Padding(
                    padding: const EdgeInsets.all(16),
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.start,
                      children: [
                        Row(
                          mainAxisAlignment: MainAxisAlignment.spaceBetween,
                          children: [
                            Expanded(
                              child: Text(
                                '${data['subject'] ?? 'Support request'}',
                                style: const TextStyle(
                                  fontWeight: FontWeight.w700,
                                  color: Color(0xFF10243E),
                                ),
                              ),
                            ),
                            const SizedBox(width: 8),
                            Text(
                              status,
                              style: const TextStyle(
                                fontSize: 12,
                                fontWeight: FontWeight.w700,
                                color: Color(0xFF065F46),
                              ),
                            ),
                          ],
                        ),
                        const SizedBox(height: 6),
                        Text(
                          '${data['message'] ?? ''}',
                          maxLines: 3,
                          overflow: TextOverflow.ellipsis,
                        ),
                        const SizedBox(height: 8),
                        Text(
                          relatedRef != null && relatedRef.isNotEmpty
                              ? 'Category: $category • Ref: $relatedRef'
                              : 'Category: $category',
                          style: const TextStyle(
                            fontSize: 12,
                            color: Color(0xFF64748B),
                          ),
                        ),
                      ],
                    ),
                  ),
                );
              },
            );
          },
        ),
      ),
    );
  }
}

class _NewTicketSheet extends StatefulWidget {
  const _NewTicketSheet();

  @override
  State<_NewTicketSheet> createState() => _NewTicketSheetState();
}

class _NewTicketSheetState extends State<_NewTicketSheet> {
  static const _categories = [
    ('wallet', 'Wallet'),
    ('payment', 'Payment / transfer'),
    ('airtime', 'Airtime'),
    ('data', 'Data bundle'),
    ('account', 'Account'),
    ('other', 'Other'),
  ];

  final _formKey = GlobalKey<FormState>();
  final _subjectController = TextEditingController();
  final _messageController = TextEditingController();
  final _refController = TextEditingController();
  final _functions = MilexFunctionsClient();
  String _category = 'payment';
  late String _idempotencyKey;
  var _submitting = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _idempotencyKey = MilexFunctionsClient.newKey('sup');
  }

  @override
  void dispose() {
    _subjectController.dispose();
    _messageController.dispose();
    _refController.dispose();
    super.dispose();
  }

  void _resetKey() {
    _idempotencyKey = MilexFunctionsClient.newKey('sup');
  }

  Future<void> _submit() async {
    if (!_formKey.currentState!.validate()) {
      return;
    }

    setState(() {
      _submitting = true;
      _errorMessage = null;
    });

    try {
      await _functions.createSupportTicket(
        idempotencyKey: _idempotencyKey,
        subject: _subjectController.text,
        message: _messageController.text,
        category: _category,
        relatedTransactionId: _refController.text,
      );
      if (!mounted) {
        return;
      }
      Navigator.of(context).pop(true);
    } catch (error) {
      if (!mounted) {
        return;
      }
      setState(() {
        _errorMessage = MilexFunctionsClient.readableError(error);
      });
    } finally {
      if (mounted) {
        setState(() => _submitting = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;

    return SingleChildScrollView(
      padding: EdgeInsets.fromLTRB(24, 24, 24, 24 + bottomInset),
      child: Form(
        key: _formKey,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Open a support ticket',
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                fontWeight: FontWeight.w800,
                color: const Color(0xFF10243E),
              ),
            ),
            const SizedBox(height: 16),
            DropdownButtonFormField<String>(
              initialValue: _category,
              decoration: const InputDecoration(
                labelText: 'Category',
                prefixIcon: Icon(Icons.category_outlined),
              ),
              items: _categories
                  .map(
                    (item) => DropdownMenuItem(
                      value: item.$1,
                      child: Text(item.$2),
                    ),
                  )
                  .toList(),
              onChanged: _submitting
                  ? null
                  : (value) {
                      if (value != null) {
                        setState(() {
                          _category = value;
                          _resetKey();
                        });
                      }
                    },
            ),
            const SizedBox(height: 14),
            TextFormField(
              controller: _subjectController,
              maxLength: 120,
              onChanged: (_) => _resetKey(),
              decoration: const InputDecoration(
                labelText: 'Subject',
                hintText: 'Short summary of your issue',
              ),
              validator: (value) {
                final text = value?.trim() ?? '';
                if (text.length < 3) {
                  return 'Enter at least 3 characters.';
                }
                return null;
              },
            ),
            const SizedBox(height: 10),
            TextFormField(
              controller: _messageController,
              minLines: 3,
              maxLines: 5,
              maxLength: 2000,
              onChanged: (_) => _resetKey(),
              decoration: const InputDecoration(
                labelText: 'Message',
                hintText: 'Describe what happened without sharing passwords.',
              ),
              validator: (value) {
                final text = value?.trim() ?? '';
                if (text.length < 10) {
                  return 'Enter at least 10 characters.';
                }
                return null;
              },
            ),
            const SizedBox(height: 10),
            TextFormField(
              controller: _refController,
              onChanged: (_) => _resetKey(),
              decoration: const InputDecoration(
                labelText: 'Transaction reference (optional)',
                prefixIcon: Icon(Icons.tag_outlined),
              ),
            ),
            if (_errorMessage != null) ...[
              const SizedBox(height: 14),
              Text(
                _errorMessage!,
                style: const TextStyle(color: Color(0xFFB91C1C)),
              ),
            ],
            const SizedBox(height: 20),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: _submitting ? null : _submit,
                child: _submitting
                    ? const SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Submit ticket'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
