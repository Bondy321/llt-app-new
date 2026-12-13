# iPhone App Check

LLT uses the production App Attest entitlement for `com.lochlomondtravel.tourapp`.
Match the signing team's identifier to Firebase's iOS registration. RNFirebase
27.2.0 chooses App Attest on iOS 14 and later. Its DeviceCheck fallback applies
only to older systems, below LLT's iOS 15.1 minimum. A failed Apple exchange
must never select a debug provider.

## Build configuration

Download the iOS plist for the exact LLT registration in
`scripts/security/checkNativeAppCheckConfig.js`. When replacing it, update both
the GitHub production environment's `LLT_IOS_FIREBASE_PLIST_BASE64` (single-line
base64 of the file) and the Expo project production file variable
`GOOGLE_SERVICES_PLIST`. The first supplies the local Expo entitlement check,
the second supplies the EAS Mac. Keep both files ignored and out of logs.
An existing build submitted by ID does not need a new plist.

Check the project-scoped production values of both
`EXPO_PUBLIC_VERIFY_PASSENGER_LOGIN_USE_APPCHECK` and
`EXPO_PUBLIC_VERIFY_PASSENGER_LOGIN_REQUIRE_APPCHECK` are exactly `true`.
Check the remote pre-install result even when the local CLI says the profile
wins. Do not change shared account defaults. The JavaScript Firebase app can
use the web registration in this project. The native plist must identify
the registered iOS app.

## Acceptance

1. Verify the signed app identifier, embedded plist, production entitlement
   and build provenance. Do not use the simulator or a debug token for acceptance.
2. With the physical phone, check a cold launch, a fresh token, renewal and
   reconnection. The JS provider can receive a cached token during proactive
   refresh. It requests one native renewal when the cached token is old.
   A stale forced response triggers SDK backoff. Local decoding is for timing.
3. Use the matching backend and approved test accounts to verify server-side
   token acceptance on passenger and driver login, direct database access,
   chat media and locked tracking across a full token lifetime. Verify Stop
   and logout withdraw the location. Check rejection of missing and invalid
   tokens in isolation. Never capture raw tokens in reports.
4. Device diagnostics alone do not establish full release readiness.
   Firebase product enforcement affects other clients too. Keep it separate
   from the HTTP checks in deployed Functions and follow the
   [launch checklist](first-public-launch-2026-10-24.md).
