import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Button, Center, Group, Loader, Stack, Text, Title } from '@mantine/core';
import { IconRefresh } from '@tabler/icons-react';
import { listItineraryReleases, reviewItineraryRelease } from '../features/tours/data/itineraryReleaseService';
import ItineraryQueue from '../features/tours/presentation/ItineraryQueue';
import ItineraryReviewModal from '../features/tours/presentation/ItineraryReviewModal';
import { displayDay, releaseInfo } from '../features/tours/presentation/itineraryReleaseModel';

const failures = {
  ITINERARY_CHANGED: 'Someone changed this itinerary. Check the latest version before deciding.',
  ITINERARY_NOT_READY: 'This version is no longer ready for approval. Check the latest notes.',
  ADMIN_MFA_REQUIRED: 'Sign in again with your authenticator before managing itineraries.',
};

export default function ItineraryReadiness() {
  const [list, setList] = useState(null);
  const [review, setReview] = useState(null);
  const [notice, setNotice] = useState(null);
  const [busy, setBusy] = useState('loading');
  const active = useRef(null);
  const loadedAt = useRef(0);
  const feedback = useRef(null);

  useEffect(() => {
    if (notice) feedback.current?.scrollIntoView?.({ block: 'nearest' });
  }, [notice]);

  const refresh = useCallback(async () => {
    if (active.current) return;
    const request = Symbol();
    active.current = request;
    setBusy('loading');
    try {
      const data = await listItineraryReleases();
      if (active.current !== request) return;
      setList(data);
      loadedAt.current = Date.now();
    } catch {
      if (active.current !== request) return;
      setList(null);
    } finally {
      if (active.current === request) {
        active.current = null;
        setBusy(null);
      }
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(refresh, 0);
    return () => {
      window.clearTimeout(initial);
      active.current = null;
    };
  }, [refresh]);

  useEffect(() => {
    // Keep the exact version under review in place. The server rejects stale revisions.
    if (review) return undefined;
    const check = () => {
      if (!document.hidden && Date.now() - loadedAt.current >= 5 * 60_000) refresh();
    };
    const timer = window.setInterval(check, 60_000);
    document.addEventListener('visibilitychange', check);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', check);
    };
  }, [refresh, review]);

  async function submit(mode) {
    if (active.current || !review) return;
    const request = Symbol();
    active.current = request;
    setBusy('saving');
    let mustReload = false;
    try {
      const saved = await reviewItineraryRelease(review, mode);
      if (active.current !== request) return;
      setList(previous => ({ ...previous, tours: previous.tours.map(row => row.tourId === saved.tourId ? saved : row) }));
      const info = releaseInfo(saved);
      setNotice({ color: 'teal', text: `${saved.tourCode || saved.tourId} · ${info.decision}. ${info.detail}` });
    } catch (error) {
      if (active.current !== request) return;
      mustReload = true;
      setNotice({ color: 'orange', text: Object.hasOwn(failures, error?.code) ? failures[error.code]
        : 'The decision could not be confirmed. Check the latest status before trying again.' });
    } finally {
      if (active.current === request) {
        active.current = null;
        setBusy(null);
        setReview(null);
        if (mustReload) refresh();
      }
    }
  }

  return (
    <Stack gap="lg" maw={1250} mx="auto">
      <Group justify="space-between">
        <div>
          <Title order={2}>Itinerary Readiness</Title>
          <Text size="sm" c="dimmed">
            Current tours and the next 30 days{list && ` · ${displayDay(list.today)} UK`}
          </Text>
        </div>
        <Button variant="default" leftSection={<IconRefresh size={16} />} onClick={refresh} loading={busy === 'loading'} disabled={Boolean(review)}>
          Refresh
        </Button>
      </Group>
      {notice && <Alert ref={feedback} color={notice.color} withCloseButton onClose={() => setNotice(null)} role="status">{notice.text}</Alert>}
      {list ? <ItineraryQueue tours={list.tours} disabled={Boolean(busy)}
        onOpen={row => { if (!active.current) { setNotice(null); setReview(row); } }} />
        : busy ? <Center py={64} role="status"><Loader size="sm" mr="sm" /> Loading itineraries…</Center>
          : <Alert title="Itineraries unavailable" color="red" role="alert">
            We couldn’t load the latest release status. Check your connection and refresh.
          </Alert>}
      {review && <ItineraryReviewModal row={review} saving={busy === 'saving'}
        onClose={() => { if (!active.current) setReview(null); }} onSubmit={submit} />}
    </Stack>
  );
}
