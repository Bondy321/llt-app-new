# Internal operations sign-in

The hosted operations portal uses Firebase Authentication with Identity Platform,
a verified email/password account and an authenticator (TOTP). There is no web
reCAPTCHA dependency. This verifies the operator and does not attest the browser.

## Account setup

1. Check that the account owner retains access to the admin mailbox and the
   Firebase project independently of the portal. Confirm a recovery contact
   and test recovery using an isolated account before enforcing new rules.
2. With billing approval, enable Identity Platform and optional TOTP. Preserve
   password and anonymous sign-in. Never enable MFA as a project-wide requirement.
3. Build with the production LLT web registration and database. Coordinate the
   reviewed portal, Functions and database rules. An older portal without a
   second-factor challenge cannot sign an enrolled operator back in.
4. Sign in to the hosted portal. Request verification only from the account's
   own screen. Open the email link and return to check verification. Re-enter
   the password, scan the locally generated QR in an authenticator and confirm
   with the current code. Do not copy the seed, email link, password or code into
   support tickets, chat, logs or screenshots.
5. Sign in again with a fresh code. Confirm a permitted database read and a
   read-only admin HTTP operation. Test removal of access and a disabled
   identity in isolation. Confirm passenger and driver login still work.
6. If the authenticator is lost, contact the Firebase project owner using the
   agreed independent channel. Verify the operator before removing a lost
   factor in Identity Platform. Revoke existing sessions, repeat setup and
   confirm access. Do not mark accounts verified manually.

## Enforcement boundaries

A password-only user can read their own explicit true approval flag for setup.
This grants no directory or operations data access. The primary operator UID is
configured in the rules and admin service. Operational rules still require TOTP.

Only explicit portal handlers accept an ID token without App Check, from the
two LLT admin Hosting origins. Server verification checks signature, expiry,
revocation, enabled account, verified email, password, the TOTP sign-in claim
and current admin approval. Origin is routing context and provides no identity
proof. An invalid App Check header is rejected. Shared assignment and safety
handlers keep this path restricted to the admin role on subsequent checks.

Keep mobile HTTP App Check required. Keep project-wide Auth and Realtime
Database App Check enforcement off while the internal portal accesses these
products directly. Revisit attestation or move direct reads and writes behind
an authenticated server before enforcing those products. Passenger web builds
are separate. Verification bundles are compile checks only.
