import { useState, useRef, useEffect } from 'react';
import { Alert, Button, Code, Paper, PasswordInput, Stack, Text, TextInput, Title } from '@mantine/core';
import { QRCodeSVG } from 'qrcode.react';
import {
  beginAdminTotpEnrollment, finishAdminTotpEnrollment, captureAdminIdentityCheck, signOutAdmin,
  checkAdminVerification, sendAdminVerification, hasEnrolledAuthenticator,
} from '../services/adminMfaService';
import { boundedRequest } from '../services/boundedRequest';

const messages = {
  'auth/too-many-requests': 'Please wait a few minutes before trying again.',
  'auth/operation-not-allowed': 'An account owner needs to enable authenticator setup in Firebase.',
  'auth/network-request-failed': 'Check your connection and try again.',
  'auth/invalid-verification-code': 'Check the latest six-digit code in your authenticator and try again.',
  'auth/invalid-credential': 'Check your password and try again.',
  'auth/wrong-password': 'Check your password and try again.',
};

export default function AdminMfaSetup({ user }) {
  const [verified, setVerified] = useState(user.emailVerified);
  const [sent, setSent] = useState(false);
  const [password, setPassword] = useState('');
  const [enrollment, setEnrollment] = useState(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [signInAgain, setSignInAgain] = useState(() => hasEnrolledAuthenticator(user));
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, []);
  useEffect(() => {
    if (!enrollment) return;
    const timer = setTimeout(() => {
      setEnrollment(null);
      setCode('');
      setError('The setup key expired. Start again with your password.');
    }, Math.max(0, Date.parse(enrollment.secret.enrollmentCompletionDeadline) - Date.now()));
    return () => clearTimeout(timer);
  }, [enrollment]);

  const run = async (action, operation, success, fallback) => {
    if (busy) return;
    const attempt = ++generation.current;
    const sameIdentity = captureAdminIdentityCheck();
    const current = () => generation.current === attempt && sameIdentity();
    setBusy(action);
    setError('');
    try {
      const result = await boundedRequest(operation);
      if (current()) await success(result);
    } catch (failure) {
      if (current()) {
        if (action === 'finish' && failure.code !== 'auth/invalid-verification-code') {
          // An ambiguous timeout may already have committed. Re-authenticate before retrying.
          setEnrollment(null);
          setSignInAgain(true);
          setError(fallback);
        } else {
          setError(messages[failure.code] || fallback);
        }
      }
    } finally {
      if (current()) { setBusy(''); setPassword(''); setCode(''); }
    }
  };

  const send = () => run('send', () => sendAdminVerification(user), () => setSent(true),
    'Could not confirm delivery. Check your inbox and spam folder before requesting another email.');
  const check = () => run('check', () => checkAdminVerification(user), confirmed => {
    if (confirmed) {
      setVerified(true);
      setSignInAgain(hasEnrolledAuthenticator(user));
    } else setError('Verification is still pending. Open the link in your email, then check again.');
  }, 'Could not check your email verification. Sign in again if this continues.');
  const begin = () => run('begin', () => beginAdminTotpEnrollment(password, user), setEnrollment,
    'Could not start setup. Check your password and connection, then try again.');
  const finish = () => run('finish', () => finishAdminTotpEnrollment(enrollment, code), async () => {
    setEnrollment(null);
    setSignInAgain(true);
    await boundedRequest(signOutAdmin);
  }, 'Sign out and sign in again to check whether setup finished before trying again.');
  const cancel = () => {
    setEnrollment(null);
    setPassword('');
    setCode('');
    return run('cancel', signOutAdmin, () => {}, 'Could not sign out. Try again.');
  };

  return <Paper maw={480} mx="auto" my="xl" p="xl" withBorder>
    <Stack>
      <Title order={2}>Secure your admin access</Title>
      {error && <Alert color="red" role="alert">{error}</Alert>}
      {signInAgain ? (
        <Text>Sign out, then sign back in with your password and authenticator code to open the admin portal.</Text>
      ) : !verified ? <>
        <Text>Verify your email before adding an authenticator. Open the link in your inbox, then return here.</Text>
        <Text fw={600} style={{ overflowWrap: 'anywhere' }}>{user.email}</Text>
        {sent && <Alert role="status" color="teal">Verification email requested. Check your spam folder if it has not arrived.</Alert>}
        <Button disabled={!!busy} loading={busy === 'send'} variant={sent ? 'light' : 'filled'} onClick={send}>
          {sent ? 'Resend verification email' : 'Send verification email'}
        </Button>
        <Button disabled={!!busy} loading={busy === 'check'} variant={sent ? 'filled' : 'light'} onClick={check}>Check verification</Button>
      </> : enrollment ? <>
        <Text>In your authenticator app, add an account and scan this code. Keep the code and setup key private.</Text>
        <QRCodeSVG style={{ alignSelf: 'center' }} size={212} marginSize={4} title="Authenticator setup"
          value={enrollment.secret.generateQrCodeUrl(encodeURIComponent(user.email), 'LLT')} />
        <details>
          <summary>Enter a setup key instead</summary>
          <Text size="sm">Choose a time-based code for LLT.</Text>
          <Code block style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{enrollment.secret.secretKey}</Code>
        </details>
        <TextInput label="Authenticator code" inputMode="numeric" autoComplete="one-time-code" disabled={!!busy}
          value={code} onChange={event => setCode(event.target.value.replace(/\D/g, '').slice(0, 6))} />
        <Button disabled={!!busy || code.length !== 6} loading={busy === 'finish'} onClick={finish}>Confirm authenticator and sign out</Button>
      </> : <>
        <Text>Confirm your password to connect an authenticator app. After setup, sign back in with your password and a six-digit code.</Text>
        <PasswordInput label="Current password" autoComplete="current-password" disabled={!!busy} value={password} onChange={event => setPassword(event.target.value)} />
        <Button disabled={!!busy || !password} loading={busy === 'begin'} onClick={begin}>Set up authenticator</Button>
      </>}
      <Button disabled={!!busy} loading={busy === 'cancel'} variant="subtle" onClick={cancel}>Sign out</Button>
    </Stack>
  </Paper>;
}
