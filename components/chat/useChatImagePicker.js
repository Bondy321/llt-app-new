import { useCallback, useEffect, useRef } from 'react';
import * as ImagePicker from 'expo-image-picker';
import * as Haptics from '../../services/hapticsService';

export default function useChatImagePicker(context, late) {
  const {
    handleSendImage, imageSendState, internalDriverChat, isImageUploading, setImageSendState,
    setShowAttachmentMenu, showTransientFeedback, traceChatImageSend
  } = context;
  const active = useRef(false);
  const picking = useRef(false);
  const selection = useRef(null);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; selection.current = null; };
  }, []);

  const pick = useCallback(async camera => {
    if (!active.current || internalDriverChat || isImageUploading || picking.current || selection.current) return;
    picking.current = true;
    setShowAttachmentMenu(false);
    const warn = message => {
      showTransientFeedback({ type: 'warning', icon: 'image-off-outline', message });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    };
    try {
      const permission = await (camera
        ? ImagePicker.requestCameraPermissionsAsync()
        : ImagePicker.requestMediaLibraryPermissionsAsync());
      if (!active.current) return;
      if (permission.status !== 'granted') {
        return warn(camera
          ? 'Allow camera access in Settings to take a photo.'
          : 'Allow photo access in Settings to choose a photo.');
      }
      const launch = camera ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
      const result = await launch({ mediaTypes: ['images'], allowsEditing: false, quality: 0.8 });
      if (!active.current || result.canceled) return;
      const uri = result.assets?.[0]?.uri;
      if (!uri) return warn('Could not open this photo. Please choose another.');
      selection.current = uri;
      setImageSendState({ status: 'preview', previewUri: uri });
    } catch {
      if (!active.current) return;
      traceChatImageSend('picker_failed', { camera });
      warn(camera ? 'Could not open the camera. Please try again.' : 'Could not open your photos. Please try again.');
    } finally {
      picking.current = false;
    }
  }, [internalDriverChat, isImageUploading, setImageSendState, setShowAttachmentMenu, showTransientFeedback, traceChatImageSend]);

  const handleConfirmPhoto = useCallback(() => {
    const uri = selection.current;
    if (!uri || !active.current) return;
    selection.current = null;
    return handleSendImage(uri);
  }, [handleSendImage]);
  const handleCancelPhoto = useCallback(() => {
    if (!selection.current) return;
    selection.current = null;
    setImageSendState({ status: 'idle' });
  }, [setImageSendState]);
  const handlePickImage = useCallback(() => pick(false), [pick]);
  const handleTakePhoto = useCallback(() => pick(true), [pick]);
  const handleRetryImageSend = useCallback(() => {
    if (imageSendState.status !== 'failed' || !imageSendState.retryUri || isImageUploading) return;
    return handleSendImage(imageSendState.retryUri);
  }, [handleSendImage, imageSendState, isImageUploading]);

  const controls = { handlePickImage, handleTakePhoto, handleRetryImageSend, handleConfirmPhoto, handleCancelPhoto };
  Object.assign(late.current, controls);
  return controls;
}
