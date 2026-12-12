import { useRef } from 'react';
export default function useChatLayoutState({ imageSendState }, late) {
  const isImageUploading = imageSendState.status === 'uploading';

  const messageListRef = useRef(null);
  const messagesRef = useRef([]);
  const typingTimeoutRef = useRef(null);
  const syncBannerTimeoutRef = useRef(null);
  const transientFeedbackTimeoutRef = useRef(null);
  const lastLiveMessageCursorRef = useRef(null);
  const lastReadMarkAtRef = useRef(0);
  const listViewportHeightRef = useRef(0);
  const listContentHeightRef = useRef(0);
  const preserveScrollAfterPrependRef = useRef(null);
  const reactionFailureTimeoutRef = useRef(null);
  const imageSendResetTimeoutRef = useRef(null);
  const imageSendAttemptRef = useRef(null);
  const inFlightReactionKeysRef = useRef(new Set());
  const pendingJumpIndexRef = useRef(null);
  const notificationTargetRef = useRef({
    key: null,
    status: 'idle'
  });
  const isAtBottomRef = useRef(true);
  Object.assign(late.current, {
    isImageUploading,
    messageListRef,
    messagesRef,
    typingTimeoutRef,
    syncBannerTimeoutRef,
    transientFeedbackTimeoutRef,
    lastLiveMessageCursorRef,
    lastReadMarkAtRef,
    listViewportHeightRef,
    listContentHeightRef,
    preserveScrollAfterPrependRef,
    reactionFailureTimeoutRef,
    imageSendResetTimeoutRef,
    imageSendAttemptRef,
    inFlightReactionKeysRef,
    pendingJumpIndexRef,
    notificationTargetRef,
    isAtBottomRef
  });
  return {
    isImageUploading,
    messageListRef,
    messagesRef,
    typingTimeoutRef,
    syncBannerTimeoutRef,
    transientFeedbackTimeoutRef,
    lastLiveMessageCursorRef,
    lastReadMarkAtRef,
    listViewportHeightRef,
    listContentHeightRef,
    preserveScrollAfterPrependRef,
    reactionFailureTimeoutRef,
    imageSendResetTimeoutRef,
    imageSendAttemptRef,
    inFlightReactionKeysRef,
    pendingJumpIndexRef,
    notificationTargetRef,
    isAtBottomRef
  };
}
