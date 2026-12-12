export const DELIVERY_STATUS_META = {
  preparing: { label: 'Preparing delivery', color: 'gray' },
  queued: { label: 'Queued', color: 'gray' },
  fanout_in_progress: { label: 'Fan-out in progress', color: 'blue' },
  processing: { label: 'Processing (legacy)', color: 'blue' },
  chat_queued: { label: 'Queued (legacy)', color: 'blue' },
  ticket_accepted: { label: 'Expo ticket accepted', color: 'blue' },
  ticket_rejected: { label: 'Expo ticket rejected', color: 'red' },
  receipt_pending: { label: 'Awaiting provider receipt', color: 'blue' },
  provider_accepted: { label: 'Provider accepted', color: 'green' },
  provider_rejected: { label: 'Provider rejected', color: 'red' },
  retrying: { label: 'Retry scheduled', color: 'yellow' },
  submission_unknown: { label: 'Submission outcome unknown', color: 'orange' },
  delivered: { label: 'Expo ticket accepted (legacy)', color: 'blue' },
  partial: { label: 'Partial delivery result', color: 'yellow' },
  no_recipients: { label: 'No eligible recipients', color: 'gray' },
  expired: { label: 'Expired before completion', color: 'gray' },
  failed: { label: 'Failed', color: 'red' },
};

export const deliveryStatusMeta = status => Object.hasOwn(DELIVERY_STATUS_META, status)
  ? DELIVERY_STATUS_META[status] : { label: 'Status unavailable', color: 'gray' };
