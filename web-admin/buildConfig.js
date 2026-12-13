/** Verification bundles are deliberately separate from deployable hosting output. */
export function adminBuildPolicy({ command, mode, environment = {} }) {
  if (command !== 'build') return { outDir: 'dist' };
  if (mode === 'verification') return { outDir: 'verification-dist' };
  // Internal operations relies on the exact LLT Auth project, TOTP and
  // server-side approval. Never ship a verification or cross-project build.
  if (environment.VITE_FIREBASE_PROJECT_ID !== 'loch-lomond-travel'
    || environment.VITE_FIREBASE_APP_ID !== '1:500767842880:web:b27b5630eed50e6ea4f5a5'
    || environment.VITE_FIREBASE_AUTH_DOMAIN !== 'loch-lomond-travel.firebaseapp.com'
    || environment.VITE_FIREBASE_DATABASE_URL !== 'https://loch-lomond-travel-default-rtdb.europe-west1.firebasedatabase.app'
    || !environment.VITE_FIREBASE_API_KEY?.trim()) {
    throw new Error('Production admin build requires the LLT Firebase web registration and database.');
  }
  return { outDir: 'dist' };
}
