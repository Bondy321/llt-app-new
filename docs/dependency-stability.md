# Dependency stability baseline

Prepared 8 October 2026 for launch preparation. The scope is dependency compatibility, security and reliable verification. Crash investigation is deferred; its separate diagnostics/rules changes are preserved in a local Git stash.

## 12 December 2026 update

The 1.1.2 mobile candidate carries the December dependency update. The release
compatibility check includes root overrides in the runtime identity. Build
matching binaries before device acceptance or delivery.

The root, Functions and admin lockfiles now use websocket-driver 0.8.3.
The Firebase CLI archive override selects tar 8.1.7, and node-gyp 13.2.0
supports its extraction API. The archive regression covers creating an archive
with Firebase tooling, serving it locally and installing its headers with
node-gyp. Expo signing uses upstream Forge 1.4.4. The admin router is 7.18.7.

The 1.1.2 refresh pins glob 14.0.9 and minimatch 11.0.12 in affected
ranges. The Edge launcher 0.3.0 removes its legacy rimraf dependency, and
Istanbul uses test-exclude 8 for the current glob API. Pub/Sub retains its
5.x interface with the patched OpenTelemetry Core 2.12.1 propagator.
The security suite exercises native schema generation, the debugger launcher,
coverage selection, archive patterns and Pub/Sub trace headers. Recheck
these consumers when upgrading Expo or Firebase CLI and remove overrides
when the parent dependencies support patched versions directly.

## October baseline

- Mobile retains Expo SDK 55, React Native 0.83.10 and React 19.2.0. Expo is 55.0.31, its development client is aligned to 55.0.40, and Firebase resolves to 12.19.0. Runtime/app version 1.0.6 identifies the changed native dependency graph.
- Functions retain Node 22 and their Firebase SDK majors. Sharp 0.35.5, gRPC 1.14.5, Busboy 3.2.2, proxy-addr 2.0.8 and qs 6.16.0 remove published findings. The unused `firebase-functions-test` dependency and its obsolete transitive tree are removed.
- Admin retains Firebase 12 and Vite 7. Vitest is 4.1.11; compatible transitive patches cover its tooling. Firestore's Node-only gRPC dependency uses the patched 1.13.6 release in the mobile/admin trees.
- The root CLI's FTP dependency is scoped to basic-ftp 6.2.2, and brace-expansion 5 uses 5.0.12. The installed tree remains internally consistent.

## Unreleased upstream fixes

The October review introduced bounded behavior for braces 3.0.3 and sprintf-js
1.0.3. Both advisory records were subsequently withdrawn. The bounds and their
attestation checks remain in the toolchain. The December update replaces the
local node-forge backport with the published 1.4.4 release. [Patch notes](dependency-security-patches.md)

Run the security audit for the current root, Functions and admin findings.
It reports unresolved lower-severity advisories and blocks unresolved high or
critical findings.

## Verification and workflow

Use a clean `npm ci`, then the security audit, Expo compatibility, architecture/lint/type checks, complete tests, admin build and affected Firebase integration checks. Run verification sequentially on the local computer. Node tests use at most two file workers; admin Vitest uses one thread worker. Assertions and timeouts stay intact.

Commit verified work and merge to main through GitHub's required checks. Mobile binaries and backend deployment have separate release workflows.
