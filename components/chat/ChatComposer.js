import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Modal, Text, TextInput, TouchableOpacity, View } from 'react-native';
import MaterialCommunityIcons from '@expo/vector-icons/build/MaterialCommunityIcons.js';
import { COLORS } from '../../theme';
import { MAX_MESSAGE_LENGTH } from '../../utils/chatComposer';
import styles from './chatComposerStyles';

const PhotoPreview = ({ uri, onSend, onCancel, isConnected }) => {
  const [failed, setFailed] = useState(false);
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.backdrop} accessibilityViewIsModal>
        <View style={styles.preview}>
          <Text style={styles.heading} accessibilityRole="header">Share with the group?</Text>
          {failed
            ? <Text style={styles.error} accessibilityRole="alert">This photo could not be opened. Please choose another.</Text>
            : <Image source={{ uri }} style={styles.photo} resizeMode="contain" onError={() => setFailed(true)}
                accessibilityLabel="Selected photo" />}
          {!failed && <Text style={styles.hint}>{isConnected
            ? 'Everyone in this group can see the photo.'
            : 'Your photo will be shared with the group when you reconnect.'}</Text>}
          <View style={styles.photoActions}>
            <TouchableOpacity style={styles.action} accessibilityRole="button" onPress={onCancel}>
              <Text style={styles.cancel}>Cancel</Text>
            </TouchableOpacity>
            {!failed && <TouchableOpacity style={[styles.action, styles.confirm]} accessibilityRole="button" onPress={onSend}>
              <Text style={styles.confirmText}>{isConnected ? 'Send photo' : 'Queue photo'}</Text>
            </TouchableOpacity>}
          </View>
        </View>
      </View>
    </Modal>
  );
};

function ChatComposer({
  composerBottomInset, isKeyboardVisible, inputHeight, inputText, sending, replyingToMessage,
  showAttachmentMenu, attachmentsEnabled = true, isConnected = true, imageSendState,
  onConfirmPhoto, onCancelPhoto, onComposerLayout, onCancelReply, onToggleAttachments,
  onTextChange, onInputContentSizeChange, onSendMessage,
}) {
  const input = useRef(null);
  const [focused, setFocused] = useState(false);
  const replyId = replyingToMessage?.messageId;
  useEffect(() => {
    if (replyId) input.current?.focus?.();
  }, [replyId]);

  const length = inputText.trim().length;
  const remaining = MAX_MESSAGE_LENGTH - length;
  const disabled = sending || !length || remaining < 0;
  const uploading = imageSendState?.status === 'uploading';
  const placeholder = attachmentsEnabled ? 'Message the group' : 'Message the drivers';
  const label = isConnected ? 'Send message' : 'Queue message until online';
  const height = inputText ? Math.min(Math.max(44, inputHeight || 44), 124) : 44;
  return (
    <View onLayout={onComposerLayout} style={[styles.dock, { paddingBottom: isKeyboardVisible ? 8 : composerBottomInset }]}>
      {replyId && <View style={styles.reply}>
        <MaterialCommunityIcons name="reply" size={19} color={COLORS.primary} />
        <View style={styles.replyText}>
          <Text style={styles.replyTitle} numberOfLines={1}>Replying to {replyingToMessage.senderName || 'Participant'}</Text>
          <Text style={styles.excerpt} numberOfLines={1}>{replyingToMessage.previewText || 'Message'}</Text>
        </View>
        <TouchableOpacity style={styles.round} onPress={onCancelReply} accessibilityRole="button" accessibilityLabel="Cancel reply">
          <MaterialCommunityIcons name="close" size={20} color={COLORS.textSecondary} />
        </TouchableOpacity>
      </View>}

      <View style={styles.row}>
        {attachmentsEnabled && <TouchableOpacity style={[styles.round, showAttachmentMenu && styles.selected]}
          onPress={onToggleAttachments} disabled={uploading} accessibilityRole="button"
          accessibilityState={{ expanded: showAttachmentMenu, disabled: uploading }}
          accessibilityLabel={showAttachmentMenu ? 'Close attachments' : 'Open attachments'}>
          <MaterialCommunityIcons name={showAttachmentMenu ? 'close' : 'image-plus-outline'} size={25}
            color={uploading ? COLORS.textMuted : COLORS.primary} />
        </TouchableOpacity>}
        <TextInput ref={input} style={[styles.input, focused && styles.focused, { height }]}
          placeholder={placeholder} accessibilityLabel={placeholder} placeholderTextColor={COLORS.textSecondary}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          value={inputText} onChangeText={onTextChange} multiline submitBehavior="newline"
          onContentSizeChange={onInputContentSizeChange} selectionColor={COLORS.primary} />
        <TouchableOpacity style={[styles.round, styles.send, disabled && styles.inactive]} onPress={onSendMessage}
          disabled={disabled} activeOpacity={0.75} accessibilityRole="button" accessibilityLabel={label}
          accessibilityState={{ disabled, busy: sending }}>
          {sending
            ? <ActivityIndicator size="small" color={COLORS.primary} />
            : <MaterialCommunityIcons name={isConnected ? 'arrow-up' : 'clock-outline'} size={25}
                color={disabled ? COLORS.textSecondary : COLORS.white} />}
        </TouchableOpacity>
      </View>
      {remaining < 0
        ? <Text style={[styles.hint, styles.error]} accessibilityRole="alert">Shorten your message by {-remaining} character{remaining === -1 ? '' : 's'} to send.</Text>
        : remaining <= 200
          ? <Text style={styles.hint}>{remaining} character{remaining === 1 ? '' : 's'} left</Text>
          : !isConnected && length > 0 && <Text style={styles.hint}>Tap the clock to send when you reconnect.</Text>}
      {attachmentsEnabled && imageSendState?.status === 'preview' && imageSendState.previewUri &&
        <PhotoPreview key={imageSendState.previewUri} uri={imageSendState.previewUri}
          onSend={onConfirmPhoto} onCancel={onCancelPhoto} isConnected={isConnected} />}
    </View>
  );
}

export default React.memo(ChatComposer);
