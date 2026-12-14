import { lazy, Suspense, useState, useEffect } from 'react';
import { Routes, Route, NavLink, Navigate, useLocation } from 'react-router-dom';
import { auth, db } from './firebase';
import { signInWithEmailAndPassword, onAuthStateChanged, signOut, sendPasswordResetEmail, getMultiFactorResolver, TotpMultiFactorGenerator } from 'firebase/auth';
import AdminMfaSetup from './components/AdminMfaSetup';
import { hasAdminSecondFactor } from './services/adminMfaService';
import { boundedRequest } from './services/boundedRequest';
import {
  getRuntimeDebugContext,
  logFirebaseDebug,
  maskDebugEmail,
  startFirebaseDebugTimer,
  summarizeAuthUser,
} from './services/firebaseDebug';
import { notifications } from '@mantine/notifications';
import {
  AppShell,
  Burger,
  Group,
  NavLink as MantineNavLink,
  Text,
  Title,
  Button,
  TextInput,
  PasswordInput,
  Paper,
  Stack,
  Box,
  Avatar,
  Menu,
  Divider,
  Loader,
  Center,
  ThemeIcon,
  Anchor,
  Modal,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import {
  IconDashboard,
  IconUsers,
  IconBus,
  IconSpeakerphone,
  IconFlag,
  IconSettings,
  IconLogout,
  IconUser,
  IconChevronDown,
  IconMap,
  IconCalendarEvent,
} from '@tabler/icons-react';

import { hasOperationsAdminAccess } from './services/adminAuthService';

const Dashboard = lazy(() => import('./components/Dashboard'));
const DriversManager = lazy(() => import('./components/DriversManager').then((module) => ({ default: module.DriversManager })));
const ToursManager = lazy(() => import('./components/ToursManager'));
const ItineraryReadiness = lazy(() => import('./components/ItineraryReadiness'));
const BroadcastPanel = lazy(() => import('./components/BroadcastPanel').then((module) => ({ default: module.BroadcastPanel })));
const ContentModerationPanel = lazy(() => import('./components/ContentModerationPanel').then((module) => ({ default: module.ContentModerationPanel })));
const Settings = lazy(() => import('./components/Settings'));
const TrackCoaches = lazy(() => import('./components/TrackCoaches'));

// Navigation items configuration
const navItems = [
  { path: '/', label: 'Dashboard', icon: IconDashboard, color: 'brand' },
  { path: '/drivers', label: 'Driver Management', icon: IconUsers, color: 'blue' },
  { path: '/tours', label: 'Tours', icon: IconMap, color: 'green' },
  { path: '/itineraries', label: 'Itinerary Readiness', icon: IconCalendarEvent, color: 'indigo' },
  { path: '/track-coaches', label: 'Track Coaches', icon: IconBus, color: 'teal' },
  { path: '/broadcast', label: 'Broadcast', icon: IconSpeakerphone, color: 'orange' },
  { path: '/moderation', label: 'Moderation', icon: IconFlag, color: 'red' },
  { path: '/settings', label: 'Settings', icon: IconSettings, color: 'gray' },
];

// Login Component
function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [mfaResolver, setMfaResolver] = useState(null);
  const [mfaCode, setMfaCode] = useState('');
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [resetEmail, setResetEmail] = useState('');
  const [resetLoading, setResetLoading] = useState(false);

  const handleLogin = async (e) => {
    e.preventDefault();
    if (loading) return;
    if (mfaResolver && !/^\d{6}$/.test(mfaCode)) {
      notifications.show({ title: 'Check your code', message: 'Enter six digits from your authenticator.', color: 'red' });
      return;
    }
    if (!mfaResolver && (!email || !password)) {
      notifications.show({
        title: 'Missing Information',
        message: 'Please enter both email and password',
        color: 'red',
      });
      return;
    }

    setLoading(true);
    const loginTimer = startFirebaseDebugTimer('auth:sign-in', {
      email: maskDebugEmail(email),
      runtime: getRuntimeDebugContext(),
    });

    try {
      const hint = mfaResolver?.hints.find(item => item.factorId === TotpMultiFactorGenerator.FACTOR_ID);
      if (mfaResolver && !hint) throw new Error('An authenticator factor is required for this admin account.');
      const credential = mfaResolver
        ? await mfaResolver.resolveSignIn(TotpMultiFactorGenerator.assertionForSignIn(hint.uid, mfaCode))
        : await signInWithEmailAndPassword(auth, email, password);
      setPassword(''); setMfaCode(''); setMfaResolver(null);
      loginTimer.success({
        user: summarizeAuthUser(credential.user),
        operationType: credential.operationType || null,
      });
    } catch (err) {
      if (err.code === 'auth/multi-factor-auth-required') {
        setMfaResolver(getMultiFactorResolver(auth, err));
        setPassword('');
        return;
      }
      loginTimer.failure({ code: err.code, message: 'Sign-in failed' }, {
        email: maskDebugEmail(email),
      });
      let message = 'Login failed. Please try again.';
      if (mfaResolver) setMfaCode('');
      if (mfaResolver && ['auth/invalid-verification-code', 'auth/invalid-credential'].includes(err.code)) {
        message = 'Check the latest six-digit code in your authenticator and try again.';
      } else if (mfaResolver && ['auth/invalid-multi-factor-session', 'auth/session-expired', 'auth/multi-factor-info-not-found'].includes(err.code)) {
        setMfaResolver(null);
        message = 'Your sign-in expired. Enter your password again.';
      } else if (err.code === 'auth/invalid-credential') {
        message = 'Invalid email or password. Please check your credentials.';
      } else if (err.code === 'auth/too-many-requests') {
        message = 'Too many failed attempts. Please try again later.';
      } else if (err.code === 'auth/network-request-failed') {
        message = 'Network error. Please check your connection.';
      }
      notifications.show({
        title: 'Login Failed',
        message,
        color: 'red',
      });
    } finally {
      setLoading(false);
    }
  };

  const handlePasswordReset = async (e) => {
    e.preventDefault();
    if (!resetEmail) {
      notifications.show({
        title: 'Email Required',
        message: 'Please enter your email address',
        color: 'red',
      });
      return;
    }

    setResetLoading(true);
    const resetTimer = startFirebaseDebugTimer('auth:password-reset', {
      email: maskDebugEmail(resetEmail),
      runtime: getRuntimeDebugContext(),
    });

    try {
      await sendPasswordResetEmail(auth, resetEmail);
      resetTimer.success({
        email: maskDebugEmail(resetEmail),
      });
      notifications.show({
        title: 'Reset Email Sent',
        message: 'Check your inbox for password reset instructions',
        color: 'green',
      });
      setResetModalOpen(false);
      setResetEmail('');
    } catch (err) {
      resetTimer.failure(err, {
        email: maskDebugEmail(resetEmail),
      });
      let message = 'Unable to send reset email. Please try again later.';
      if (err.code === 'auth/invalid-email') {
        message = 'Please enter a valid email address.';
      } else if (err.code === 'auth/too-many-requests') {
        message = 'Too many attempts. Please try again later.';
      }
      notifications.show({
        title: 'Reset Failed',
        message,
        color: 'red',
      });
    } finally {
      setResetLoading(false);
    }
  };

  return (
    <Box
      style={{
        minHeight: '100vh',
        background: 'linear-gradient(135deg, #667eea 0%, #007DC3 100%)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '20px',
      }}
    >
      <Paper shadow="xl" p="xl" radius="lg" style={{ width: '100%', maxWidth: 420 }}>
        <Stack gap="lg">
          {/* Logo/Brand */}
          <Box ta="center">
            <ThemeIcon size={60} radius="xl" variant="gradient" gradient={{ from: 'brand', to: 'cyan' }}>
              <IconBus size={32} />
            </ThemeIcon>
            <Title order={2} mt="md" c="brand">
              Loch Lomond Travel
            </Title>
            <Text c="dimmed" size="sm">
              Operations Admin Portal
            </Text>
          </Box>

          <Divider />

          {/* Login Form */}
          <form onSubmit={handleLogin}>
            <Stack gap="md">
              <TextInput
                label="Email Address"
                placeholder="admin@lochlomond.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                leftSection={<IconUser size={16} />}
                required
                disabled={Boolean(mfaResolver)}
              />
              <PasswordInput
                label="Password"
                placeholder="Enter your password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required={!mfaResolver}
                disabled={Boolean(mfaResolver)}
              />
              {mfaResolver && (
                <TextInput label="Authenticator code" description="Enter the current six-digit code for LLT."
                  value={mfaCode} onChange={event => setMfaCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  inputMode="numeric" autoComplete="one-time-code" disabled={loading} required />
              )}
              <Button
                type="submit"
                fullWidth
                loading={loading}
                variant="gradient"
                gradient={{ from: 'brand', to: 'cyan' }}
                size="md"
              >
                {mfaResolver ? 'Verify authenticator' : 'Sign In'}
              </Button>
              {mfaResolver && <>
                <Button type="button" disabled={loading} variant="subtle" onClick={() => { setMfaResolver(null); setMfaCode(''); setPassword(''); }}>Start again</Button>
              </>}
            </Stack>
          </form>

          <Text ta="center" size="sm" c="dimmed">
            Forgot your password?{' '}
            <Anchor component="button" type="button" size="sm" onClick={() => setResetModalOpen(true)}>
              Reset it here
            </Anchor>
          </Text>
        </Stack>
      </Paper>

      {/* Password Reset Modal */}
      <Modal
        opened={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
        title="Reset Password"
        centered
      >
        <form onSubmit={handlePasswordReset}>
          <Stack gap="md">
            <Text size="sm" c="dimmed">
              Enter your email address and we'll send you instructions to reset your password.
            </Text>
            <TextInput
              label="Email Address"
              placeholder="admin@lochlomond.com"
              value={resetEmail}
              onChange={(e) => setResetEmail(e.target.value)}
              leftSection={<IconUser size={16} />}
              required
            />
            <Group justify="flex-end" mt="md">
              <Button variant="light" onClick={() => setResetModalOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" loading={resetLoading}>
                Send Reset Email
              </Button>
            </Group>
          </Stack>
        </form>
      </Modal>
    </Box>
  );
}

// Main App Layout Component
function AppLayout({ user }) {
  const [opened, { toggle }] = useDisclosure();
  const location = useLocation();

  const handleLogout = async () => {
    const logoutTimer = startFirebaseDebugTimer('auth:sign-out', {
      currentUser: summarizeAuthUser(auth.currentUser),
      runtime: getRuntimeDebugContext(),
    });

    try {
      await signOut(auth);
      logoutTimer.success();
      notifications.show({
        title: 'Logged Out',
        message: 'You have been successfully logged out',
        color: 'blue',
      });
    } catch (error) {
      logoutTimer.failure(error);
      notifications.show({
        title: 'Error',
        message: 'Failed to log out. Please try again.',
        color: 'red',
      });
    }
  };

  return (
    <AppShell
      header={{ height: 60 }}
      navbar={{ width: 280, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      padding="md"
    >
      {/* Header */}
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group>
            <Burger opened={opened} onClick={toggle} hiddenFrom="sm" size="sm" />
            <Group gap="xs">
              <ThemeIcon size="lg" radius="md" variant="gradient" gradient={{ from: 'brand', to: 'cyan' }}>
                <IconBus size={20} />
              </ThemeIcon>
              <Box visibleFrom="xs">
                <Text fw={700} size="lg" c="brand">Loch Lomond Travel</Text>
              </Box>
            </Group>
          </Group>

          <Group gap="md">
            {/* User Menu */}
            <Menu shadow="md" width={200} position="bottom-end">
              <Menu.Target>
                <Button variant="subtle" color="gray" rightSection={<IconChevronDown size={14} />}>
                  <Group gap="xs">
                    <Avatar size="sm" radius="xl" color="brand">
                      {user?.email?.charAt(0).toUpperCase()}
                    </Avatar>
                    <Box visibleFrom="sm">
                      <Text size="sm" fw={500}>{user?.email?.split('@')[0]}</Text>
                    </Box>
                  </Group>
                </Button>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>Account</Menu.Label>
                <Menu.Item
                  color="red"
                  leftSection={<IconLogout size={14} />}
                  onClick={handleLogout}
                >
                  Logout
                </Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>

      {/* Navigation Sidebar */}
      <AppShell.Navbar p="md">
        <AppShell.Section grow style={{ overflowY: 'auto' }}>
          <Stack gap="xs">
            {navItems.map((item) => (
              <MantineNavLink
                key={item.path}
                component={NavLink}
                to={item.path}
                label={item.label}
                leftSection={
                  <ThemeIcon variant={location.pathname === item.path ? 'filled' : 'light'} color={item.color} size="md">
                    <item.icon size={16} />
                  </ThemeIcon>
                }
                active={location.pathname === item.path}
                onClick={() => opened && toggle()}
                style={{ borderRadius: 8 }}
              />
            ))}
          </Stack>
        </AppShell.Section>

        <AppShell.Section>
          <Divider my="sm" />
          <Paper p="sm" radius="md" bg="gray.0">
            <Group gap="xs">
              <Avatar size="sm" radius="xl" color="brand">
                {user?.email?.charAt(0).toUpperCase()}
              </Avatar>
              <Box style={{ flex: 1 }}>
                <Text size="xs" fw={500} truncate="end">
                  {user?.email}
                </Text>
                <Text size="xs" c="dimmed">Administrator</Text>
              </Box>
            </Group>
          </Paper>
        </AppShell.Section>
      </AppShell.Navbar>

      {/* Main Content */}
      <AppShell.Main style={{ backgroundColor: '#f8f9fa' }}>
        <Suspense fallback={(
          <Center style={{ minHeight: 360 }}>
            <Stack align="center" gap="sm">
              <Loader size="lg" color="brand" />
              <Text c="dimmed">Loading admin workspace...</Text>
            </Stack>
          </Center>
        )}>
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/drivers" element={<DriversManager />} />
            <Route path="/tours" element={<ToursManager />} />
            <Route path="/itineraries" element={<ItineraryReadiness />} />
            <Route path="/track-coaches" element={<TrackCoaches />} />
            <Route path="/broadcast" element={<BroadcastPanel />} />
            <Route path="/moderation" element={<ContentModerationPanel />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </AppShell.Main>
    </AppShell>
  );
}

// Main App Component
function App() {
  const [user, setUser] = useState(null);
  const [secondFactorVerified, setSecondFactorVerified] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    logFirebaseDebug('auth:state-listener:attach', {
      currentUserBeforeAttach: summarizeAuthUser(auth.currentUser),
      runtime: getRuntimeDebugContext(),
    }, 'info');

    let active = true;
    let generation = 0;
    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      const attempt = ++generation;
      const current = () => active && generation === attempt && auth.currentUser === user;
      setSecondFactorVerified(false);
      logFirebaseDebug('auth:state-listener:changed', {
        user: summarizeAuthUser(user),
        runtime: getRuntimeDebugContext(),
      }, user ? 'info' : 'warn');
      if (!user) {
        if (active) {
          setUser(null);
          setLoading(false);
        }
        return;
      }

      try {
      setLoading(true);
      const isAdmin = await boundedRequest(() => hasOperationsAdminAccess(db, user));
      if (!current()) return;
      if (!isAdmin) {
        setUser(null);
        setLoading(false);
        notifications.show({
          title: 'Access denied',
          message: 'This Firebase account is not authorized for the operations portal.',
          color: 'red',
        });
        await signOut(auth).catch(() => undefined);
        return;
      }

      const tokenResult = await boundedRequest(() => user.getIdTokenResult());
      if (!current()) return;
      setSecondFactorVerified(hasAdminSecondFactor(tokenResult.claims));
      setUser(user);
      setLoading(false);
      } catch {
        if (!current()) return;
        setUser(null); setLoading(false);
        notifications.show({ title: 'Access check unavailable', message: 'Your admin access could not be verified. Check your connection and sign in again.', color: 'red' });
        await signOut(auth).catch(() => undefined);
      }
    }, (error) => {
      logFirebaseDebug('auth:state-listener:error', {
        error,
        runtime: getRuntimeDebugContext(),
      }, 'error');
      setLoading(false);
    });

    return () => {
      active = false;
      logFirebaseDebug('auth:state-listener:unsubscribe', {
        currentUserAtDetach: summarizeAuthUser(auth.currentUser),
      });
      unsubscribe();
    };
  }, []);

  // Show loading while checking auth state
  if (loading) {
    return (
      <Center style={{ minHeight: '100vh' }}>
        <Stack align="center" gap="md">
          <Loader size="xl" color="brand" />
          <Text c="dimmed">Loading...</Text>
        </Stack>
      </Center>
    );
  }

  // Show login if not authenticated
  if (!user) {
    return <LoginPage />;
  }

  // Show main app
  if (!secondFactorVerified) return <AdminMfaSetup key={user.uid} user={user} />;
  return <AppLayout user={user} />;
}

export default App;
