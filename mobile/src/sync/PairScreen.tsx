import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  NativeModules,
  Platform,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { DEFAULT_SYNC_ORIGIN } from './mailbox';
import { QrCodeSvg } from './qr';
import {
  PairSession,
  resolvePeerConnectionFactory,
  type PairSessionState,
} from './session';
import { createExpoTransferStorage, loadSavedPairing } from './storage';
import type { PairScreenProps, SyncBook } from './types';

const COLORS = {
  paper: '#faf9f6',
  card: '#ffffff',
  ink: '#201d39',
  muted: '#605e70',
  subtle: '#68667a',
  purple: '#4937db',
  purplePressed: '#3828b9',
  purpleTint: '#8883bc22',
  line: '#dedce4',
  inputBg: '#eeecf4',
  danger: '#a32434',
  dangerTint: '#a3243414',
};

async function copyInviteCode(code: string): Promise<'clipboard' | 'shared' | 'none'> {
  try {
    const webClipboard = (
      globalThis as { navigator?: { clipboard?: { writeText?: (s: string) => Promise<void> } } }
    ).navigator?.clipboard;
    if (webClipboard && typeof webClipboard.writeText === 'function') {
      await webClipboard.writeText(code);
      return 'clipboard';
    }
  } catch {
    // Fall through to native clipboard / share.
  }

  try {
    const nativeClipboard = (
      NativeModules as { Clipboard?: { setString?: (s: string) => void } }
    )?.Clipboard;
    if (nativeClipboard && typeof nativeClipboard.setString === 'function') {
      nativeClipboard.setString(code);
      return 'clipboard';
    }
  } catch {
    // Fall through to system share sheet.
  }

  try {
    await Share.share({ message: code });
    return 'shared';
  } catch {
    return 'none';
  }
}

export function PairScreen({
  onClose,
  onImport,
  books,
  origin = DEFAULT_SYNC_ORIGIN,
  renderScanner,
  createPeerConnection,
  onPairedChange,
}: PairScreenProps) {
  const booksRef = useRef<SyncBook[]>(books ?? []);
  const onImportRef = useRef(onImport);
  const onPairedChangeRef = useRef(onPairedChange);
  const sessionRef = useRef<PairSession | null>(null);

  const [state, setState] = useState<PairSessionState>(() => {
    const saved = loadSavedPairing();
    return {
      mode: saved ? 'paired' : 'setup',
      status: saved ? 'Paired · Waiting for other device' : '',
      inviteCode: '',
      pin: '',
      approvalSent: false,
      paired: saved,
      webrtcAvailable: resolvePeerConnectionFactory(createPeerConnection) !== null,
    };
  });
  const [codeInput, setCodeInput] = useState('');
  const [showManualCode, setShowManualCode] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scannedPayload, setScannedPayload] = useState<{ data: string; seq: number } | null>(null);
  const [revealCode, setRevealCode] = useState(false);

  useEffect(() => {
    booksRef.current = books ?? [];
  }, [books]);

  useEffect(() => {
    onImportRef.current = onImport;
  }, [onImport]);

  useEffect(() => {
    onPairedChangeRef.current = onPairedChange;
  }, [onPairedChange]);

  useEffect(() => {
    const session = new PairSession({
      storage: createExpoTransferStorage(
        () => booksRef.current,
        (uri, name) => onImportRef.current(uri, name),
      ),
      origin,
      createPeerConnection,
      onStateChange: (next) => {
        setState(next);
        onPairedChangeRef.current?.(next.paired);
      },
    });
    sessionRef.current = session;
    session.start();

    return () => {
      if (sessionRef.current === session) {
        sessionRef.current = null;
      }
      session.dispose();
    };
  }, [origin, createPeerConnection]);

  useEffect(() => {
    if (books !== undefined && state.mode === 'paired') {
      sessionRef.current?.announce();
    }
  }, [books, state.mode]);

  useEffect(() => {
    if (!scannedPayload) return;
    const accepted = sessionRef.current?.join(scannedPayload.data);
    if (!accepted) {
      setShowManualCode(true);
    }
  }, [scannedPayload]);

  const handleHost = useCallback(() => {
    setScanning(false);
    setRevealCode(false);
    sessionRef.current?.host();
  }, []);

  const handleScanToggle = useCallback(() => {
    if (!renderScanner) {
      setShowManualCode(true);
      sessionRef.current?.setStatus(
        'Camera scanner unavailable here. Paste the pairing code instead.',
      );
      return;
    }
    setScanning((prev) => !prev);
  }, [renderScanner]);

  const handleScanned = useCallback((data: string) => {
    setScanning(false);
    setScannedPayload((prev) => ({ data, seq: (prev?.seq ?? 0) + 1 }));
  }, []);

  const handleCancelScan = useCallback(() => {
    setScanning(false);
  }, []);

  const handleJoin = () => {
    const accepted = sessionRef.current?.join(codeInput);
    if (accepted) {
      setCodeInput('');
    }
  };

  const handleCopyInvite = async () => {
    if (!state.inviteCode) return;
    const result = await copyInviteCode(state.inviteCode);
    if (result === 'clipboard') {
      sessionRef.current?.setStatus('Pairing code copied');
    } else if (result === 'none') {
      setRevealCode(true);
      sessionRef.current?.setStatus('Select and copy the pairing code below.');
    }
  };

  const handleUnpair = () => {
    const confirmUnlink = () => sessionRef.current?.unlink();
    if (Platform.OS === 'web') {
      confirmUnlink();
      return;
    }
    Alert.alert(
      'Unpair devices?',
      'Stop syncing on this device? Local books will stay here.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Unpair', style: 'destructive', onPress: confirmUnlink },
      ],
    );
  };

  const handleClose = () => {
    if (!state.paired) {
      sessionRef.current?.cancel();
    }
    onClose();
  };

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <Text style={styles.heading}>Device sync</Text>
        <Pressable
          onPress={handleClose}
          accessibilityRole="button"
          accessibilityLabel="Close sync"
          style={({ pressed }) => [styles.closeButton, pressed && styles.buttonGhostPressed]}
        >
          <Text style={styles.closeText}>✕</Text>
        </Pressable>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {!state.webrtcAvailable ? (
          <View style={styles.noticeCard}>
            <Text style={styles.noticeTitle}>Development build required for direct sync</Text>
            <Text style={styles.noticeBody}>
              Expo Go does not include WebRTC. A custom development build with
              react-native-webrtc is needed for direct peer-to-peer pairing and comic transfers.
            </Text>
          </View>
        ) : null}

        {state.status ? (
          <Text
            accessibilityLiveRegion="polite"
            style={[
              styles.statusText,
              state.status.startsWith('Connected') || state.status.startsWith('Receiving') || state.status.startsWith('Sending')
                ? styles.statusActive
                : null,
            ]}
          >
            {state.status}
          </Text>
        ) : null}

        {state.mode === 'setup' ? (
          <View style={styles.section}>
            <Text style={styles.bodyText}>
              Pair your own devices to copy all comics both ways. Keep Folio open on both devices
              during transfers. Encrypted reading positions sync through Cloudflare.
            </Text>

            <View style={styles.actionRow}>
              <Pressable
                onPress={handleHost}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.primaryButton,
                  pressed && styles.primaryButtonPressed,
                ]}
              >
                <Text style={styles.primaryButtonText}>Show pairing QR</Text>
              </Pressable>

              <Pressable
                onPress={handleScanToggle}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.secondaryButton,
                  pressed && styles.buttonGhostPressed,
                ]}
              >
                <Text style={styles.secondaryButtonText}>
                  {scanning ? 'Stop scanning' : 'Scan QR'}
                </Text>
              </Pressable>
            </View>

            {scanning && renderScanner ? (
              <View style={styles.scannerBox}>
                {renderScanner({
                  onScanned: handleScanned,
                  onCancel: handleCancelScan,
                })}
              </View>
            ) : null}

            <Pressable
              onPress={() => setShowManualCode((prev) => !prev)}
              accessibilityRole="button"
              style={styles.disclosureButton}
            >
              <Text style={styles.disclosureText}>
                {showManualCode ? '▾ ' : '▸ '}Use a pairing code instead
              </Text>
            </Pressable>

            {showManualCode ? (
              <View style={styles.manualCard}>
                <TextInput
                  value={codeInput}
                  onChangeText={setCodeInput}
                  placeholder="Paste code from other device"
                  placeholderTextColor={COLORS.subtle}
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  accessibilityLabel="Pairing code"
                  style={styles.input}
                  onSubmitEditing={handleJoin}
                  returnKeyType="go"
                />
                <Pressable
                  onPress={handleJoin}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.primaryButton,
                    pressed && styles.primaryButtonPressed,
                  ]}
                >
                  <Text style={styles.primaryButtonText}>Connect</Text>
                </Pressable>
              </View>
            ) : null}
          </View>
        ) : null}

        {state.mode === 'invite' && state.inviteCode ? (
          <View style={styles.section}>
            <View style={styles.qrCard}>
              <QrCodeSvg value={state.inviteCode} size={220} />
            </View>

            <Pressable
              onPress={() => void handleCopyInvite()}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.secondaryButton,
                pressed && styles.buttonGhostPressed,
              ]}
            >
              <Text style={styles.purpleButtonText}>Copy pairing code</Text>
            </Pressable>

            {revealCode ? (
              <Text selectable style={styles.codeBox}>
                {state.inviteCode}
              </Text>
            ) : null}

            <Text style={styles.mutedSmall}>
              On your other device, open Pair devices and scan this QR within five minutes. Keep
              this code private.
            </Text>

            <Pressable
              onPress={() => sessionRef.current?.cancel()}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.secondaryButton,
                pressed && styles.buttonGhostPressed,
              ]}
            >
              <Text style={styles.secondaryButtonText}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}

        {state.mode === 'confirm' ? (
          <View style={styles.section}>
            <View style={styles.pinCard}>
              <Text style={styles.pinLabel}>Verification code</Text>
              <Text style={styles.pinValue} selectable>
                {state.pin}
              </Text>
              <Text style={styles.pinHint}>
                Confirm only if both devices show {state.pin}
              </Text>
            </View>

            <Pressable
              disabled={state.approvalSent}
              onPress={() => sessionRef.current?.approve()}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.primaryButton,
                state.approvalSent && styles.buttonDisabled,
                pressed && !state.approvalSent && styles.primaryButtonPressed,
              ]}
            >
              <Text style={styles.primaryButtonText}>
                {state.approvalSent ? 'Waiting for other device…' : 'Confirm match'}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => sessionRef.current?.cancel()}
              accessibilityRole="button"
              style={({ pressed }) => [
                styles.secondaryButton,
                pressed && styles.buttonGhostPressed,
              ]}
            >
              <Text style={styles.secondaryButtonText}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}

        {state.mode === 'paired' ? (
          <View style={styles.section}>
            <View style={styles.actionRow}>
              <Pressable
                onPress={() => sessionRef.current?.reconnect()}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.primaryButton,
                  pressed && styles.primaryButtonPressed,
                ]}
              >
                <Text style={styles.primaryButtonText}>Reconnect</Text>
              </Pressable>

              <Pressable
                onPress={handleUnpair}
                accessibilityRole="button"
                style={({ pressed }) => [
                  styles.dangerButton,
                  pressed && styles.dangerButtonPressed,
                ]}
              >
                <Text style={styles.dangerButtonText}>Unpair</Text>
              </Pressable>
            </View>
          </View>
        ) : null}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.paper,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 24,
    paddingTop: 20,
    paddingBottom: 14,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.line,
  },
  heading: {
    fontSize: 26,
    fontWeight: '800',
    letterSpacing: -0.8,
    color: COLORS.ink,
  },
  closeButton: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    fontSize: 18,
    fontWeight: '700',
    color: COLORS.ink,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 24,
    gap: 16,
  },
  section: {
    gap: 14,
  },
  noticeCard: {
    backgroundColor: COLORS.card,
    borderWidth: 1,
    borderColor: COLORS.line,
    borderRadius: 16,
    padding: 16,
    gap: 6,
  },
  noticeTitle: {
    fontSize: 14,
    fontWeight: '700',
    color: COLORS.ink,
  },
  noticeBody: {
    fontSize: 13,
    lineHeight: 20,
    color: COLORS.muted,
  },
  statusText: {
    fontSize: 14,
    fontWeight: '700',
    lineHeight: 20,
    color: COLORS.ink,
  },
  statusActive: {
    color: COLORS.purple,
  },
  bodyText: {
    fontSize: 15,
    lineHeight: 24,
    color: COLORS.muted,
  },
  mutedSmall: {
    fontSize: 13,
    lineHeight: 20,
    color: COLORS.muted,
  },
  actionRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  primaryButton: {
    minHeight: 46,
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: COLORS.purple,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonPressed: {
    backgroundColor: COLORS.purplePressed,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: '#ffffff',
  },
  secondaryButton: {
    minHeight: 46,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buttonGhostPressed: {
    backgroundColor: COLORS.purpleTint,
  },
  secondaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.ink,
  },
  purpleButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.purple,
  },
  dangerButton: {
    minHeight: 46,
    paddingHorizontal: 16,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: COLORS.line,
    backgroundColor: COLORS.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerButtonPressed: {
    backgroundColor: COLORS.dangerTint,
  },
  dangerButtonText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.danger,
  },
  buttonDisabled: {
    opacity: 0.45,
  },
  disclosureButton: {
    minHeight: 44,
    justifyContent: 'center',
  },
  disclosureText: {
    fontSize: 15,
    fontWeight: '700',
    color: COLORS.ink,
  },
  manualCard: {
    gap: 12,
  },
  input: {
    minHeight: 46,
    borderRadius: 12,
    backgroundColor: COLORS.inputBg,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    color: COLORS.ink,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
  scannerBox: {
    height: 260,
    borderRadius: 16,
    overflow: 'hidden',
    backgroundColor: '#101015',
  },
  qrCard: {
    alignSelf: 'center',
    backgroundColor: COLORS.card,
    padding: 16,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: COLORS.line,
  },
  codeBox: {
    backgroundColor: COLORS.inputBg,
    padding: 12,
    borderRadius: 12,
    fontSize: 12,
    color: COLORS.ink,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
  pinCard: {
    backgroundColor: COLORS.card,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: COLORS.line,
    padding: 20,
    alignItems: 'center',
    gap: 8,
  },
  pinLabel: {
    fontSize: 12,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 1,
    color: COLORS.muted,
  },
  pinValue: {
    fontSize: 32,
    fontWeight: '800',
    letterSpacing: 6,
    color: COLORS.ink,
    fontFamily: Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' }),
  },
  pinHint: {
    fontSize: 14,
    color: COLORS.muted,
    textAlign: 'center',
  },
});
