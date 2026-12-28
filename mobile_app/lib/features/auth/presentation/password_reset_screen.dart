import 'package:firebase_auth/firebase_auth.dart';
import 'package:material_ui/material_ui.dart';

import '../../../app/app_environment.dart';
import '../../account/domain/account_validators.dart';

class PasswordResetScreen extends StatefulWidget {
  const PasswordResetScreen({this.initialEmail = '', super.key});

  final String initialEmail;

  @override
  State<PasswordResetScreen> createState() => _PasswordResetScreenState();
}

class _PasswordResetScreenState extends State<PasswordResetScreen> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _emailController;
  var _submitting = false;
  var _submitted = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _emailController = TextEditingController(text: widget.initialEmail);
  }

  @override
  void dispose() {
    _emailController.dispose();
    super.dispose();
  }

  Future<void> _sendResetLink() async {
    if (!_formKey.currentState!.validate()) {
      return;
    }

    setState(() {
      _submitting = true;
      _errorMessage = null;
    });

    try {
      await FirebaseAuth.instance.sendPasswordResetEmail(
        email: _emailController.text.trim(),
      );
      if (!mounted) {
        return;
      }
      setState(() => _submitted = true);
    } on FirebaseAuthException catch (error) {
      if (!mounted) {
        return;
      }
      if (error.code == 'user-not-found') {
        // Avoid confirming whether an email is registered.
        setState(() => _submitted = true);
        return;
      }
      setState(() => _errorMessage = _readableResetError(error));
    } catch (_) {
      if (!mounted) {
        return;
      }
      setState(() => _errorMessage = 'We could not send the reset link.');
    } finally {
      if (mounted) {
        setState(() => _submitting = false);
      }
    }
  }

  String _readableResetError(FirebaseAuthException error) {
    return switch (error.code) {
      'invalid-email' => 'Enter a valid email address.',
      'too-many-requests' => 'Too many attempts. Please wait and try again.',
      'network-request-failed' => 'Check your connection and try again.',
      _ => 'We could not send the reset link. Please try again.',
    };
  }

  @override
  Widget build(BuildContext context) {
    const navy = Color(0xFF10243E);
    const signal = Color(0xFF10B981);

    return Scaffold(
      appBar: AppBar(title: const Text('Reset password')),
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 24, 24, 32),
          child: _submitted
              ? _ResetConfirmationCard(
                  email: _emailController.text.trim(),
                  navy: navy,
                  signal: signal,
                  onDone: () => Navigator.of(context).pop(),
                )
              : Form(
                  key: _formKey,
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(
                        'Forgot your password?',
                        style: Theme.of(context).textTheme.headlineSmall
                            ?.copyWith(color: navy, fontWeight: FontWeight.w800),
                      ),
                      const SizedBox(height: 10),
                      Text(
                        'Enter your email address and we will send a password '
                        'reset link if an account exists.',
                        style: Theme.of(context).textTheme.bodyMedium
                            ?.copyWith(color: const Color(0xFF475569)),
                      ),
                      if (AppEnvironment.useFirebaseEmulators) ...[
                        const SizedBox(height: 16),
                        const _InfoBanner(
                          icon: Icons.science_outlined,
                          message:
                              'Local test mode: reset links appear in the '
                              'Auth Emulator logs instead of a real inbox.',
                        ),
                      ],
                      const SizedBox(height: 24),
                      TextFormField(
                        controller: _emailController,
                        autocorrect: false,
                        keyboardType: TextInputType.emailAddress,
                        textInputAction: TextInputAction.done,
                        onFieldSubmitted: (_) => _sendResetLink(),
                        decoration: const InputDecoration(
                          labelText: 'Email address',
                          prefixIcon: Icon(Icons.alternate_email),
                        ),
                        validator: AccountValidators.validateEmail,
                      ),
                      if (_errorMessage != null) ...[
                        const SizedBox(height: 16),
                        Text(
                          _errorMessage!,
                          style: const TextStyle(color: Color(0xFFB91C1C)),
                        ),
                      ],
                      const SizedBox(height: 24),
                      SizedBox(
                        width: double.infinity,
                        child: FilledButton(
                          onPressed: _submitting ? null : _sendResetLink,
                          child: _submitting
                              ? const SizedBox(
                                  width: 20,
                                  height: 20,
                                  child: CircularProgressIndicator(
                                    strokeWidth: 2,
                                  ),
                                )
                              : const Text('Send reset link'),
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

class _ResetConfirmationCard extends StatelessWidget {
  const _ResetConfirmationCard({
    required this.email,
    required this.navy,
    required this.signal,
    required this.onDone,
  });

  final String email;
  final Color navy;
  final Color signal;
  final VoidCallback onDone;

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Icon(Icons.mark_email_read_outlined, size: 48, color: signal),
        const SizedBox(height: 16),
        Text(
          'Check your email',
          style: Theme.of(context).textTheme.headlineSmall
              ?.copyWith(color: navy, fontWeight: FontWeight.w800),
        ),
        const SizedBox(height: 10),
        Text(
          'If an account exists for $email, a password reset link has been '
          'sent. Follow the instructions in the message to set a new password.',
          style: Theme.of(context).textTheme.bodyMedium
              ?.copyWith(color: const Color(0xFF475569)),
        ),
        const SizedBox(height: 24),
        SizedBox(
          width: double.infinity,
          child: FilledButton(
            onPressed: onDone,
            child: const Text('Back to sign in'),
          ),
        ),
      ],
    );
  }
}

class _InfoBanner extends StatelessWidget {
  const _InfoBanner({required this.icon, required this.message});

  final IconData icon;
  final String message;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: const Color(0xFFF0FDF4),
        borderRadius: BorderRadius.circular(12),
      ),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Row(
          children: [
            Icon(icon, color: const Color(0xFF10B981)),
            const SizedBox(width: 10),
            Expanded(child: Text(message)),
          ],
        ),
      ),
    );
  }
}
