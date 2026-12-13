import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ reload: vi.fn(), send: vi.fn(), auth: { currentUser: null }, reauthenticate: vi.fn(), credential: vi.fn(), getSession: vi.fn(), generateSecret: vi.fn(), enroll: vi.fn(), assertion: vi.fn(), signOut: vi.fn() }));
vi.mock('../firebase', () => ({ auth: f.auth }));
vi.mock('firebase/auth', () => ({ signOut: f.signOut, reload: f.reload, sendEmailVerification: f.send, EmailAuthProvider: { credential: f.credential }, reauthenticateWithCredential: f.reauthenticate, multiFactor: () => ({ getSession: f.getSession, enroll: f.enroll }), TotpMultiFactorGenerator: { generateSecret: f.generateSecret, assertionForEnrollment: f.assertion } }));
import { sendAdminVerification, checkAdminVerification, beginAdminTotpEnrollment, finishAdminTotpEnrollment, hasAdminSecondFactor, captureAdminIdentityCheck, signOutAdmin } from './adminMfaService';
import { getAdminRequestHeaders } from './adminRequestHeaders';
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
beforeEach(() => {
  vi.resetAllMocks();
  f.auth.currentUser = { uid: 'admin-a', email: 'synthetic@example.invalid', emailVerified: true, getIdToken: vi.fn().mockResolvedValue('synthetic-id-token') };
  f.credential.mockReturnValue('credential');
  f.getSession.mockResolvedValue('session'); f.generateSecret.mockResolvedValue('secret'); f.assertion.mockReturnValue('assertion');
});
afterEach(() => vi.useRealTimers());
describe('admin authenticator authorization', () => {
  it('captures the exact auth object for presentation and signs out through the adapter', async () => {
    const current = captureAdminIdentityCheck();
    expect(current()).toBe(true);
    f.auth.currentUser = { ...f.auth.currentUser };
    expect(current()).toBe(false);
    await signOutAdmin();
    expect(f.signOut).toHaveBeenCalledWith(f.auth);
  });
  it('requires a completed TOTP sign-in, not an enrolled factor or arbitrary second factor', () => {
    for (const claims of [null, {}, { admin: true }, { firebase: { sign_in_second_factor: 'phone' } }, { enrolledFactors: ['totp'] }]) expect(hasAdminSecondFactor(claims)).toBe(false);
    expect(hasAdminSecondFactor({ firebase: { sign_in_second_factor: 'totp' } })).toBe(true);
  });
  it('requires verified email and recent password reauthentication before issuing a secret', async () => {
    f.auth.currentUser.emailVerified = false;
    await expect(beginAdminTotpEnrollment('password')).rejects.toThrow(/Verify/);
    expect(f.reauthenticate).not.toHaveBeenCalled();
    f.auth.currentUser.emailVerified = true;
    f.reauthenticate.mockRejectedValueOnce(new Error('wrong password'));
    await expect(beginAdminTotpEnrollment('password')).rejects.toThrow(/wrong password/);
    expect(f.generateSecret).not.toHaveBeenCalled();
    await expect(beginAdminTotpEnrollment('password')).resolves.toEqual({ owner: f.auth.currentUser, uid: 'admin-a', secret: 'secret' });
    expect(f.credential).toHaveBeenCalledWith('synthetic@example.invalid', 'password');
    expect(f.generateSecret).toHaveBeenCalledWith('session');
  });
  for (const phase of ['reauthenticate', 'getSession', 'generateSecret']) it(`rejects same-UID auth replacement during ${phase}`, async () => {
    const gate = deferred(); f[phase].mockReturnValueOnce(gate.promise);
    const pending = beginAdminTotpEnrollment('password');
    await vi.waitFor(() => expect(f[phase]).toHaveBeenCalled());
    f.auth.currentUser = { ...f.auth.currentUser };
    gate.resolve('secret');
    await expect(pending).rejects.toThrow(/account changed/);
  });
  it('binds enrollment completion to the intended admin and a six-digit OTP', async () => {
    for (const [enrollment, code] of [[{ uid: 'other' }, '123456'], [{ uid: 'admin-a' }, '12345'], [{ uid: 'admin-a' }, '12a456']]) await expect(finishAdminTotpEnrollment(enrollment, code)).rejects.toThrow(/six-digit/);
    expect(f.enroll).not.toHaveBeenCalled();
    await finishAdminTotpEnrollment({ owner: f.auth.currentUser, uid: 'admin-a', secret: 'secret' }, '123456');
    expect(f.assertion).toHaveBeenCalledWith('secret', '123456');
    expect(f.enroll).toHaveBeenCalledWith('assertion', 'LLT operations');
  });
  it('does not report successful enrollment after logout while the enrollment is pending', async () => {
    const gate = deferred(); f.enroll.mockReturnValueOnce(gate.promise);
    const pending = finishAdminTotpEnrollment({ owner: f.auth.currentUser, uid: 'admin-a', secret: 'secret' }, '123456');
    f.auth.currentUser = null; gate.resolve();
    await expect(pending).rejects.toThrow(/account changed/);
  });
});
describe('admin request credential boundary', () => {
  it('includes the current ID token and rejects missing authentication', async () => {
    expect(await getAdminRequestHeaders()).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-id-token' });
    f.auth.currentUser = null;
    await expect(getAdminRequestHeaders()).rejects.toThrow(/Sign in/);
  });
  it('does not send a request when authentication fails', async () => {
    f.auth.currentUser.getIdToken.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(getAdminRequestHeaders()).rejects.toThrow(/provider unavailable/);
  });
  it('discards the token when the auth user changes before acquisition finishes', async () => {
    const gate = deferred(); f.auth.currentUser.getIdToken.mockReturnValueOnce(gate.promise);
    const pending = getAdminRequestHeaders();
    await vi.waitFor(() => expect(f.auth.currentUser.getIdToken).toHaveBeenCalled());
    f.auth.currentUser = { ...f.auth.currentUser }; gate.resolve('old-token');
    await expect(pending).rejects.toThrow(/account changed/);
  });
  it('bounds a stalled credential provider', async () => {
    vi.useFakeTimers(); f.auth.currentUser.getIdToken.mockReturnValueOnce(new Promise(() => {}));
    const result = expect(getAdminRequestHeaders()).rejects.toThrow(/did not finish/);
    await vi.advanceTimersByTimeAsync(15001); await result;
  });
});

describe('verified admin setup', () => {
  it('only sends to the current unverified account on request and refreshes the token after verification', async () => {
    const user = f.auth.currentUser;
    await sendAdminVerification(user);
    expect(f.send).not.toHaveBeenCalled();
    user.emailVerified = false;
    await sendAdminVerification(user);
    expect(f.send).toHaveBeenCalledWith(user);
    await expect(checkAdminVerification(user)).resolves.toBe(false);
    expect(user.getIdToken).not.toHaveBeenCalled();
    f.reload.mockImplementationOnce(async () => { user.emailVerified = true; });
    await expect(checkAdminVerification(user)).resolves.toBe(true);
    expect(user.getIdToken).toHaveBeenCalledWith(true);
  });
  it('stops if a stale tab points to an earlier login even for the same account', async () => {
    const user = f.auth.currentUser;
    f.reload.mockImplementationOnce(async () => { f.auth.currentUser = { ...user }; });
    await expect(checkAdminVerification(user)).rejects.toThrow(/account changed/);
    await expect(sendAdminVerification(user)).rejects.toThrow(/account changed/);
    await expect(beginAdminTotpEnrollment('password', user)).rejects.toThrow(/account changed/);
    await expect(finishAdminTotpEnrollment({ owner: user, uid: user.uid, secret: 'old' }, '123456')).rejects.toThrow(/account changed/);
    expect(user.getIdToken).not.toHaveBeenCalled();
    expect(f.send).not.toHaveBeenCalled();
    expect(f.enroll).not.toHaveBeenCalled();
  });
  it('rejects an expired setup before submitting the code', async () => {
    const owner = f.auth.currentUser;
    const secret = { enrollmentCompletionDeadline: new Date(0).toUTCString() };
    await expect(finishAdminTotpEnrollment({ owner, uid: owner.uid, secret }, '012345')).rejects.toThrow(/Restart/);
    expect(f.enroll).not.toHaveBeenCalled();
  });
});
