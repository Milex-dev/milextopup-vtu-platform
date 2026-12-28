import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:material_ui/material_ui.dart';

import '../../../app/firebase/milex_functions_client.dart';
import '../../account/domain/account_validators.dart';
import '../domain/vtu_models.dart';

class BuyDataScreen extends StatefulWidget {
  const BuyDataScreen({
    required this.balanceKobo,
    this.initialPhone = '',
    super.key,
  });

  final int balanceKobo;
  final String initialPhone;

  @override
  State<BuyDataScreen> createState() => _BuyDataScreenState();
}

class _BuyDataScreenState extends State<BuyDataScreen> {
  final _phoneController = TextEditingController();
  final _formKey = GlobalKey<FormState>();
  final _functions = MilexFunctionsClient();
  String _selectedNetwork = 'mtn';
  String? _selectedPlanId;
  late String _idempotencyKey;
  var _submitting = false;
  CallableOutcome? _outcome;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _phoneController.text = widget.initialPhone;
    _idempotencyKey = MilexFunctionsClient.newKey('dat');
  }

  @override
  void dispose() {
    _phoneController.dispose();
    super.dispose();
  }

  Future<void> _buyPlan(Map<String, dynamic> plan, String planId) async {
    if (!_formKey.currentState!.validate()) {
      return;
    }

    final priceKobo = plan['sellingPriceKobo'];
    if (priceKobo is! int) {
      setState(() => _errorMessage = 'Plan pricing is unavailable.');
      return;
    }
    if (priceKobo > widget.balanceKobo) {
      setState(() {
        _errorMessage =
            'Insufficient wallet balance (${AccountValidators.formatKobo(widget.balanceKobo)}).';
      });
      return;
    }

    final phoneE164 = AccountValidators.normalizePhoneToE164(
      _phoneController.text,
    );
    if (phoneE164 == null) {
      return;
    }

    final planName = '${plan['name'] ?? 'Data bundle'}';
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Confirm data purchase'),
        content: Text(
          'Buy $planName for $phoneE164 at '
          '${AccountValidators.formatKobo(priceKobo)}?',
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.of(context).pop(false),
            child: const Text('Cancel'),
          ),
          FilledButton(
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Buy now'),
          ),
        ],
      ),
    );

    if (confirmed != true || !mounted) {
      return;
    }

    setState(() {
      _submitting = true;
      _errorMessage = null;
    });

    try {
      final result = await _functions.purchaseData(
        idempotencyKey: _idempotencyKey,
        planId: planId,
        recipientPhone: phoneE164,
      );
      if (!mounted) {
        return;
      }
      setState(() => _outcome = result);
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
    if (_outcome != null) {
      final isSuccess = _outcome!.status == 'successful';
      final isFailed = _outcome!.status == 'failed';
      return Scaffold(
        appBar: AppBar(title: const Text('Data status')),
        body: SafeArea(
          child: Padding(
            padding: const EdgeInsets.all(24),
            child: Column(
              mainAxisAlignment: MainAxisAlignment.center,
              children: [
                Icon(
                  isSuccess
                      ? Icons.check_circle_outline
                      : isFailed
                      ? Icons.error_outline
                      : Icons.hourglass_top_outlined,
                  size: 64,
                  color: isSuccess
                      ? const Color(0xFF10B981)
                      : isFailed
                      ? const Color(0xFFB91C1C)
                      : const Color(0xFFB45309),
                ),
                const SizedBox(height: 16),
                Text(
                  VtuModels.readableStatus(_outcome!.status),
                  style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                    fontWeight: FontWeight.w800,
                  ),
                ),
                const SizedBox(height: 8),
                Text(_outcome!.message, textAlign: TextAlign.center),
                const SizedBox(height: 12),
                Text(
                  'Ref: ${_outcome!.internalReference}',
                  style: const TextStyle(color: Color(0xFF64748B)),
                ),
                const SizedBox(height: 24),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: () => Navigator.of(context).pop(),
                    child: const Text('Back to home'),
                  ),
                ),
              ],
            ),
          ),
        ),
      );
    }

    // Matches deployed composite index: data_plans (active ASC, sortOrder ASC).
    final plansQuery = FirebaseFirestore.instance
        .collection('data_plans')
        .where('active', isEqualTo: true)
        .orderBy('sortOrder');

    return Scaffold(
      appBar: AppBar(title: const Text('Buy data')),
      body: SafeArea(
        child: Form(
          key: _formKey,
          child: ListView(
            padding: const EdgeInsets.all(20),
            children: [
              Text(
                'Available: ${AccountValidators.formatKobo(widget.balanceKobo)}',
                style: const TextStyle(
                  fontWeight: FontWeight.w700,
                  color: Color(0xFF475569),
                ),
              ),
              const SizedBox(height: 16),
              Wrap(
                spacing: 8,
                runSpacing: 8,
                children: VtuModels.supportedNetworks
                    .map(
                      (net) => ChoiceChip(
                        label: Text(net.label),
                        selected: _selectedNetwork == net.code,
                        onSelected: _submitting
                            ? null
                            : (_) => setState(() {
                                _selectedNetwork = net.code;
                                _selectedPlanId = null;
                                _errorMessage = null;
                                _idempotencyKey = MilexFunctionsClient.newKey(
                                  'dat',
                                );
                              }),
                      ),
                    )
                    .toList(),
              ),
              const SizedBox(height: 16),
              TextFormField(
                controller: _phoneController,
                keyboardType: TextInputType.phone,
                onChanged: (_) =>
                    _idempotencyKey = MilexFunctionsClient.newKey('dat'),
                decoration: const InputDecoration(
                  labelText: 'Recipient phone number',
                  hintText: '08031234567',
                  prefixIcon: Icon(Icons.phone_outlined),
                ),
                validator: AccountValidators.validatePhoneNumber,
              ),
              if (_errorMessage != null) ...[
                const SizedBox(height: 12),
                Text(
                  _errorMessage!,
                  style: const TextStyle(color: Color(0xFFB91C1C)),
                ),
              ],
              const SizedBox(height: 20),
              const Text(
                'Choose a plan',
                style: TextStyle(fontWeight: FontWeight.w700),
              ),
              const SizedBox(height: 8),
              StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
                stream: plansQuery.snapshots(),
                builder: (context, snapshot) {
                  if (snapshot.hasError) {
                    return const Card(
                      child: Padding(
                        padding: EdgeInsets.all(16),
                        child: Text('Could not load data plans right now.'),
                      ),
                    );
                  }
                  if (snapshot.connectionState == ConnectionState.waiting &&
                      !snapshot.hasData) {
                    return const Padding(
                      padding: EdgeInsets.all(24),
                      child: Center(child: CircularProgressIndicator()),
                    );
                  }

                  final docs = (snapshot.data?.docs ?? []).where((doc) {
                    final net = '${doc.data()['networkId'] ?? ''}'
                        .trim()
                        .toLowerCase();
                    return net == _selectedNetwork;
                  }).toList();

                  if (docs.isEmpty) {
                    return Card(
                      child: Padding(
                        padding: const EdgeInsets.all(20),
                        child: Text(
                          'No active ${VtuModels.networkLabel(_selectedNetwork)} '
                          'data plans are published yet.',
                          textAlign: TextAlign.center,
                        ),
                      ),
                    );
                  }

                  return Column(
                    children: docs.map((doc) {
                      final plan = doc.data();
                      final priceKobo = plan['sellingPriceKobo'] as int? ?? 0;
                      final selected = _selectedPlanId == doc.id;
                      return Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: Card(
                          color: selected ? const Color(0xFFF1F5F9) : null,
                          child: ListTile(
                            title: Text(
                              '${plan['name'] ?? plan['dataSize'] ?? 'Plan'}',
                              style: const TextStyle(
                                fontWeight: FontWeight.w700,
                              ),
                            ),
                            subtitle: Text(
                              '${plan['dataSize'] ?? ''} • '
                              '${plan['validity'] ?? ''}',
                            ),
                            trailing: FilledButton.tonal(
                              onPressed: _submitting
                                  ? null
                                  : () {
                                      setState(() => _selectedPlanId = doc.id);
                                      _buyPlan(plan, doc.id);
                                    },
                              child: Text(
                                AccountValidators.formatKobo(priceKobo),
                              ),
                            ),
                          ),
                        ),
                      );
                    }).toList(),
                  );
                },
              ),
            ],
          ),
        ),
      ),
    );
  }
}
