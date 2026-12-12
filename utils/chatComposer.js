const { mergeMessagesById } = require('./chatTimeline');

const MAX_MESSAGE_LENGTH = 10000;

const localStatus = new Set(['sending', 'queued', 'failed']);
const mergeOutgoing = (messages, next) => {
  const current = messages.find(message => message.id === next.id);
  if (current && (current.deleted || !localStatus.has(current.status))) return messages;
  return mergeMessagesById(messages, [next]);
};

// Only reconstruct messages the current author queued for this exact room.
// Ordinary gallery uploads, including private photos, are never chat messages.
const queuedMessages = (actions, { tourId, principalId, internalDriverChat }) => {
  const pending = [];
  const textType = internalDriverChat ? 'INTERNAL_CHAT_MESSAGE' : 'CHAT_MESSAGE';
  for (const action of actions || []) {
    if (action.tourId !== tourId || action.status === 'completed') continue;
    const photo = !internalDriverChat && action.type === 'PHOTO_UPLOAD' && action.payload?.visibility === 'group';
    if (!photo && action.type !== textType) continue;
    const payload = photo ? action.payload?.chatMessage : action.payload;
    const sender = payload?.senderInfo;
    if (!sender || (sender.principalId || sender.userId) !== principalId || payload.tourId !== tourId) continue;
    const id = payload.messageId;
    if (!id || (payload.idempotencyKey && payload.idempotencyKey !== id)) continue;
    const preview = photo && action.payload?.localAssets?.previewUri;
    pending.push({
      id, idempotencyKey: id, type: photo ? 'image' : 'text',
      text: photo ? payload.caption || '' : payload.text,
      senderId: principalId, senderName: sender.name, senderType: sender.principalType,
      isDriver: Boolean(sender.isDriver), timestamp: payload.timestamp || action.createdAt,
      status: action.status === 'failed' ? 'failed' : 'queued',
      ...(sender.stablePassengerId ? { senderStableId: sender.stablePassengerId } : {}),
      ...(payload.replyTo ? { replyTo: payload.replyTo } : {}),
      ...(preview ? { imageUrl: preview, thumbnailUrl: preview } : {}),
    });
  }
  return pending;
};

const mergeQueued = (messages, outgoing) => {
  const existing = new Map(messages.map(message => [message.id, message]));
  const pending = outgoing.filter(item => {
    const current = existing.get(item.id);
    if (!current) return true;
    return !current.deleted && localStatus.has(current.status) && current.status !== item.status;
  });
  return pending.length ? mergeMessagesById(messages, pending) : messages;
};

module.exports = { MAX_MESSAGE_LENGTH, mergeOutgoing, queuedMessages, mergeQueued };
