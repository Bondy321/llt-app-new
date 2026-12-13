import { describe, expect, it } from 'vitest';
import { adminBuildPolicy } from '../../buildConfig.js';
const environment = {
  VITE_FIREBASE_PROJECT_ID: 'loch-lomond-travel',
  VITE_FIREBASE_APP_ID: '1:500767842880:web:b27b5630eed50e6ea4f5a5',
  VITE_FIREBASE_AUTH_DOMAIN: 'loch-lomond-travel.firebaseapp.com',
  VITE_FIREBASE_DATABASE_URL: 'https://loch-lomond-travel-default-rtdb.europe-west1.firebasedatabase.app',
  VITE_FIREBASE_API_KEY: 'local-fixture',
};
describe('internal operations build guard', () => {
  it('rejects missing or mismatched project settings in every deployable mode', () => {
    for (const mode of ['production', 'development', 'preview']) {
      for (const field of Object.keys(environment)) {
        const invalid = { ...environment, [field]: field.endsWith('API_KEY') ? ' ' : 'other' };
        expect(() => adminBuildPolicy({ command: 'build', mode, environment: invalid })).toThrow(/LLT Firebase/);
      }
    }
  });
  it('builds for the exact LLT project without reCAPTCHA', () => {
    expect(adminBuildPolicy({ command: 'build', mode: 'production', environment })).toEqual({ outDir: 'dist' });
  });
  it('isolates a deliberately nondeployable compile verification and permits local dev', () => {
    expect(adminBuildPolicy({ command: 'build', mode: 'verification' })).toEqual({ outDir: 'verification-dist' });
    expect(adminBuildPolicy({ command: 'serve', mode: 'development' })).toEqual({ outDir: 'dist' });
  });
});
