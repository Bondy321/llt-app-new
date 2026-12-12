import { useEffect, useRef, useState } from 'react';
import { Button, Stack, Text } from '@mantine/core';
import { IconSend } from '@tabler/icons-react';
import { createServerTestNotification, subscribeToNotificationJob } from '../../../services/broadcastRepository';
import { DELIVERY_STATUS_META } from './broadcastPresentation';

export default function ServerNotificationTest({ enabled }) {
  const [pending, setPending] = useState(false);
  const [jobId, setJobId] = useState(null);
  const [result, setResult] = useState('');
  const sending = useRef(false);

  useEffect(() => {
    if (!jobId) return undefined;
    return subscribeToNotificationJob({
      jobId,
      onData: (job) => {
        if (job?.status === 'no_recipients') {
          setResult('No eligible app installation for this admin account. Check notification permission and registration.');
          return;
        }
        setResult(DELIVERY_STATUS_META[job?.status]?.label || 'Test result unavailable');
      },
      onError: () => setResult('Cannot read the test result. Check your connection.'),
    });
  }, [jobId]);

  const send = async () => {
    if (!enabled || sending.current) return;
    sending.current = true;
    setPending(true);
    setJobId(null);
    setResult('');
    try {
      const queued = await createServerTestNotification(`web-admin-${Date.now()}`);
      setResult('Test queued for the app installation linked to your admin account.');
      setJobId(queued.jobId);
    } catch (error) {
      setResult(error.message || 'Test unavailable');
    } finally {
      sending.current = false;
      setPending(false);
    }
  };

  return (
    <Stack gap={4} align="flex-end" maw={380}>
      <Button variant="light" leftSection={<IconSend size={16} />} loading={pending} onClick={send} disabled={!enabled}>
        Test my app notifications
      </Button>
      <Text size="xs" c="dimmed" role="status" ta="right">
        {result || 'Uses the app installation linked to your admin account.'}
      </Text>
    </Stack>
  );
}
