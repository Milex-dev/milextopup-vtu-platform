import 'package:flutter/services.dart';
import 'package:material_ui/material_ui.dart';

import '../../../app/firebase/milex_functions_client.dart';
import '../../account/domain/account_validators.dart';
import '../domain/vtu_models.dart';

class BuyAirtimeScreen extends StatefulWidget {
  const BuyAirtimeScreen({
    required this.balanceKobo,
    this.initialPhone = '',
    super.key,
  });

  final int balanceKobo;
  final String initialPhone;

  @override
  State<BuyAirtimeScreen> createState() => _BuyAirtimeScreenState();
}

class _BuyAirtimeScreenState extends State<BuyAirtimeScreen> {
  final _formKey = GlobalKey<FormState>();
  final _amountController = TextEditingController();
  late final TextEditingController _phoneController;
  final _functions = MilexFunctionsClient();
  String _selectedNetwork = 'mtn';
  late String _idempotencyKey;
  var _submitting = false;
  CallableOutcome? _outcome;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _phoneController = TextEditingController(text: widget.initialPhone);
    _idempotencyKey = MilexFunctionsClient.newKey('air');
  }

  @override
  void dispose() {
    _amountController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  void _resetAttemptKey() {
    _idempotencyKey = MilexFunctionsClient.newKey('air');
  }

  Future<void> _confirmAndBuy() async {
    if (!_formKey.currentState!.validate()) {
      return;
    }

    final amountKobo = VtuModels.parseNairaToKobo(_amountController.text);
    final phoneE164 = AccountValidators.normalizePhoneToE164(
      _phoneController.text,
    );
    if (amountKobo == null || phoneE164 == null) {
      return;
    }

    if (amountKobo > widget.balanceKobo) {
      setState(() {
        _errorMessage =
            'Insufficient wallet balance (${AccountValidators.formatKobo(widget.balanceKobo)}).';
      });
      return;
    }

    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Confirm airtime purchase'),
        content: Text(
          'Buy ${AccountValidators.formatKobo(amountKobo)} '
          '${VtuModels.networkLabel(_selectedNetwork)} airtime for $phoneE164?',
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
      final result = await _functions.purchaseAirtime(
        idempotencyKey: _idempotencyKey,
        networkCode: _selectedNetwork,
        recipientPhone: phoneE164,
        amountKobo: amountKobo,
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
      return _PurchaseOutcomeScaffold(
        title: 'Airtime status',
        outcome: _outcome!,
        onNewPurchase: () => setState(() {
          _outcome = null;
          _errorMessage = null;
          _amountController.clear();
          _resetAttemptKey();
        }),
      );
    }

    return Scaffold(
      appBar: AppBar(title: const Text('Buy airtime')),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(20),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  'Available: ${AccountValidators.formatKobo(widget.balanceKobo)}',
                  style: const TextStyle(
                    fontWeight: FontWeight.w700,
                    color: Color(0xFF475569),
                  ),
                ),
                const SizedBox(height: 16),
                const Text(
                  'Select network',
                  style: TextStyle(fontWeight: FontWeight.w700),
                ),
                const SizedBox(height: 8),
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
                                  _errorMessage = null;
                                  _resetAttemptKey();
                                }),
                        ),
                      )
                      .toList(),
                ),
                const SizedBox(height: 20),
                TextFormField(
                  controller: _phoneController,
                  keyboardType: TextInputType.phone,
                  onChanged: (_) => _resetAttemptKey(),
                  decoration: const InputDecoration(
                    labelText: 'Recipient phone number',
                    hintText: '08031234567',
                    prefixIcon: Icon(Icons.phone_outlined),
                  ),
                  validator: AccountValidators.validatePhoneNumber,
                ),
                const SizedBox(height: 16),
                TextFormField(
                  controller: _amountController,
                  keyboardType: const TextInputType.numberWithOptions(
                    decimal: true,
                  ),
                  inputFormatters: [
                    FilteringTextInputFormatter.allow(RegExp(r'[\d.]')),
                  ],
                  onChanged: (_) => _resetAttemptKey(),
                  decoration: const InputDecoration(
                    labelText: 'Amount (₦)',
                    hintText: '500',
                    prefixText: '₦ ',
                  ),
                  validator: VtuModels.validateAirtimeAmount,
                ),
                const SizedBox(height: 12),
                Wrap(
                  spacing: 8,
                  runSpacing: 8,
                  children: VtuModels.quickAirtimeAmountsKobo
                      .map(
                        (kobo) => ActionChip(
                          label: Text(
                            '₦${(kobo ~/ 100)}',
                          ),
                          onPressed: _submitting
                              ? null
                              : () => setState(() {
                                  _amountController.text = '${kobo ~/ 100}';
                                  _errorMessage = null;
                                  _resetAttemptKey();
                                }),
                        ),
                      )
                      .toList(),
                ),
                if (_errorMessage != null) ...[
                  const SizedBox(height: 16),
                  Text(
                    _errorMessage!,
                    style: const TextStyle(color: Color(0xFFB91C1C)),
                  ),
                ],
                const SizedBox(height: 28),
                SizedBox(
                  width: double.infinity,
                  child: FilledButton(
                    onPressed: _submitting ? null : _confirmAndBuy,
                    child: _submitting
                        ? const SizedBox(
                            width: 20,
                            height: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Text('Continue'),
                  ),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

class _PurchaseOutcomeScaffold extends StatelessWidget {
  const _PurchaseOutcomeScaffold({
    required this.title,
    required this.outcome,
    required this.onNewPurchase,
  });

  final String title;
  final CallableOutcome outcome;
  final VoidCallback onNewPurchase;

  @override
  Widget build(BuildContext context) {
    final isSuccess = outcome.status == 'successful';
    final isFailed = outcome.status == 'failed';
    final icon = isSuccess
        ? Icons.check_circle_outline
        : isFailed
        ? Icons.error_outline
        : Icons.hourglass_top_outlined;
    final color = isSuccess
        ? const Color(0xFF10B981)
        : isFailed
        ? const Color(0xFFB91C1C)
        : const Color(0xFFB45309);

    return Scaffold(
      appBar: AppBar(title: Text(title)),
      body: SafeArea(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisAlignment: MainAxisAlignment.center,
            children: [
              Icon(icon, size: 64, color: color),
              const SizedBox(height: 16),
              Text(
                VtuModels.readableStatus(outcome.status),
                style: Theme.of(context).textTheme.headlineSmall?.copyWith(
                  fontWeight: FontWeight.w800,
                ),
              ),
              const SizedBox(height: 8),
              Text(outcome.message, textAlign: TextAlign.center),
              const SizedBox(height: 12),
              Text(
                'Ref: ${outcome.internalReference}',
                style: const TextStyle(color: Color(0xFF64748B)),
              ),
              const SizedBox(height: 28),
              SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: () => Navigator.of(context).pop(),
                  child: const Text('Back to home'),
                ),
              ),
              if (isSuccess || isFailed) ...[
                const SizedBox(height: 8),
                TextButton(
                  onPressed: onNewPurchase,
                  child: const Text('Make another purchase'),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
