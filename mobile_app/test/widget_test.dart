import 'package:flutter_test/flutter_test.dart';
import 'package:vtu/features/auth/presentation/auth_gate.dart';
import 'package:vtu/main.dart';

void main() {
  testWidgets('renders the MilexTopup foundation without Firebase services', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(const MilexApp(home: MilexWelcomeScreen()));

    expect(find.text('MilexTopup secure foundation'), findsOneWidget);
  });

  testWidgets('toggles between create account and sign in with reset action', (
    WidgetTester tester,
  ) async {
    await tester.pumpWidget(const MilexApp(home: EmailAuthScreen()));

    expect(find.text('Create your MilexTopup account'), findsOneWidget);
    expect(find.text('Confirm password'), findsOneWidget);
    expect(find.text('Forgot password?'), findsNothing);

    final toggleButton = find.text('Already have an account? Sign in');
    await tester.ensureVisible(toggleButton);
    await tester.pumpAndSettle();
    await tester.tap(toggleButton);
    await tester.pumpAndSettle();

    expect(find.text('Welcome back'), findsOneWidget);
    expect(find.text('Confirm password'), findsNothing);
    expect(find.text('Forgot password?'), findsOneWidget);
  });
}
