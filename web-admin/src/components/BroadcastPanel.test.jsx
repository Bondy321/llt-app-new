import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import { beforeEach, expect, it, vi } from 'vitest';
import { BroadcastPanel } from './BroadcastPanel';

const api = vi.hoisted(() => ({
  subscribeToBroadcastTours: vi.fn(({ onData }) => { onData({ T1: { name: 'Test Tour' } }); return vi.fn(); }),
  subscribeToBroadcastHistory: vi.fn(() => vi.fn()),
  previewNotificationAudienceFully: vi.fn(),
  queueBroadcast: vi.fn(),
  requeueNotificationJobFully: vi.fn(),
  createServerTestNotification: vi.fn(),
  subscribeToNotificationJob: vi.fn(),
}));
vi.mock('../services/broadcastRepository', () => api);
vi.mock('../shared/runtime/adminRuntime', () => ({ getCurrentAdminUser: () => ({ uid: 'admin' }) }));
vi.mock('@mantine/notifications', () => ({ notifications: { show: vi.fn() } }));

beforeEach(() => vi.clearAllMocks());
const mount = () => render(<MantineProvider><BroadcastPanel /></MantineProvider>);
const draft = async () => {
  mount();
  fireEvent.click(screen.getByPlaceholderText('Select a tour'));
  fireEvent.click(await screen.findByText('T1 - Test Tour'));
  fireEvent.change(screen.getByPlaceholderText('Enter your announcement message...'), { target: { value: 'Test announcement' } });
};
const preview = { previewId: 'sample', eligible: 1, audience: 1, skipped: 0, estimatedPages: 1, complete: true };

it('never unlocks send after a partial preview timed out', async () => {
  api.previewNotificationAudienceFully.mockImplementationOnce(async (_, { onProgress }) => {
    onProgress({ preview: { ...preview, complete: false } });
    throw new Error('Preview interrupted');
  });
  await draft();
  expect(await screen.findByText('Preview interrupted')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Send Broadcast' })).toBeDisabled();
  expect(api.queueBroadcast).not.toHaveBeenCalled();
});

it('requires confirmation and rejects a preview that expires while the dialog is open', async () => {
  const expiry = Date.now() + 60000;
  api.previewNotificationAudienceFully.mockImplementationOnce(async (_, { onProgress }) => {
    onProgress({ preview: { ...preview, expiresAtMs: expiry } });
  });
  await draft();
  const send = screen.getByRole('button', { name: 'Send Broadcast' });
  await waitFor(() => expect(send).toBeEnabled());
  fireEvent.click(send);
  const confirm = await screen.findByRole('button', { name: 'Confirm and send' });
  const clock = vi.spyOn(Date, 'now').mockReturnValue(expiry);
  try {
    fireEvent.click(confirm);
    expect(api.queueBroadcast).not.toHaveBeenCalled();
  } finally { clock.mockRestore(); }
});

it('queues the reviewed message once, only after explicit confirmation', async () => {
  api.previewNotificationAudienceFully.mockImplementationOnce(async (_, { onProgress }) => {
    onProgress({ preview: { ...preview, expiresAtMs: Date.now() + 60000 } });
  });
  await draft();
  const send = screen.getByRole('button', { name: 'Send Broadcast' });
  await waitFor(() => expect(send).toBeEnabled());
  fireEvent.click(send);
  expect(api.queueBroadcast).not.toHaveBeenCalled();
  const confirm = await screen.findByRole('button', { name: 'Confirm and send' });
  fireEvent.click(confirm);
  await waitFor(() => expect(api.queueBroadcast).toHaveBeenCalledOnce());
  expect(api.queueBroadcast).toHaveBeenCalledWith({
    rootPath: 'broadcasts/T1', payload: { source: 'web_admin', deliveryStatus: 'queued', message: 'Test announcement' },
  });
});

it('reports the actual result of an admin diagnostic and stops watching on unmount', async () => {
  const stop = vi.fn();
  api.createServerTestNotification.mockResolvedValueOnce({ jobId: 'test' });
  api.subscribeToNotificationJob.mockReturnValueOnce(stop);
  const view = mount();
  fireEvent.click(screen.getByRole('button', { name: 'Test my app notifications' }));
  await waitFor(() => expect(api.subscribeToNotificationJob).toHaveBeenCalledTimes(1));
  const [{ jobId, onData }] = api.subscribeToNotificationJob.mock.calls[0];
  expect(jobId).toBe('test');
  act(() => onData({ status: 'no_recipients' }));
  expect(screen.getByText(/No eligible app installation/)).toBeInTheDocument();
  view.unmount();
  expect(stop).toHaveBeenCalledOnce();
});
