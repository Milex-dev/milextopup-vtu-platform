import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../../app/firebase/milex_functions_client.dart';
import '../domain/vtu_models.dart';

class FundWalletScreen extends StatefulWidget {
  const FundWalletScreen({required this.userId, super.key});

  final String userId;

  @override
  State<FundWalletScreen> createState() => _FundWalletScreenState();
}

class _FundWalletScreenState extends State<FundWalletScreen> {
  final _formKey = GlobalKey<FormState>();
  final _idController = TextEditingController();
  final _functions = MilexFunctionsClient();
  var _useBvn = true;
  var _submitting = false;
  late String _idempotencyKey;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _idempotencyKey = MilexFunctionsClient.newKey('va');
  }

  @override
  void dispose() {
    _idController.dispose();
    super.dispose();
  }

  Future<void> _provision() async {
    if (!_formKey.currentState!.validate()) {
      return;
    }

    setState(() {
      _submitting = true;
      _errorMessage = null;
    });

    try {
      final value = _idController.text.trim();
      await _functions.provisionVirtualAccount(
        idempotencyKey: _idempotencyKey,
        bvn: _useBvn ? value : null,
        nin: _useBvn ? null : value,
      );
      _idController.clear();
      if (!mounted) {
        return;
      }
      ScaffoldMessenger.of(context).showSnackBar(
        const SnackBar(content: Text('Dedicated virtual account activated.')),
      );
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

  Future<void> _copy(String label, String text) async {
    await Clipboard.setData(ClipboardData(text: text));
    if (!mounted) {
      return;
    }
    ScaffoldMessenger.of(
      context,
    ).showSnackBar(SnackBar(content: Text('$label copied.')));
  }

  @override
  Widget build(BuildContext context) {
    final vaRef = FirebaseFirestore.instance.doc(
      'virtual_accounts/${widget.userId}',
    );

    return Scaffold(
      appBar: AppBar(title: const Text('Fund wallet')),
      body: SafeArea(
        child: StreamBuilder<DocumentSnapshot<Map<String, dynamic>>>(
          stream: vaRef.snapshots(),
          builder: (context, snapshot) {
            if (snapshot.hasError) {
              return const Center(
                child: Padding(
                  padding: EdgeInsets.all(24),
                  child: Text(
                    'Could not load your virtual account details right now.',
                    textAlign: TextAlign.center,
                  ),
                ),
              );
            }

            if (snapshot.connectionState == ConnectionState.waiting &&
                !snapshot.hasData) {
              return const Center(child: CircularProgressIndicator());
            }

            final data = snapshot.data?.data();
            if (data != null &&
                (data['accountNumber'] as String?)?.isNotEmpty == true) {
              return _ActiveAccountView(data: data, onCopy: _copy);
            }

            return _ActivationForm(
              formKey: _formKey,
              controller: _idController,
              useBvn: _useBvn,
              submitting: _submitting,
              errorMessage: _errorMessage,
              onToggleType: (useBvn) => setState(() {
                _useBvn = useBvn;
                _errorMessage = null;
                _idempotencyKey = MilexFunctionsClient.newKey('va');
              }),
              onSubmit: _provision,
            );
          },
        ),
      ),
    );
  }
}

class _ActiveAccountView extends StatelessWidget {
  const _ActiveAccountView({required this.data, required this.onCopy});

  final Map<String, dynamic> data;
  final Future<void> Function(String label, String text) onCopy;

  @override
  Widget build(BuildContext context) {
    const navy = Color(0xFF10243E);
    final accountNumber = '${data['accountNumber'] ?? ''}';
    final bankName = '${data['bankName'] ?? ''}';
    final accountName = '${data['accountName'] ?? ''}';
    final status = '${data['status'] ?? 'active'}';

    return SingleChildScrollView(
      padding: const EdgeInsets.all(20),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(
            'Transfer to your dedicated account',
            style: Theme.of(context).textTheme.titleLarge?.copyWith(
              color: navy,
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 8),
          const Text(
            'Send any amount via bank transfer. Your wallet is credited '
            'automatically once Monnify verifies the payment.',
          ),
          const SizedBox(height: 20),
          Card(
            color: navy,
            child: Padding(
              padding: const EdgeInsets.all(20),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      Text(
                        bankName,
                        style: const TextStyle(
                          color: Color(0xFFCBD5E1),
                          fontWeight: FontWeight.w600,
                        ),
                      ),
                      Text(
                        VtuModels.readableStatus(status),
                        style: const TextStyle(
                          color: Color(0xFF34D399),
                          fontWeight: FontWeight.w700,
                        ),
                      ),
                    ],
                  ),
                  const SizedBox(height: 14),
                  Row(
                    children: [
                      Expanded(
                        child: Text(
                          accountNumber,
                          style: Theme.of(context).textTheme.headlineMedium
                              ?.copyWith(
                                color: Colors.white,
                                fontWeight: FontWeight.w800,
                                letterSpacing: 1.4,
                              ),
                        ),
                      ),
                      IconButton(
                        tooltip: 'Copy account number',
                        onPressed: () => onCopy('Account number', accountNumber),
                        icon: const Icon(Icons.copy, color: Colors.white),
                      ),
                    ],
                  ),
                  const SizedBox(height: 8),
                  Text(
                    accountName,
                    style: const TextStyle(color: Color(0xFFE2E8F0)),
                  ),
                ],
              ),
            ),
          ),
          const SizedBox(height: 16),
          const Card(
            child: Padding(
              padding: EdgeInsets.all(16),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(Icons.verified_user_outlined, color: navy),
                  SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      'Powered by Monnify. Payments are verified on our '
                      'backend before crediting your wallet.',
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ActivationForm extends StatelessWidget {
  const _ActivationForm({
    required this.formKey,
    required this.controller,
    required this.useBvn,
    required this.submitting,
    required this.errorMessage,
    required this.onToggleType,
    required this.onSubmit,
  });

  final GlobalKey<FormState> formKey;
  final TextEditingController controller;
  final bool useBvn;
  final bool submitting;
  final String? errorMessage;
  final ValueChanged<bool> onToggleType;
  final VoidCallback onSubmit;

  @override
  Widget build(BuildContext context) {
    final label = useBvn ? 'BVN' : 'NIN';

    return SingleChildScrollView(
      padding: const EdgeInsets.all(20),
      child: Form(
        key: formKey,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Get your permanent bank account',
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                color: const Color(0xFF10243E),
                fontWeight: FontWeight.w800,
              ),
            ),
            const SizedBox(height: 8),
            const Text(
              'Nigerian banking regulations require BVN or NIN verification to '
              'issue a permanent dedicated virtual account through Monnify.',
            ),
            const SizedBox(height: 14),
            const Card(
              color: Color(0xFFF0FDF4),
              child: Padding(
                padding: EdgeInsets.all(12),
                child: Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Icon(Icons.lock_outline, color: Color(0xFF10B981)),
                    SizedBox(width: 10),
                    Expanded(
                      child: Text(
                        'Your BVN/NIN is forwarded securely to Monnify only '
                        'and is never stored in MilexTopup databases or logs.',
                        style: TextStyle(color: Color(0xFF065F46)),
                      ),
                    ),
                  ],
                ),
              ),
            ),
            const SizedBox(height: 20),
            SegmentedButton<bool>(
              segments: const [
                ButtonSegment(value: true, label: Text('Use BVN')),
                ButtonSegment(value: false, label: Text('Use NIN')),
              ],
              selected: {useBvn},
              onSelectionChanged: submitting
                  ? null
                  : (selected) => onToggleType(selected.first),
            ),
            const SizedBox(height: 16),
            TextFormField(
              controller: controller,
              keyboardType: TextInputType.number,
              inputFormatters: [
                FilteringTextInputFormatter.digitsOnly,
                LengthLimitingTextInputFormatter(11),
              ],
              decoration: InputDecoration(
                labelText: '11-digit $label',
                prefixIcon: const Icon(Icons.badge_outlined),
              ),
              validator: (value) =>
                  VtuModels.validateElevenDigitId(value, label: label),
            ),
            if (errorMessage != null) ...[
              const SizedBox(height: 14),
              Text(
                errorMessage!,
                style: const TextStyle(color: Color(0xFFB91C1C)),
              ),
            ],
            const SizedBox(height: 24),
            SizedBox(
              width: double.infinity,
              child: FilledButton(
                onPressed: submitting ? null : onSubmit,
                child: submitting
                    ? const SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Activate virtual account'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}
