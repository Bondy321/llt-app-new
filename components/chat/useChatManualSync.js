import { useCallback, useEffect, useRef } from 'react';
import offlineSyncService from '../../services/offlineSyncService';
import { sendMessageDirect, sendImageMessage, sendInternalMessageDirect } from '../../services/chatService';
import { uploadPhotoDirect } from '../../services/photoService';

export default function useChatManualSync(context, late) {
  const {
    chatQueueScope, chatRoomKey, getChatQueueStats, internalDriverChat, isConnected,
    queueStats, refreshQueueStats, showQueueSyncOutcome, showSyncBanner, tourId,
    setSubscriptionRevision,
  } = context;
  const running = useRef(null);
  useEffect(() => () => { running.current = null; }, [chatRoomKey, isConnected]);
  const handleManualSync = useCallback(async ({ retryFailedOnly = false } = {}) => {
    if (running.current) return;
    if (!isConnected) {
      showSyncBanner({
        contract: offlineSyncService.UNIFIED_SYNC_STATES.OFFLINE_NO_NETWORK,
        outcomeText: queueStats.total > 0
          ? `${queueStats.total} chat item${queueStats.total === 1 ? '' : 's'} saved on this phone`
          : 'Live updates will resume when you reconnect.',
        autoDismissMs: 5500
      });
      return;
    }
    const chatRoom = internalDriverChat ? 'internal' : 'group';
    const request = {};
    running.current = request;
    const current = () => running.current === request;
    try {
      // Refresh the live listener even when there is nothing in the outbox.
      setSubscriptionRevision(revision => revision + 1);
      if (!chatQueueScope) return;
      const beforeStats = await getChatQueueStats();
      if (!current() || !beforeStats.total) return;
      if (retryFailedOnly) {
        const retry = await offlineSyncService.retryFailedActions({
          types: internalDriverChat ? ['INTERNAL_CHAT_MESSAGE'] : ['CHAT_MESSAGE', 'PHOTO_UPLOAD'],
          tourId, chatRoom, scope: chatQueueScope
        });
        if (!current()) return;
        if (!retry?.success) throw new Error('Could not restart queued messages.');
      }
      // Replay skips action types that have no corresponding handler.
      const replayResult = await offlineSyncService.replayQueue({
        services: internalDriverChat
          ? { chatService: { sendInternalMessageDirect } }
          : { chatService: { sendMessageDirect, sendImageMessage }, photoService: { uploadPhotoDirect } },
        chatRoom, scope: chatQueueScope
      });
      if (!current()) return;
      const afterStats = await refreshQueueStats();
      if (current()) showQueueSyncOutcome({ replayResult, beforeStats, afterStats });
    } catch {
      if (current()) showQueueSyncOutcome({
        replayResult: { success: false },
        fallbackErrorMessage: 'Could not sync queued messages. Please try again.'
      });
    } finally {
      if (current()) running.current = null;
    }
  }, [chatQueueScope, getChatQueueStats, internalDriverChat, isConnected, queueStats.total,
    refreshQueueStats, setSubscriptionRevision, showQueueSyncOutcome, showSyncBanner, tourId]);
  Object.assign(late.current, { handleManualSync });
  return { handleManualSync };
}
