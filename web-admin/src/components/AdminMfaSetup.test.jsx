import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import AdminMfaSetup from './AdminMfaSetup';
import * as mfa from '../services/adminMfaService';

vi.mock('../services/adminMfaService', () => ({
  beginAdminTotpEnrollment: vi.fn(), finishAdminTotpEnrollment: vi.fn(), captureAdminIdentityCheck: () => () => true,
  signOutAdmin: vi.fn(), checkAdminVerification: vi.fn(), sendAdminVerification: vi.fn(), hasEnrolledAuthenticator: vi.fn(),
}));

const show = (verified = true) => render(<MantineProvider>
  <AdminMfaSetup user={{ uid: 'demo', email: 'example+ops@example.invalid', emailVerified: verified }} />
</MantineProvider>);
const click = name => fireEvent.click(screen.getByRole('button', { name }));
const enter = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const begin = async () => {
  enter('Current password', 'fixture');
  click('Set up authenticator');
  await screen.findByLabelText('Authenticator code');
};
const secret = { secretKey: 'LOCAL-TEST-KEY', generateQrCodeUrl: vi.fn(() => 'otpauth://totp/test'),
  enrollmentCompletionDeadline: new Date(Date.now() + 300000).toUTCString() };
beforeEach(() => {
  vi.clearAllMocks();
  mfa.hasEnrolledAuthenticator.mockReturnValue(false);
  mfa.beginAdminTotpEnrollment.mockResolvedValue({ secret });
});
afterEach(() => vi.useRealTimers());

describe('first admin sign-in', () => {
  it('never automatically sends mail or reveals setup before verification', async () => {
    show(false);
    expect(mfa.sendAdminVerification).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Current password')).not.toBeInTheDocument();
    click('Send verification email');
    await screen.findByText('Resend verification email');
    expect(mfa.sendAdminVerification).toHaveBeenCalledOnce();
    mfa.checkAdminVerification.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    click('Check verification');
    await screen.findByText(/Verification is still pending/);
    expect(mfa.beginAdminTotpEnrollment).not.toHaveBeenCalled();
    click('Check verification');
    await screen.findByLabelText('Current password');
    expect(mfa.sendAdminVerification).toHaveBeenCalledOnce();
  });
  it('renders a local QR code, retries an invalid code and clears the key on completion', async () => {
    show();
    await begin();
    expect(secret.generateQrCodeUrl).toHaveBeenCalledWith('example%2Bops%40example.invalid', 'LLT');
    expect(screen.getByTitle('Authenticator setup').closest('svg')).toBeTruthy();
    expect(screen.getByRole('img').tagName.toLowerCase()).toBe('svg');
    const submit = 'Confirm authenticator and sign out';
    expect(screen.getByRole('button', { name: submit })).toBeDisabled();
    enter('Authenticator code', '012 345');
    mfa.finishAdminTotpEnrollment.mockRejectedValueOnce({ code: 'auth/invalid-verification-code' });
    click(submit);
    await screen.findByText(/latest six-digit/);
    expect(screen.getByLabelText('Authenticator code')).toHaveValue('');
    expect(mfa.signOutAdmin).not.toHaveBeenCalled();
    expect(mfa.finishAdminTotpEnrollment).toHaveBeenCalledWith({ secret }, '012345');
    enter('Authenticator code', '123456');
    click(submit);
    await waitFor(() => expect(mfa.signOutAdmin).toHaveBeenCalledOnce());
    expect(screen.queryByText(secret.secretKey)).not.toBeInTheDocument();
  });
  it('does not offer a duplicate authenticator for an enrolled password-only session', () => {
    mfa.hasEnrolledAuthenticator.mockReturnValue(true);
    show();
    expect(screen.getByText(/Sign out, then sign back in/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).toBeNull();
  });
  it('clears expired enrollment material', async () => {
    show();
    vi.useFakeTimers();
    enter('Current password', 'fixture');
    await act(async () => { click('Set up authenticator'); await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(secret.secretKey)).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(301000); });
    expect(screen.queryByText(secret.secretKey)).not.toBeInTheDocument();
    expect(screen.getByText(/setup key expired/)).toBeInTheDocument();
  });
  it('requires a fresh sign in after an ambiguous enrolment result', async () => {
    show();
    await begin();
    mfa.finishAdminTotpEnrollment.mockRejectedValueOnce(new Error('connection lost'));
    enter('Authenticator code', '123456');
    click('Confirm authenticator and sign out');
    await screen.findByText(/whether setup finished/);
    expect(screen.queryByText(secret.secretKey)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Authenticator code')).toBeNull();
  });
});
