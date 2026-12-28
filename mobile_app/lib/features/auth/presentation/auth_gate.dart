import 'package:firebase_auth/firebase_auth.dart';
import 'package:material_ui/material_ui.dart';

import '../../../app/app_environment.dart';
import '../../account/domain/account_validators.dart';
import '../../account/presentation/account_home_screen.dart';
import 'password_reset_screen.dart';

class AuthGate extends StatelessWidget {
  const AuthGate({super.key});

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<User?>(
      stream: FirebaseAuth.instance.authStateChanges(),
      builder: (context, snapshot) {
        if (snapshot.connectionState == ConnectionState.waiting) {
          return const _AppLoadingScreen();
        }

        final user = snapshot.data;
        if (user == null) {
          return const EmailAuthScreen();
        }

        return AccountHomeScreen(user: user);
      },
    );
  }
}

class EmailAuthScreen extends StatefulWidget {
  const EmailAuthScreen({super.key});

  @override
  State<EmailAuthScreen> createState() => _EmailAuthScreenState();
}

class _EmailAuthScreenState extends State<EmailAuthScreen> {
  final _formKey = GlobalKey<FormState>();
  final _emailController = TextEditingController();
  final _passwordController = TextEditingController();
  final _confirmationController = TextEditingController();
  var _creatingAccount = true;
  var _obscurePassword = true;
  var _obscureConfirmation = true;
  var _submitting = false;
  String? _errorMessage;

  @override
  void dispose() {
    _emailController.dispose();
    _passwordController.dispose();
    _confirmationController.dispose();
    super.dispose();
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
      final email = _emailController.text.trim();
      final password = _passwordController.text;

      if (_creatingAccount) {
        final credential = await FirebaseAuth.instance
            .createUserWithEmailAndPassword(email: email, password: password);
        // Trigger verification email best-effort without blocking onboarding.
        try {
          await credential.user?.sendEmailVerification();
        } catch (_) {
          // User can resend from AccountHomeScreen.
        }
      } else {
        await FirebaseAuth.instance.signInWithEmailAndPassword(
          email: email,
          password: password,
        );
      }
    } on FirebaseAuthException catch (error) {
      if (!mounted) {
        return;
      }
      setState(() => _errorMessage = _readableAuthError(error));
    } catch (_) {
      if (!mounted) {
        return;
      }
      setState(() => _errorMessage = 'We could not complete that request.');
    } finally {
      if (mounted) {
        setState(() => _submitting = false);
      }
    }
  }

  void _openPasswordReset() {
    Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) =>
            PasswordResetScreen(initialEmail: _emailController.text.trim()),
      ),
    );
  }

  String _readableAuthError(FirebaseAuthException error) {
    return switch (error.code) {
      'email-already-in-use' => 'An account already exists for this email.',
      'invalid-credential' => 'The email address or password is incorrect.',
      'invalid-email' => 'Enter a valid email address.',
      'network-request-failed' => 'Check your connection and try again.',
      'too-many-requests' => 'Too many attempts. Please wait and try again.',
      'user-disabled' => 'This account has been disabled. Contact support.',
      'weak-password' => 'Use a stronger password with at least 12 characters.',
      'user-not-found' => 'No account was found for this email address.',
      'wrong-password' => 'The email address or password is incorrect.',
      _ => 'We could not complete that request. Please try again.',
    };
  }

  @override
  Widget build(BuildContext context) {
    const navy = Color(0xFF10243E);
    const signal = Color(0xFF10B981);
    final isLocalMode = AppEnvironment.useFirebaseEmulators;

    return Scaffold(
      body: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(28, 32, 28, 28),
          child: Form(
            key: _formKey,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Container(
                  width: 52,
                  height: 52,
                  alignment: Alignment.center,
                  decoration: BoxDecoration(
                    color: navy,
                    borderRadius: BorderRadius.circular(16),
                  ),
                  child: const Text(
                    'M',
                    style: TextStyle(
                      color: Colors.white,
                      fontSize: 24,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                ),
                const SizedBox(height: 44),
                Text(
                  _creatingAccount
                      ? 'Create your MilexTopup account'
                      : 'Welcome back',
                  style: Theme.of(context).textTheme.headlineMedium
                      ?.copyWith(color: navy, fontWeight: FontWeight.w800),
                ),
                const SizedBox(height: 10),
                Text(
                  _creatingAccount
                      ? 'Your wallet and profile are created securely by the backend.'
                      : 'Sign in to continue securely.',
                  style: Theme.of(context).textTheme.bodyLarge
                      ?.copyWith(color: const Color(0xFF475569)),
                ),
                if (isLocalMode) ...[
                  const SizedBox(height: 20),
                  _LocalModeNotice(signal: signal),
                ],
                const SizedBox(height: 28),
                TextFormField(
                  controller: _emailController,
                  autocorrect: false,
                  keyboardType: TextInputType.emailAddress,
                  textInputAction: TextInputAction.next,
                  decoration: const InputDecoration(
                    labelText: 'Email address',
                    prefixIcon: Icon(Icons.alternate_email),
                  ),
                  validator: AccountValidators.validateEmail,
                ),
                const SizedBox(height: 16),
                TextFormField(
                  controller: _passwordController,
                  obscureText: _obscurePassword,
                  textInputAction: _creatingAccount
                      ? TextInputAction.next
                      : TextInputAction.done,
                  onFieldSubmitted: (_) {
                    if (!_creatingAccount) {
                      _submit();
                    }
                  },
                  decoration: InputDecoration(
                    labelText: 'Password',
                    helperText: _creatingAccount
                        ? 'Minimum 12 characters'
                        : null,
                    prefixIcon: const Icon(Icons.lock_outline),
                    suffixIcon: IconButton(
                      tooltip: _obscurePassword
                          ? 'Show password'
                          : 'Hide password',
                      onPressed: () =>
                          setState(() => _obscurePassword = !_obscurePassword),
                      icon: Icon(
                        _obscurePassword
                            ? Icons.visibility_outlined
                            : Icons.visibility_off_outlined,
                      ),
                    ),
                  ),
                  validator: (value) => AccountValidators.validatePassword(
                    value,
                    isSignUp: _creatingAccount,
                  ),
                ),
                if (!_creatingAccount) ...[
                  const SizedBox(height: 4),
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton(
                      onPressed: _submitting ? null : _openPasswordReset,
                      child: const Text('Forgot password?'),
                    ),
                  ),
                ],
                if (_creatingAccount) ...[
                  const SizedBox(height: 16),
                  TextFormField(
                    controller: _confirmationController,
                    obscureText: _obscureConfirmation,
                    textInputAction: TextInputAction.done,
                    onFieldSubmitted: (_) => _submit(),
                    decoration: InputDecoration(
                      labelText: 'Confirm password',
                      prefixIcon: const Icon(Icons.lock_reset_outlined),
                      suffixIcon: IconButton(
                        tooltip: _obscureConfirmation
                            ? 'Show password'
                            : 'Hide password',
                        onPressed: () => setState(
                          () => _obscureConfirmation = !_obscureConfirmation,
                        ),
                        icon: Icon(
                          _obscureConfirmation
                              ? Icons.visibility_outlined
                              : Icons.visibility_off_outlined,
                        ),
                      ),
                    ),
                    validator: (value) {
                      if (value != _passwordController.text) {
                        return 'Passwords do not match.';
                      }
                      return null;
                    },
                  ),
                ],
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
                    onPressed: _submitting ? null : _submit,
                    child: _submitting
                        ? const SizedBox(
                            width: 20,
                            height: 20,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : Text(
                            _creatingAccount ? 'Create account' : 'Sign in',
                          ),
                  ),
                ),
                const SizedBox(height: 12),
                Center(
                  child: TextButton(
                    onPressed: _submitting
                        ? null
                        : () => setState(() {
                            _creatingAccount = !_creatingAccount;
                            _errorMessage = null;
                            _confirmationController.clear();
                          }),
                    child: Text(
                      _creatingAccount
                          ? 'Already have an account? Sign in'
                          : 'New to MilexTopup? Create an account',
                    ),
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

class MilexWelcomeScreen extends StatelessWidget {
  const MilexWelcomeScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return const Scaffold(body: Center(child: Text('MilexTopup secure foundation')));
  }
}

class _LocalModeNotice extends StatelessWidget {
  const _LocalModeNotice({required this.signal});

  final Color signal;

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
            Icon(Icons.science_outlined, color: signal),
            const SizedBox(width: 10),
            const Expanded(
              child: Text(
                'Secure local test mode — no production account is created.',
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _AppLoadingScreen extends StatelessWidget {
  const _AppLoadingScreen();

  @override
  Widget build(BuildContext context) {
    return const Scaffold(body: Center(child: CircularProgressIndicator()));
  }
}
