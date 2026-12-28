/// Build-time environment choices. Production builds default to live Firebase.
/// Local emulator use must be explicitly enabled with a Dart define.
abstract final class AppEnvironment {
  static const useFirebaseEmulators = bool.fromEnvironment(
    'USE_FIREBASE_EMULATORS',
    defaultValue: false,
  );
}
