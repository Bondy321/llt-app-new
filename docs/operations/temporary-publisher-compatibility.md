# Temporary compatibility for the October backend

Keep the existing TestFlight client and October admin operations working while
recovering the scheduled publisher. These two tools are one-time transition
artifacts. Neither runs in normal builds or CI.

1. Export the exact live RTDB REST rules bytes, keep them outside Git and
   compare with the reviewed October baseline. Run
   `node scripts/operations/generateImporterBridge.js <export> <new-output>`.
   The input hash is pinned. The reviewed generated SHA-256 is
   `883d042aac96ca17802536cddf8ce5d3ea2faa594c47c65ce12c7a92bd5a53b0`.
   Revalidate in Firebase, verify the live hash again and deploy only this
   artifact. Check the returned rules. Do not deploy the main branch's full
   rules until all corresponding server and client prerequisites are met.
2. The added capability requires the reserved server override, an exact owner
   and all unexpired component leases. Ordinary users and unchanged admin
   clients retain the previous rules. The old portal can still perform some
   operations outside the lease. Avoid simultaneous tour edits during recovery.
   Do not roll back the rules while the restricted publisher is running.
3. With the two pinned revisions available locally, run
   `node scripts/operations/prepareAdminTransition.js <unused-directory>`.
   This stages the portal compatible with the deployed Functions plus the
   verified sign-in, setup and pending-itinerary changes. Use the reviewed
   lockfile, LLT production web config, lint, tests, build and deploy only the
   admin Hosting target. Confirm the live asset hashes and a new sign-in.
   Do not revert to an old login page after an administrator enrolls.
4. At coordinated release, replace both artifacts with the full reviewed
   Hosting and rules releases. Verify the admin operator, mobile App Check,
   active sessions and the next source publication. Follow the admin sign-in
   runbook for recovery. Enrollment in this interim UI does not retrofit
   second-factor enforcement onto previously deployed backend handlers.
