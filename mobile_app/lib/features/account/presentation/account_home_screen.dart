import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:material_ui/material_ui.dart';

import '../../../app/app_environment.dart';
import '../../history/presentation/transactions_history_screen.dart';
import '../../notifications/presentation/notifications_screen.dart';
import '../../services/presentation/buy_airtime_screen.dart';
import '../../services/presentation/buy_data_screen.dart';
import '../../services/presentation/fund_wallet_screen.dart';
import '../../support/presentation/support_screen.dart';
import '../domain/account_validators.dart';

class AccountHomeScreen extends StatefulWidget {
  const AccountHomeScreen({required this.user, super.key});

  final User user;

  @override
  State<AccountHomeScreen> createState() => _AccountHomeScreenState();
}

class _AccountHomeScreenState extends State<AccountHomeScreen> {
  late bool _emailVerified;
  var _currentTab = 0;
  var _sendingVerification = false;
  var _refreshingStatus = false;
  String? _bannerFeedback;
  var _bannerIsError = false;
  int _streamRetrySeed = 0;

  @override
  void initState() {
    super.initState();
    _emailVerified = widget.user.emailVerified;
  }

  @override
  void didUpdateWidget(covariant AccountHomeScreen oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.user.uid != widget.user.uid) {
      _emailVerified = widget.user.emailVerified;
      _bannerFeedback = null;
      _bannerIsError = false;
      _currentTab = 0;
    }
  }

  Future<void> _sendVerificationEmail() async {
    setState(() {
      _sendingVerification = true;
      _bannerFeedback = null;
      _bannerIsError = false;
    });

    try {
      await widget.user.sendEmailVerification();
      if (!mounted) {
        return;
      }
      setState(() {
        _bannerFeedback = AppEnvironment.useFirebaseEmulators
            ? 'Verification link generated. Check the Auth Emulator logs.'
            : 'Verification email sent. Check your inbox and spam folder.';
      });
    } on FirebaseAuthException catch (error) {
      if (!mounted) {
        return;
      }
      setState(() {
        _bannerIsError = true;
        _bannerFeedback = switch (error.code) {
          'too-many-requests' =>
            'Too many requests. Please wait a minute before retrying.',
          'network-request-failed' => 'Check your connection and try again.',
          _ => 'We could not send the verification email. Please try again.',
        };
      });
    } catch (_) {
      if (!mounted) {
        return;
      }
      setState(() {
        _bannerIsError = true;
        _bannerFeedback = 'We could not send the verification email.';
      });
    } finally {
      if (mounted) {
        setState(() => _sendingVerification = false);
      }
    }
  }

  Future<void> _refreshVerificationStatus() async {
    setState(() {
      _refreshingStatus = true;
      _bannerFeedback = null;
      _bannerIsError = false;
    });

    try {
      await widget.user.reload();
      final refreshed = FirebaseAuth.instance.currentUser;
      if (!mounted) {
        return;
      }
      final verified = refreshed?.emailVerified ?? false;
      setState(() {
        _emailVerified = verified;
        _bannerFeedback = verified
            ? 'Your email address is now verified.'
            : 'Not verified yet. Open the link in your email, then tap check again.';
      });
    } on FirebaseAuthException catch (error) {
      if (!mounted) {
        return;
      }
      setState(() {
        _bannerIsError = true;
        _bannerFeedback = error.code == 'network-request-failed'
            ? 'Check your connection and try again.'
            : 'Could not refresh verification status.';
      });
    } catch (_) {
      if (!mounted) {
        return;
      }
      setState(() {
        _bannerIsError = true;
        _bannerFeedback = 'Could not refresh verification status.';
      });
    } finally {
      if (mounted) {
        setState(() => _refreshingStatus = false);
      }
    }
  }

  Future<void> _openProfileEditor(Map<String, dynamic> profileData) async {
    final saved = await showModalBottomSheet<bool>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) => _ProfileEditorSheet(
        userId: widget.user.uid,
        initialDisplayName: (profileData['displayName'] as String?) ?? '',
        initialPhoneNumber: (profileData['phoneNumber'] as String?) ?? '',
      ),
    );

    if (saved == true && mounted) {
      ScaffoldMessenger.of(
        context,
      ).showSnackBar(const SnackBar(content: Text('Profile updated.')));
    }
  }

  Future<void> _confirmSignOut() async {
    await FirebaseAuth.instance.signOut();
  }

  void _retryStreams() {
    setState(() => _streamRetrySeed++);
  }

  void _push(Widget screen) {
    Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => screen));
  }

  @override
  Widget build(BuildContext context) {
    final profileDoc = FirebaseFirestore.instance.doc(
      'users/${widget.user.uid}',
    );
    final walletDoc = FirebaseFirestore.instance.doc(
      'wallets/${widget.user.uid}',
    );

    return Scaffold(
      appBar: AppBar(
        title: Text(
          switch (_currentTab) {
            1 => 'History',
            2 => 'Alerts',
            3 => 'Account',
            _ => 'MilexTopup',
          },
        ),
        actions: [
          IconButton(
            tooltip: 'Sign out',
            onPressed: _confirmSignOut,
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: SafeArea(
        child: StreamBuilder<DocumentSnapshot<Map<String, dynamic>>>(
          key: ValueKey('profile_$_streamRetrySeed'),
          stream: profileDoc.snapshots(),
          builder: (context, profileSnapshot) {
            if (profileSnapshot.hasError) {
              return _FullScreenStatusState(
                icon: Icons.cloud_off_outlined,
                title: 'Could not load your account',
                message: _readableFirestoreError(profileSnapshot.error),
                actionLabel: 'Retry',
                onAction: _retryStreams,
              );
            }

            if (profileSnapshot.connectionState == ConnectionState.waiting &&
                !profileSnapshot.hasData) {
              return const _FullScreenLoadingState(
                message: 'Loading your MilexTopup account...',
              );
            }

            final profileData = profileSnapshot.data?.data();
            if (profileData == null) {
              return _FullScreenLoadingState(
                message: 'Setting up your secure account profile...',
                secondaryActionLabel: 'Refresh',
                onSecondaryAction: _retryStreams,
              );
            }

            final accountStatus = (profileData['status'] as String?) ?? '';
            if (accountStatus != 'active') {
              return _RestrictedAccountView(
                status: accountStatus.isEmpty ? 'unavailable' : accountStatus,
                onSignOut: _confirmSignOut,
              );
            }

            final displayName = (profileData['displayName'] as String?)?.trim();
            final phoneNumber = (profileData['phoneNumber'] as String?)?.trim();
            final profileComplete =
                (displayName?.isNotEmpty ?? false) &&
                (phoneNumber?.isNotEmpty ?? false);

            return StreamBuilder<DocumentSnapshot<Map<String, dynamic>>>(
              key: ValueKey('wallet_$_streamRetrySeed'),
              stream: walletDoc.snapshots(),
              builder: (context, walletSnapshot) {
                final walletData = walletSnapshot.data?.data();
                final balanceKobo = walletData?['balanceKobo'] is int
                    ? walletData!['balanceKobo'] as int
                    : 0;

                return switch (_currentTab) {
                  1 => TransactionsHistoryScreen(userId: widget.user.uid),
                  2 => NotificationsScreen(userId: widget.user.uid),
                  3 => _AccountTabBody(
                    email: widget.user.email ?? 'Signed-in customer',
                    displayName: displayName,
                    phoneNumber: phoneNumber,
                    emailVerified: _emailVerified,
                    profileComplete: profileComplete,
                    sendingVerification: _sendingVerification,
                    refreshingStatus: _refreshingStatus,
                    bannerFeedback: _bannerFeedback,
                    bannerIsError: _bannerIsError,
                    onSendVerification: _sendVerificationEmail,
                    onCheckVerification: _refreshVerificationStatus,
                    onEditProfile: () => _openProfileEditor(profileData),
                    onOpenVirtualAccount: () =>
                        _push(FundWalletScreen(userId: widget.user.uid)),
                    onOpenSupport: () =>
                        _push(SupportScreen(userId: widget.user.uid)),
                    onSignOut: _confirmSignOut,
                  ),
                  _ => _HomeTabBody(
                    userId: widget.user.uid,
                    email: widget.user.email ?? 'Signed-in customer',
                    displayName: displayName,
                    profileComplete: profileComplete,
                    emailVerified: _emailVerified,
                    sendingVerification: _sendingVerification,
                    refreshingStatus: _refreshingStatus,
                    bannerFeedback: _bannerFeedback,
                    bannerIsError: _bannerIsError,
                    walletSnapshot: walletSnapshot,
                    onRetry: _retryStreams,
                    onSendVerification: _sendVerificationEmail,
                    onCheckVerification: _refreshVerificationStatus,
                    onFundWallet: () =>
                        _push(FundWalletScreen(userId: widget.user.uid)),
                    onBuyAirtime: () => _push(
                      BuyAirtimeScreen(
                        balanceKobo: balanceKobo,
                        initialPhone: phoneNumber ?? '',
                      ),
                    ),
                    onBuyData: () => _push(
                      BuyDataScreen(
                        balanceKobo: balanceKobo,
                        initialPhone: phoneNumber ?? '',
                      ),
                    ),
                    onViewHistory: () => setState(() => _currentTab = 1),
                  ),
                };
              },
            );
          },
        ),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _currentTab,
        onDestinationSelected: (index) => setState(() => _currentTab = index),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.home_outlined),
            selectedIcon: Icon(Icons.home),
            label: 'Home',
          ),
          NavigationDestination(
            icon: Icon(Icons.receipt_long_outlined),
            selectedIcon: Icon(Icons.receipt_long),
            label: 'History',
          ),
          NavigationDestination(
            icon: Icon(Icons.notifications_outlined),
            selectedIcon: Icon(Icons.notifications),
            label: 'Alerts',
          ),
          NavigationDestination(
            icon: Icon(Icons.person_outline),
            selectedIcon: Icon(Icons.person),
            label: 'Account',
          ),
        ],
      ),
    );
  }

  String _readableFirestoreError(Object? error) {
    if (error is FirebaseException) {
      return switch (error.code) {
        'permission-denied' =>
          'You do not have permission to view this record.',
        'unavailable' => 'Service is temporarily unavailable. Try again.',
        _ => 'We could not load your data right now. Please try again.',
      };
    }
    return 'We could not load your data right now. Please try again.';
  }
}

class _HomeTabBody extends StatelessWidget {
  const _HomeTabBody({
    required this.userId,
    required this.email,
    required this.displayName,
    required this.profileComplete,
    required this.emailVerified,
    required this.sendingVerification,
    required this.refreshingStatus,
    required this.bannerFeedback,
    required this.bannerIsError,
    required this.walletSnapshot,
    required this.onRetry,
    required this.onSendVerification,
    required this.onCheckVerification,
    required this.onFundWallet,
    required this.onBuyAirtime,
    required this.onBuyData,
    required this.onViewHistory,
  });

  final String userId;
  final String email;
  final String? displayName;
  final bool profileComplete;
  final bool emailVerified;
  final bool sendingVerification;
  final bool refreshingStatus;
  final String? bannerFeedback;
  final bool bannerIsError;
  final AsyncSnapshot<DocumentSnapshot<Map<String, dynamic>>> walletSnapshot;
  final VoidCallback onRetry;
  final VoidCallback onSendVerification;
  final VoidCallback onCheckVerification;
  final VoidCallback onFundWallet;
  final VoidCallback onBuyAirtime;
  final VoidCallback onBuyData;
  final VoidCallback onViewHistory;

  @override
  Widget build(BuildContext context) {
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (AppEnvironment.useFirebaseEmulators) ...[
            const _InlineBanner(
              icon: Icons.science_outlined,
              backgroundColor: Color(0xFFF0FDF4),
              foregroundColor: Color(0xFF065F46),
              iconColor: Color(0xFF10B981),
              message: 'Local test mode — connected to local emulators only.',
            ),
            const SizedBox(height: 14),
          ],
          Text(
            profileComplete ? 'Welcome, $displayName' : 'Welcome',
            style: Theme.of(context).textTheme.headlineSmall?.copyWith(
              color: const Color(0xFF10243E),
              fontWeight: FontWeight.w800,
            ),
          ),
          const SizedBox(height: 2),
          Text(
            email,
            style: Theme.of(
              context,
            ).textTheme.bodyMedium?.copyWith(color: const Color(0xFF475569)),
          ),
          if (!emailVerified) ...[
            const SizedBox(height: 14),
            _EmailVerificationCard(
              sending: sendingVerification,
              refreshing: refreshingStatus,
              feedback: bannerFeedback,
              feedbackIsError: bannerIsError,
              onSend: onSendVerification,
              onCheckStatus: onCheckVerification,
            ),
          ],
          const SizedBox(height: 18),
          _WalletCard(snapshot: walletSnapshot, onRetry: onRetry),
          const SizedBox(height: 18),
          Text(
            'Quick actions',
            style: Theme.of(context).textTheme.titleMedium?.copyWith(
              fontWeight: FontWeight.w800,
              color: const Color(0xFF10243E),
            ),
          ),
          const SizedBox(height: 10),
          Row(
            children: [
              Expanded(
                child: _QuickActionTile(
                  icon: Icons.account_balance_outlined,
                  label: 'Fund\nwallet',
                  onTap: onFundWallet,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _QuickActionTile(
                  icon: Icons.phone_android_outlined,
                  label: 'Buy\nairtime',
                  onTap: onBuyAirtime,
                ),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: _QuickActionTile(
                  icon: Icons.wifi_outlined,
                  label: 'Buy\ndata',
                  onTap: onBuyData,
                ),
              ),
            ],
          ),
          const SizedBox(height: 22),
          Row(
            mainAxisAlignment: MainAxisAlignment.spaceBetween,
            children: [
              Text(
                'Recent activity',
                style: Theme.of(context).textTheme.titleMedium?.copyWith(
                  fontWeight: FontWeight.w800,
                  color: const Color(0xFF10243E),
                ),
              ),
              TextButton(
                onPressed: onViewHistory,
                child: const Text('See all'),
              ),
            ],
          ),
          _RecentLedgerPreview(userId: userId),
        ],
      ),
    );
  }
}

class _QuickActionTile extends StatelessWidget {
  const _QuickActionTile({
    required this.icon,
    required this.label,
    required this.onTap,
  });

  final IconData icon;
  final String label;
  final VoidCallback onTap;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: InkWell(
        borderRadius: BorderRadius.circular(16),
        onTap: onTap,
        child: Padding(
          padding: const EdgeInsets.symmetric(vertical: 16, horizontal: 8),
          child: Column(
            children: [
              Icon(icon, color: const Color(0xFF10243E), size: 28),
              const SizedBox(height: 8),
              Text(
                label,
                textAlign: TextAlign.center,
                style: const TextStyle(
                  fontWeight: FontWeight.w700,
                  fontSize: 13,
                  color: Color(0xFF0F172A),
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

class _RecentLedgerPreview extends StatelessWidget {
  const _RecentLedgerPreview({required this.userId});

  final String userId;

  @override
  Widget build(BuildContext context) {
    // Matches deployed composite index: wallet_transactions (userId, createdAt DESC).
    final query = FirebaseFirestore.instance
        .collection('wallet_transactions')
        .where('userId', isEqualTo: userId)
        .orderBy('createdAt', descending: true)
        .limit(5);

    return StreamBuilder<QuerySnapshot<Map<String, dynamic>>>(
      stream: query.snapshots(),
      builder: (context, snapshot) {
        if (snapshot.hasError) {
          return const Card(
            child: Padding(
              padding: EdgeInsets.all(16),
              child: Text('Could not load recent activity.'),
            ),
          );
        }
        final docs = snapshot.data?.docs ?? [];
        if (docs.isEmpty) {
          return const Card(
            child: Padding(
              padding: EdgeInsets.all(18),
              child: Text(
                'No transactions yet. Fund your wallet to get started.',
                style: TextStyle(color: Color(0xFF64748B)),
              ),
            ),
          );
        }

        return Column(
          children: docs.map((doc) {
            final data = doc.data();
            final amountKobo = data['amountKobo'] as int? ?? 0;
            final currency = '${data['currency'] ?? 'NGN'}';
            final type = '${data['type'] ?? 'entry'}'.toUpperCase();
            final isDebit = data['type'] == 'debit';

            return Padding(
              padding: const EdgeInsets.only(bottom: 8),
              child: Card(
                child: ListTile(
                  leading: Icon(
                    isDebit ? Icons.north_east : Icons.south_west,
                    color: isDebit
                        ? const Color(0xFFB91C1C)
                        : const Color(0xFF10B981),
                  ),
                  title: Text(
                    type,
                    style: const TextStyle(fontWeight: FontWeight.w700),
                  ),
                  subtitle: Text('${data['source'] ?? ''}'),
                  trailing: Text(
                    '${isDebit ? '-' : '+'}${AccountValidators.formatKobo(amountKobo, currency: currency)}',
                    style: TextStyle(
                      fontWeight: FontWeight.w700,
                      color: isDebit
                          ? const Color(0xFFB91C1C)
                          : const Color(0xFF065F46),
                    ),
                  ),
                ),
              ),
            );
          }).toList(),
        );
      },
    );
  }
}

class _AccountTabBody extends StatelessWidget {
  const _AccountTabBody({
    required this.email,
    required this.displayName,
    required this.phoneNumber,
    required this.emailVerified,
    required this.profileComplete,
    required this.sendingVerification,
    required this.refreshingStatus,
    required this.bannerFeedback,
    required this.bannerIsError,
    required this.onSendVerification,
    required this.onCheckVerification,
    required this.onEditProfile,
    required this.onOpenVirtualAccount,
    required this.onOpenSupport,
    required this.onSignOut,
  });

  final String email;
  final String? displayName;
  final String? phoneNumber;
  final bool emailVerified;
  final bool profileComplete;
  final bool sendingVerification;
  final bool refreshingStatus;
  final String? bannerFeedback;
  final bool bannerIsError;
  final VoidCallback onSendVerification;
  final VoidCallback onCheckVerification;
  final VoidCallback onEditProfile;
  final VoidCallback onOpenVirtualAccount;
  final VoidCallback onOpenSupport;
  final VoidCallback onSignOut;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(20),
      children: [
        if (!emailVerified) ...[
          _EmailVerificationCard(
            sending: sendingVerification,
            refreshing: refreshingStatus,
            feedback: bannerFeedback,
            feedbackIsError: bannerIsError,
            onSend: onSendVerification,
            onCheckStatus: onCheckVerification,
          ),
          const SizedBox(height: 16),
        ],
        _ProfileSummaryCard(
          displayName: displayName,
          phoneNumber: phoneNumber,
          emailVerified: emailVerified,
          isComplete: profileComplete,
          onEdit: onEditProfile,
        ),
        const SizedBox(height: 12),
        Card(
          child: ListTile(
            leading: const Icon(Icons.account_balance_outlined),
            title: const Text('Dedicated virtual account'),
            subtitle: Text(email),
            trailing: const Icon(Icons.chevron_right),
            onTap: onOpenVirtualAccount,
          ),
        ),
        const SizedBox(height: 10),
        Card(
          child: ListTile(
            leading: const Icon(Icons.support_agent_outlined),
            title: const Text('Support & help'),
            subtitle: const Text('Open a ticket or check ticket status'),
            trailing: const Icon(Icons.chevron_right),
            onTap: onOpenSupport,
          ),
        ),
        const SizedBox(height: 20),
        OutlinedButton.icon(
          onPressed: onSignOut,
          icon: const Icon(Icons.logout),
          label: const Text('Sign out'),
        ),
      ],
    );
  }
}

class _EmailVerificationCard extends StatelessWidget {
  const _EmailVerificationCard({
    required this.sending,
    required this.refreshing,
    required this.feedback,
    required this.feedbackIsError,
    required this.onSend,
    required this.onCheckStatus,
  });

  final bool sending;
  final bool refreshing;
  final String? feedback;
  final bool feedbackIsError;
  final VoidCallback onSend;
  final VoidCallback onCheckStatus;

  @override
  Widget build(BuildContext context) {
    return Card(
      color: const Color(0xFFFFFBEB),
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            const Row(
              children: [
                Icon(Icons.mark_email_unread_outlined, color: Color(0xFFB45309)),
                SizedBox(width: 8),
                Expanded(
                  child: Text(
                    'Verify your email address',
                    style: TextStyle(
                      fontWeight: FontWeight.w700,
                      color: Color(0xFF78350F),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 8),
            const Text(
              'Verifying your email helps protect your account and recover '
              'access later.',
              style: TextStyle(color: Color(0xFF78350F)),
            ),
            if (feedback != null) ...[
              const SizedBox(height: 10),
              Text(
                feedback!,
                style: TextStyle(
                  color: feedbackIsError
                      ? const Color(0xFFB91C1C)
                      : const Color(0xFF065F46),
                  fontWeight: FontWeight.w600,
                ),
              ),
            ],
            const SizedBox(height: 12),
            Wrap(
              spacing: 8,
              runSpacing: 8,
              children: [
                FilledButton.tonal(
                  onPressed: sending || refreshing ? null : onSend,
                  child: sending
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Text('Send link'),
                ),
                OutlinedButton(
                  onPressed: sending || refreshing ? null : onCheckStatus,
                  child: refreshing
                      ? const SizedBox(
                          width: 16,
                          height: 16,
                          child: CircularProgressIndicator(strokeWidth: 2),
                        )
                      : const Text("I've verified"),
                ),
              ],
            ),
          ],
        ),
      ),
    );
  }
}

class _WalletCard extends StatelessWidget {
  const _WalletCard({required this.snapshot, required this.onRetry});

  final AsyncSnapshot<DocumentSnapshot<Map<String, dynamic>>> snapshot;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) {
    const navy = Color(0xFF10243E);

    if (snapshot.hasError) {
      return Card(
        child: Padding(
          padding: const EdgeInsets.all(20),
          child: Row(
            children: [
              const Icon(Icons.error_outline, color: Color(0xFFB91C1C)),
              const SizedBox(width: 12),
              const Expanded(
                child: Text('Could not load wallet balance right now.'),
              ),
              TextButton(onPressed: onRetry, child: const Text('Retry')),
            ],
          ),
        ),
      );
    }

    final data = snapshot.data?.data();
    final balanceKobo = data?['balanceKobo'];
    final currency = (data?['currency'] as String?) ?? 'NGN';
    final walletStatus = (data?['status'] as String?) ?? '';
    final isReady =
        snapshot.hasData &&
        data != null &&
        balanceKobo is int &&
        walletStatus.isNotEmpty;

    return Card(
      color: navy,
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: isReady
            ? Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Row(
                    mainAxisAlignment: MainAxisAlignment.spaceBetween,
                    children: [
                      const Text(
                        'Available balance',
                        style: TextStyle(color: Color(0xFFCBD5E1)),
                      ),
                      _StatusChip(
                        label: walletStatus == 'active'
                            ? 'Active'
                            : walletStatus,
                        isPositive: walletStatus == 'active',
                      ),
                    ],
                  ),
                  const SizedBox(height: 10),
                  Text(
                    AccountValidators.formatKobo(
                      balanceKobo,
                      currency: currency,
                    ),
                    style: Theme.of(context).textTheme.headlineMedium?.copyWith(
                      color: Colors.white,
                      fontWeight: FontWeight.w800,
                    ),
                  ),
                  const SizedBox(height: 10),
                  Text(
                    walletStatus == 'active'
                        ? 'Balance is read-only and managed by the backend.'
                        : 'This wallet is currently restricted ($walletStatus).',
                    style: const TextStyle(color: Color(0xFFCBD5E1)),
                  ),
                ],
              )
            : const Row(
                children: [
                  SizedBox(
                    width: 20,
                    height: 20,
                    child: CircularProgressIndicator(
                      strokeWidth: 2,
                      color: Colors.white,
                    ),
                  ),
                  SizedBox(width: 12),
                  Expanded(
                    child: Text(
                      'Preparing your secure wallet...',
                      style: TextStyle(color: Colors.white),
                    ),
                  ),
                ],
              ),
      ),
    );
  }
}

class _ProfileSummaryCard extends StatelessWidget {
  const _ProfileSummaryCard({
    required this.displayName,
    required this.phoneNumber,
    required this.emailVerified,
    required this.isComplete,
    required this.onEdit,
  });

  final String? displayName;
  final String? phoneNumber;
  final bool emailVerified;
  final bool isComplete;
  final VoidCallback onEdit;

  @override
  Widget build(BuildContext context) {
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(20),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Row(
              mainAxisAlignment: MainAxisAlignment.spaceBetween,
              children: [
                Text(
                  'Profile details',
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(
                    fontWeight: FontWeight.w700,
                    color: const Color(0xFF10243E),
                  ),
                ),
                TextButton.icon(
                  onPressed: onEdit,
                  icon: Icon(
                    isComplete ? Icons.edit_outlined : Icons.add_circle_outline,
                    size: 18,
                  ),
                  label: Text(isComplete ? 'Edit' : 'Complete'),
                ),
              ],
            ),
            const SizedBox(height: 12),
            _DetailRow(
              label: 'Full name',
              value: (displayName?.isNotEmpty ?? false)
                  ? displayName!
                  : 'Not added yet',
            ),
            const SizedBox(height: 8),
            _DetailRow(
              label: 'Phone number',
              value: (phoneNumber?.isNotEmpty ?? false)
                  ? phoneNumber!
                  : 'Not added yet',
            ),
            const SizedBox(height: 8),
            _DetailRow(
              label: 'Email status',
              value: emailVerified ? 'Verified' : 'Not verified yet',
            ),
          ],
        ),
      ),
    );
  }
}

class _ProfileEditorSheet extends StatefulWidget {
  const _ProfileEditorSheet({
    required this.userId,
    required this.initialDisplayName,
    required this.initialPhoneNumber,
  });

  final String userId;
  final String initialDisplayName;
  final String initialPhoneNumber;

  @override
  State<_ProfileEditorSheet> createState() => _ProfileEditorSheetState();
}

class _ProfileEditorSheetState extends State<_ProfileEditorSheet> {
  final _formKey = GlobalKey<FormState>();
  late final TextEditingController _nameController;
  late final TextEditingController _phoneController;
  var _saving = false;
  String? _errorMessage;

  @override
  void initState() {
    super.initState();
    _nameController = TextEditingController(text: widget.initialDisplayName);
    _phoneController = TextEditingController(text: widget.initialPhoneNumber);
  }

  @override
  void dispose() {
    _nameController.dispose();
    _phoneController.dispose();
    super.dispose();
  }

  Future<void> _save() async {
    if (!_formKey.currentState!.validate()) {
      return;
    }

    final normalizedPhone = AccountValidators.normalizePhoneToE164(
      _phoneController.text,
    );
    if (normalizedPhone == null) {
      setState(() => _errorMessage = 'Enter a valid phone number.');
      return;
    }

    setState(() {
      _saving = true;
      _errorMessage = null;
    });

    try {
      // Strictly updates only the Firestore Rules-permitted profile fields.
      await FirebaseFirestore.instance.doc('users/${widget.userId}').update({
        'displayName': _nameController.text.trim(),
        'phoneNumber': normalizedPhone,
        'updatedAt': FieldValue.serverTimestamp(),
      });
      if (!mounted) {
        return;
      }
      Navigator.of(context).pop(true);
    } on FirebaseException catch (error) {
      if (!mounted) {
        return;
      }
      setState(() {
        _errorMessage = error.code == 'permission-denied'
            ? 'Profile update was rejected by security rules.'
            : 'We could not save your profile right now.';
      });
    } catch (_) {
      if (!mounted) {
        return;
      }
      setState(() => _errorMessage = 'We could not save your profile.');
    } finally {
      if (mounted) {
        setState(() => _saving = false);
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final bottomInset = MediaQuery.of(context).viewInsets.bottom;

    return Padding(
      padding: EdgeInsets.fromLTRB(24, 24, 24, 24 + bottomInset),
      child: Form(
        key: _formKey,
        child: Column(
          mainAxisSize: MainAxisSize.min,
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              'Complete your profile',
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                fontWeight: FontWeight.w800,
                color: const Color(0xFF10243E),
              ),
            ),
            const SizedBox(height: 8),
            const Text(
              'Only your name and phone number are updated. Account status and '
              'wallet details remain backend-controlled.',
            ),
            const SizedBox(height: 20),
            TextFormField(
              controller: _nameController,
              textCapitalization: TextCapitalization.words,
              textInputAction: TextInputAction.next,
              decoration: const InputDecoration(
                labelText: 'Full name',
                prefixIcon: Icon(Icons.person_outline),
              ),
              validator: AccountValidators.validateDisplayName,
            ),
            const SizedBox(height: 16),
            TextFormField(
              controller: _phoneController,
              keyboardType: TextInputType.phone,
              textInputAction: TextInputAction.done,
              onFieldSubmitted: (_) => _save(),
              decoration: const InputDecoration(
                labelText: 'Phone number',
                hintText: '08031234567 or +2348031234567',
                prefixIcon: Icon(Icons.phone_outlined),
              ),
              validator: AccountValidators.validatePhoneNumber,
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
                onPressed: _saving ? null : _save,
                child: _saving
                    ? const SizedBox(
                        width: 20,
                        height: 20,
                        child: CircularProgressIndicator(strokeWidth: 2),
                      )
                    : const Text('Save profile'),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class _RestrictedAccountView extends StatelessWidget {
  const _RestrictedAccountView({required this.status, required this.onSignOut});

  final String status;
  final VoidCallback onSignOut;

  @override
  Widget build(BuildContext context) {
    return _FullScreenStatusState(
      icon: Icons.lock_person_outlined,
      title: 'Account access restricted',
      message:
          'Your account status is currently "$status". Please contact MilexTopup '
          'support before trying again.',
      actionLabel: 'Sign out',
      onAction: onSignOut,
    );
  }
}

class _FullScreenLoadingState extends StatelessWidget {
  const _FullScreenLoadingState({
    required this.message,
    this.secondaryActionLabel,
    this.onSecondaryAction,
  });

  final String message;
  final String? secondaryActionLabel;
  final VoidCallback? onSecondaryAction;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            const CircularProgressIndicator(),
            const SizedBox(height: 16),
            Text(message, textAlign: TextAlign.center),
            if (secondaryActionLabel != null && onSecondaryAction != null) ...[
              const SizedBox(height: 12),
              TextButton(
                onPressed: onSecondaryAction,
                child: Text(secondaryActionLabel!),
              ),
            ],
          ],
        ),
      ),
    );
  }
}

class _FullScreenStatusState extends StatelessWidget {
  const _FullScreenStatusState({
    required this.icon,
    required this.title,
    required this.message,
    required this.actionLabel,
    required this.onAction,
  });

  final IconData icon;
  final String title;
  final String message;
  final String actionLabel;
  final VoidCallback onAction;

  @override
  Widget build(BuildContext context) {
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(28),
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(icon, size: 48, color: const Color(0xFF10243E)),
            const SizedBox(height: 16),
            Text(
              title,
              style: Theme.of(context).textTheme.titleLarge?.copyWith(
                fontWeight: FontWeight.w800,
                color: const Color(0xFF10243E),
              ),
              textAlign: TextAlign.center,
            ),
            const SizedBox(height: 8),
            Text(message, textAlign: TextAlign.center),
            const SizedBox(height: 20),
            FilledButton(onPressed: onAction, child: Text(actionLabel)),
          ],
        ),
      ),
    );
  }
}

class _DetailRow extends StatelessWidget {
  const _DetailRow({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Row(
      mainAxisAlignment: MainAxisAlignment.spaceBetween,
      children: [
        Text(label, style: const TextStyle(color: Color(0xFF64748B))),
        Flexible(
          child: Text(
            value,
            textAlign: TextAlign.end,
            style: const TextStyle(
              fontWeight: FontWeight.w600,
              color: Color(0xFF0F172A),
            ),
          ),
        ),
      ],
    );
  }
}

class _StatusChip extends StatelessWidget {
  const _StatusChip({required this.label, required this.isPositive});

  final String label;
  final bool isPositive;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: isPositive ? const Color(0xFF10B981) : const Color(0xFFB45309),
        borderRadius: BorderRadius.circular(20),
      ),
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
        child: Text(
          label,
          style: const TextStyle(
            color: Colors.white,
            fontSize: 12,
            fontWeight: FontWeight.w700,
          ),
        ),
      ),
    );
  }
}

class _InlineBanner extends StatelessWidget {
  const _InlineBanner({
    required this.icon,
    required this.backgroundColor,
    required this.foregroundColor,
    required this.iconColor,
    required this.message,
  });

  final IconData icon;
  final Color backgroundColor;
  final Color foregroundColor;
  final Color iconColor;
  final String message;

  @override
  Widget build(BuildContext context) {
    return DecoratedBox(
      decoration: BoxDecoration(
        color: backgroundColor,
        borderRadius: BorderRadius.circular(12),
      ),
      child: Padding(
        padding: const EdgeInsets.all(12),
        child: Row(
          children: [
            Icon(icon, color: iconColor),
            const SizedBox(width: 10),
            Expanded(
              child: Text(message, style: TextStyle(color: foregroundColor)),
            ),
          ],
        ),
      ),
    );
  }
}
