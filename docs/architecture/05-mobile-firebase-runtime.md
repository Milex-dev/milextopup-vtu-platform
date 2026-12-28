# Mobile Firebase runtime modes

Status: Android physical-device emulator testing configured — 18 December 2026

MILEX has two mutually exclusive Firebase runtime modes:

| Mode | Activation | Destination | Purpose |
| --- | --- | --- | --- |
| Production default | No build define | Registered Firebase project services (`flutterfire configure`) | Release-ready behavior after services are explicitly enabled and production-tested. |
| Local secure test mode | `--dart-define=USE_FIREBASE_EMULATORS=true` | Auth Emulator `127.0.0.1:9099`, Firestore Emulator `127.0.0.1:8080`, and Functions Emulator `127.0.0.1:5001` (`africa-south1`) | Safe account, callable, and Rules testing with no production Auth user or Firestore record. |

For a physical Android phone, `adb reverse` forwards device localhost ports to
the development PC. This project explicitly disables FlutterFire's automatic
Android-host mapping, which is intended for virtual Android emulators. Without
this override, `localhost` would map to `10.0.2.2` and a physical phone would
not reach the local emulator process.

## Firebase initialization order

1. Initialize Firebase using `firebase_options.dart`.
2. If the emulator build define (`USE_FIREBASE_EMULATORS=true`) is present,
   configure Auth and Firestore to `127.0.0.1` (`9099` and `8080`) with
   `automaticHostMapping: false` and return without activating App Check so
   local test mode never contacts production Firebase endpoints.
3. Otherwise (production/non-emulator builds), activate Firebase App Check
   before accessing Firebase services.
4. Run the app.

On Android, `android/app/src/debug/res/xml/network_security_config.xml`
permits cleartext HTTP only to `127.0.0.1` and `localhost` for debug builds so
the physical device can reach the USB-forwarded Auth emulator. Release builds
remain strictly HTTPS-only.

## App Check posture

- Debug builds use debug providers so development/testing devices can be
  allow-listed later in Firebase App Check without weakening a release build.
- Android release builds select Play Integrity.
- Apple release builds select App Attest with DeviceCheck fallback.
- App Check enforcement is not yet enabled on any Firebase product. Before
  enforcing it, the Android/iOS apps must be enrolled in the Firebase console,
  required release certificates/provisioning must be validated, debug tokens
  must remain private, and normal production flows must be tested.

## Customer onboarding scope

The first customer screen supports email/password registration and sign-in.
It requires at least a 12-character password and uses Firebase Auth's error
codes to display safe messages. When tested locally, the Auth-trigger function
creates the Firestore profile and zero-balance wallet. The customer can read
that wallet only; the app contains no direct money-writing capability.

Production Email/Password must be enabled in Firebase Authentication before a
release build may create live accounts. Email verification, reset-password,
profile enrichment, and account-status handling remain upcoming work.
