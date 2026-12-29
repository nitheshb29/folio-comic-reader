import React, { useMemo, useState } from 'react';
import {
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, {
  Circle,
  Defs,
  G,
  Path,
  Pattern,
  Rect,
} from 'react-native-svg';
import type { Book } from '../types';

export type LibraryNotice = {
  message: string;
  onCancel?: () => void;
};

export type LibraryProps = {
  books: Book[];
  onOpen: (book: Book) => void;
  onRemove: (book: Book) => void;
  onImport: () => void;
  onPair: () => void;
  paired?: boolean;
  connectionStatus?: string;
  progressStatus?: string;
  offlineStatus?: string;
  buildLabel?: string;
  notice?: LibraryNotice | null;
};

type DialogState =
  | { kind: 'help' }
  | { kind: 'remove'; book: Book }
  | { kind: 'menu'; book: Book }
  | null;

const COLORS = {
  bg: '#faf9f6',
  surface: '#ffffff',
  coverBg: '#ebe8ef',
  border: '#dedce4',
  ink: '#201d39',
  muted: '#605e70',
  meta: '#626074',
  subtle: '#68667a',
  primary: '#4937db',
  primaryPressed: '#3828b9',
  hover: 'rgba(136, 131, 188, 0.13)',
  backdrop: 'rgba(21, 18, 38, 0.6)',
  noticeBg: '#242238',
  shadow: '#241b40',
  danger: '#a32434',
} as const;

const SPARK_PATH =
  'M0 -13 Q1 -1 10 0Q1 1 0 13Q-1 1 -10 0Q-1 -1 0 -13';

function clamp(min: number, value: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function getBookFormat(book: Book): string | null {
  if (
    'format' in book &&
    typeof (book as { format?: unknown }).format === 'string'
  ) {
    const format = (book as { format: string }).format.trim();
    return format.length > 0 ? format : null;
  }
  return null;
}

function formatBookMeta(book: Book): string {
  const total = Math.max(0, Math.trunc(book.pageCount));
  const current =
    total > 0 ? clamp(0, Math.trunc(book.page), total - 1) + 1 : 0;
  const format = getBookFormat(book);
  return format
    ? `${format} \u00B7 ${current} / ${total}`
    : `Page ${current} / ${total}`;
}

function FolioMark({ size = 34 }: { size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 64 64">
      <Rect width={64} height={64} rx={14} fill="#4234d6" />
      <Path
        fill="#ffffff"
        d="M14 13h19l-8 38H14zm23 0h14v12H34zm-4 16h18v9H31zm-3 13h21v9H28z"
      />
    </Svg>
  );
}

function OrbitIllustration({ width }: { width: number }) {
  const height = Math.round((width * 216) / 440);
  return (
    <Svg width={width} height={height} viewBox="0 0 440 216">
      <Defs>
        <Pattern
          id="dots"
          width={5}
          height={5}
          patternUnits="userSpaceOnUse"
        >
          <Circle cx={2} cy={2} r={1} fill="#262142" />
        </Pattern>
      </Defs>
      <G
        stroke="#201d39"
        strokeWidth={3}
        strokeLinejoin="round"
        fill="#ffffff"
      >
        <Path fill="#c6c0ff" d="M38 42H169L136 180H15z" />
        <Path fill="url(#dots)" d="M18 169l122-86-11 87z" />
        <Path fill="#201d39" d="M181 42h129l-32 138H148z" />
        <Path fill="#ffbd49" d="M322 42h105l-24 138H290z" />
        <Path
          fill="url(#dots)"
          stroke="none"
          d="M324 45h100l-10 57-118 70z"
        />
        <Circle cx={84} cy={97} r={26} fill="#ffbd49" />
        <Path
          fill="#ffffff"
          d="M58 96C-8 147 167 81 107 86c41-18 35 4-15 21s-78 14-34-11Z"
        />
        <Path
          fill="#ffffff"
          d="M317 136l65-62-42 61 40-19-73 50 31-37Z"
        />
        <G translateX={217} translateY={103} rotation={-13}>
          <Path
            fill="#6556ff"
            d="M-82 -55l77 11 84-9v111L2 72l-84-16Z"
          />
          <Path
            fill="#ffffff"
            d="M-77 -61q55-4 76 16 30-19 74-16V51Q20 50 0 65q-19-15-77-15Z"
          />
          <Path fill="#ffffff" d="M0-44v109" />
          <Path
            fill="#695cff"
            d="M-68-50l58 10v49L-68 0zm77 11 55-11v37L9-4z"
          />
          <Path
            fill="#ffbd49"
            d="M-49-3l11-31 16 35zM10 5l54-8v43l-54 9Z"
          />
          <Path
            fill="url(#dots)"
            d="M-68 10l21 4v26l-21-3zm29 5 29 5v28l-29-8z"
          />
          <Circle cx={41} cy={19} r={12} fill="#ffffff" />
          <Path d="M25-20l13-14 14 8" fill="none" />
        </G>
        <G translateX={149} translateY={21}>
          <Path d={SPARK_PATH} fill="#ffbd49" />
        </G>
        <G translateX={297} translateY={193}>
          <Path d={SPARK_PATH} fill="#6556ff" />
        </G>
        <G translateX={385} translateY={63}>
          <Path d={SPARK_PATH} fill="#ffffff" />
        </G>
        <Path
          fill="none"
          d="M89 141l37-14m-33 29 32-17m174-86 15-23m-7 32 28-16"
        />
      </G>
    </Svg>
  );
}

function PlusIcon({ color = '#ffffff', size = 21 }: { color?: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M5 12h14M12 5v14"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function CircleHelpIcon({ color = COLORS.ink, size = 21 }: { color?: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Circle
        cx={12}
        cy={12}
        r={10}
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3M12 17h.01"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function TrashIcon({ color = COLORS.ink, size = 21 }: { color?: string; size?: number }) {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M3 6h18M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2M10 11v6M14 11v6"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

export function Library({
  books,
  onOpen,
  onRemove,
  onImport,
  onPair,
  paired = false,
  connectionStatus,
  progressStatus,
  offlineStatus,
  buildLabel,
  notice,
}: LibraryProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [dialog, setDialog] = useState<DialogState>(null);
  const [failedCovers, setFailedCovers] = useState<Record<string, true>>({});

  const isCompactWidth = width <= 500;
  const safeSide = Math.max(insets.left, insets.right);
  const horizontalPadding = Math.max(
    width * 0.05,
    (width - 1160) / 2,
    safeSide + 16,
  );
  const contentWidth = Math.max(240, width - horizontalPadding * 2);
  const headerHeight = isCompactWidth ? 66 : 80;
  const sectionTopMargin = clamp(32, height * 0.06, 70);
  const h1Size = clamp(28, width * 0.05, 44);
  const h2Size = clamp(24, width * 0.04, 32);
  const emptyPadTop = clamp(30, height * 0.08, 94);
  const orbitWidth = Math.min(contentWidth, 410);

  const columnGap = isCompactWidth ? 16 : 22;
  const minCardWidth = Math.min(160, contentWidth * 0.43);
  const columns = Math.max(
    2,
    Math.floor((contentWidth + columnGap) / (minCardWidth + columnGap)),
  );
  const cardWidth = Math.floor(
    (contentWidth - columnGap * (columns - 1)) / columns,
  );

  const sortedBooks = useMemo(
    () => [...books].sort((a, b) => b.updatedAt - a.updatedAt),
    [books],
  );

  const closeDialog = () => setDialog(null);

  return (
    <View style={styles.root}>
      <View
        style={[
          styles.header,
          {
            paddingTop: insets.top,
            minHeight: headerHeight + insets.top,
            paddingHorizontal: horizontalPadding,
          },
        ]}
      >
        <View style={styles.brand}>
          <FolioMark size={34} />
          <Text style={styles.brandText}>Folio</Text>
        </View>

        <View style={styles.headerActions}>
          <Pressable
            onPress={onPair}
            accessibilityRole="button"
            accessibilityLabel={paired ? 'Device sync' : 'Pair devices'}
            style={({ pressed }) => [
              styles.iconButton,
              styles.pairButton,
              pressed && styles.buttonPressed,
            ]}
          >
            <Text style={styles.pairButtonText}>
              {paired ? 'Device sync' : 'Pair devices'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => setDialog({ kind: 'help' })}
            accessibilityRole="button"
            accessibilityLabel="Offline reading help"
            style={({ pressed }) => [
              styles.iconButton,
              pressed && styles.buttonPressed,
            ]}
          >
            <CircleHelpIcon />
          </Pressable>
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={{
          paddingHorizontal: horizontalPadding,
          paddingTop: sectionTopMargin,
          paddingBottom: Math.max(insets.bottom + 24, 42),
        }}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.sectionHeader}>
          <Text
            accessibilityRole="header"
            style={[
              styles.h1,
              {
                fontSize: h1Size,
                letterSpacing: -0.055 * h1Size,
              },
            ]}
          >
            My library
          </Text>

          <Pressable
            onPress={onImport}
            accessibilityRole="button"
            accessibilityLabel="Import comics"
            style={({ pressed }) => [
              styles.primaryButton,
              isCompactWidth && styles.primaryButtonCompact,
              pressed && styles.primaryButtonPressed,
            ]}
          >
            <PlusIcon size={isCompactWidth ? 19 : 21} />
            <Text
              style={[
                styles.primaryButtonText,
                isCompactWidth && styles.primaryButtonTextCompact,
              ]}
            >
              Import comics
            </Text>
          </Pressable>
        </View>

        {connectionStatus ? (
          <Text style={styles.connectionText}>{connectionStatus}</Text>
        ) : null}

        {sortedBooks.length === 0 ? (
          <View style={[styles.empty, { paddingTop: emptyPadTop }]}>
            <View style={styles.orbitWrap}>
              <OrbitIllustration width={orbitWidth} />
            </View>
            <Text
              style={[
                styles.h2,
                styles.emptyHeading,
                {
                  fontSize: h2Size,
                  letterSpacing: -0.055 * h2Size,
                },
              ]}
            >
              Bring your own comics
            </Text>
            <Text style={styles.emptyBody}>
              Drop files here or choose{' '}
              <Text style={styles.emptyBold}>Import comics</Text>.{'\n'}
              Books stay on this device.
            </Text>
            <Text style={styles.formats}>CBZ {'  /  '} CBR {'  /  '} PDF</Text>
          </View>
        ) : (
          <View style={[styles.shelf, { columnGap, rowGap: 30 }]}>
            {sortedBooks.map((book) => {
              const subtitle = formatBookMeta(book);
              const showFallbackCover =
                !book.coverUri || failedCovers[book.id] === true;

              return (
                <View
                  key={book.id}
                  style={[styles.card, { width: cardWidth }]}
                >
                  <Pressable
                    onPress={() => onOpen(book)}
                    onLongPress={() => setDialog({ kind: 'menu', book })}
                    delayLongPress={320}
                    accessibilityRole="button"
                    accessibilityLabel={`${book.title}, ${subtitle}`}
                    accessibilityHint="Opens comic. Long press for options."
                    style={({ pressed }) => [
                      styles.cardOpenButton,
                      pressed && styles.cardPressed,
                    ]}
                  >
                    <View style={styles.coverShadow}>
                      <View style={styles.coverFrame}>
                        {showFallbackCover ? (
                          <View style={styles.coverFallback}>
                            <FolioMark size={38} />
                          </View>
                        ) : (
                          <Image
                            source={{ uri: book.coverUri }}
                            resizeMode="contain"
                            style={styles.coverImage}
                            onError={() =>
                              setFailedCovers((prev) =>
                                prev[book.id]
                                  ? prev
                                  : { ...prev, [book.id]: true },
                              )
                            }
                          />
                        )}
                      </View>
                    </View>

                    <Text numberOfLines={1} style={styles.bookTitle}>
                      {book.title}
                    </Text>
                    <Text numberOfLines={1} style={styles.bookMeta}>
                      {subtitle}
                    </Text>
                  </Pressable>

                  <Pressable
                    onPress={() => setDialog({ kind: 'remove', book })}
                    hitSlop={4}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${book.title}`}
                    style={({ pressed }) => [
                      styles.iconButton,
                      styles.removeButton,
                      pressed && styles.buttonPressed,
                    ]}
                  >
                    <TrashIcon />
                  </Pressable>
                </View>
              );
            })}
          </View>
        )}

        {(progressStatus || offlineStatus || buildLabel) && (
          <View style={styles.footerInfo}>
            {progressStatus ? (
              <Text style={styles.footerBody}>{progressStatus}</Text>
            ) : null}
            {offlineStatus ? (
              <Text style={styles.offlineText}>{offlineStatus}</Text>
            ) : null}
            {buildLabel ? (
              <Text style={styles.buildText}>{buildLabel}</Text>
            ) : null}
          </View>
        )}
      </ScrollView>

      {notice?.message ? (
        <View
          accessibilityLiveRegion="polite"
          style={[
            styles.notice,
            {
              bottom: Math.max(insets.bottom + 16, height * 0.12),
              maxWidth: width * 0.9,
            },
          ]}
        >
          <Text style={styles.noticeText}>{notice.message}</Text>
          {notice.onCancel ? (
            <Pressable
              onPress={notice.onCancel}
              accessibilityRole="button"
              accessibilityLabel="Cancel"
              style={({ pressed }) => [
                styles.noticeCancel,
                pressed && styles.noticeCancelPressed,
              ]}
            >
              <Text style={styles.noticeCancelText}>Cancel</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      <Modal
        visible={dialog !== null}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={closeDialog}
      >
        <View style={styles.modalRoot}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={closeDialog}
            accessibilityLabel="Close dialog"
          />

          {dialog?.kind === 'help' ? (
            <View
              accessibilityViewIsModal
              style={[styles.dialog, { width: Math.min(width * 0.9, 440) }]}
            >
              <Text
                style={[
                  styles.h2,
                  {
                    fontSize: clamp(22, width * 0.04, 28),
                    letterSpacing: -0.055 * clamp(22, width * 0.04, 28),
                  },
                ]}
              >
                Reading offline
              </Text>
              <Text style={styles.dialogBody}>
                Books you import stay stored on this device for offline reading.
                Keep your original comic files backed up in case you delete the
                app. Use Pair devices for direct file transfer and encrypted
                progress sync.
              </Text>
              <View style={styles.dialogActionsSingle}>
                <Pressable
                  onPress={closeDialog}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.primaryButton,
                    pressed && styles.primaryButtonPressed,
                  ]}
                >
                  <Text style={styles.primaryButtonText}>Got it</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {dialog?.kind === 'remove' ? (
            <View
              accessibilityViewIsModal
              style={[styles.dialog, { width: Math.min(width * 0.9, 440) }]}
            >
              <Text
                style={[
                  styles.h2,
                  {
                    fontSize: clamp(22, width * 0.04, 28),
                    letterSpacing: -0.055 * clamp(22, width * 0.04, 28),
                  },
                ]}
              >
                Remove book?
              </Text>
              <Text style={styles.dialogBody}>
                {dialog.book.title} and its local progress will be removed from
                this device.
              </Text>
              <View style={styles.dialogActions}>
                <Pressable
                  onPress={closeDialog}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.secondaryButton,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  <Text style={styles.secondaryButtonText}>Cancel</Text>
                </Pressable>
                <Pressable
                  onPress={() => {
                    const target = dialog.book;
                    closeDialog();
                    onRemove(target);
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.primaryButton,
                    pressed && styles.primaryButtonPressed,
                  ]}
                >
                  <Text style={styles.primaryButtonText}>Remove</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          {dialog?.kind === 'menu' ? (
            <View
              accessibilityViewIsModal
              style={[styles.dialog, { width: Math.min(width * 0.9, 440) }]}
            >
              <Text
                numberOfLines={2}
                style={[
                  styles.h2,
                  {
                    fontSize: 22,
                    letterSpacing: -0.055 * 22,
                  },
                ]}
              >
                {dialog.book.title}
              </Text>
              <Text style={styles.menuMeta}>
                {formatBookMeta(dialog.book)}
              </Text>

              <View style={styles.menuList}>
                <Pressable
                  onPress={() => {
                    const target = dialog.book;
                    closeDialog();
                    onOpen(target);
                  }}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.menuItem,
                    styles.menuItemPrimary,
                    pressed && styles.primaryButtonPressed,
                  ]}
                >
                  <Text style={styles.primaryButtonText}>Open comic</Text>
                </Pressable>

                <Pressable
                  onPress={() =>
                    setDialog({ kind: 'remove', book: dialog.book })
                  }
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.menuItem,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  <Text style={styles.menuItemDangerText}>Remove book</Text>
                </Pressable>

                <Pressable
                  onPress={closeDialog}
                  accessibilityRole="button"
                  style={({ pressed }) => [
                    styles.menuItem,
                    pressed && styles.buttonPressed,
                  ]}
                >
                  <Text style={styles.secondaryButtonText}>Cancel</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    backgroundColor: COLORS.bg,
  },
  brand: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  brandText: {
    fontFamily: 'Manrope_800ExtraBold',
    fontSize: 27,
    letterSpacing: -1.4,
    color: COLORS.ink,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  iconButton: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pairButton: {
    paddingHorizontal: 10,
  },
  pairButtonText: {
    fontFamily: 'Manrope_700Bold',
    fontSize: 15,
    color: COLORS.primary,
  },
  buttonPressed: {
    backgroundColor: COLORS.hover,
  },
  scroll: {
    flex: 1,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  h1: {
    flexShrink: 1,
    fontFamily: 'Manrope_800ExtraBold',
    color: COLORS.ink,
  },
  h2: {
    fontFamily: 'Manrope_800ExtraBold',
    color: COLORS.ink,
  },
  primaryButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: COLORS.primary,
  },
  primaryButtonCompact: {
    paddingHorizontal: 12,
  },
  primaryButtonPressed: {
    backgroundColor: COLORS.primaryPressed,
  },
  primaryButtonText: {
    fontFamily: 'Manrope_700Bold',
    fontSize: 15,
    color: '#ffffff',
  },
  primaryButtonTextCompact: {
    fontSize: 14,
  },
  secondaryButton: {
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryButtonText: {
    fontFamily: 'Manrope_700Bold',
    fontSize: 15,
    color: COLORS.ink,
  },
  connectionText: {
    fontFamily: 'Manrope_500Medium',
    fontSize: 14,
    color: COLORS.primary,
    marginTop: 12,
  },
  empty: {
    alignItems: 'center',
    paddingBottom: 42,
  },
  orbitWrap: {
    marginBottom: 23,
  },
  emptyHeading: {
    textAlign: 'center',
  },
  emptyBody: {
    fontFamily: 'Manrope_500Medium',
    fontSize: 16,
    lineHeight: 26,
    color: COLORS.muted,
    textAlign: 'center',
    marginTop: 12,
    marginBottom: 22,
  },
  emptyBold: {
    fontFamily: 'Manrope_700Bold',
    color: COLORS.ink,
  },
  formats: {
    fontFamily: 'Manrope_800ExtraBold',
    fontSize: 13,
    letterSpacing: 0.78,
    color: COLORS.subtle,
    textAlign: 'center',
  },
  shelf: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: 36,
  },
  card: {
    position: 'relative',
  },
  cardOpenButton: {
    width: '100%',
    borderRadius: 5,
  },
  cardPressed: {
    opacity: 0.86,
  },
  coverShadow: {
    width: '100%',
    aspectRatio: 2 / 3,
    borderRadius: 5,
    backgroundColor: COLORS.coverBg,
    shadowColor: COLORS.shadow,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.1,
    shadowRadius: 12,
    elevation: 3,
  },
  coverFrame: {
    flex: 1,
    borderRadius: 5,
    overflow: 'hidden',
    backgroundColor: COLORS.coverBg,
  },
  coverImage: {
    width: '100%',
    height: '100%',
  },
  coverFallback: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    opacity: 0.35,
  },
  bookTitle: {
    fontFamily: 'Manrope_700Bold',
    fontSize: 16,
    color: COLORS.ink,
    marginTop: 10,
    marginRight: 36,
    marginBottom: 4,
  },
  bookMeta: {
    fontFamily: 'Manrope_500Medium',
    fontSize: 13,
    color: COLORS.meta,
    marginRight: 36,
  },
  removeButton: {
    position: 'absolute',
    right: -10,
    bottom: 12,
  },
  footerInfo: {
    marginTop: 28,
    gap: 6,
  },
  footerBody: {
    fontFamily: 'Manrope_500Medium',
    fontSize: 14,
    color: COLORS.muted,
  },
  offlineText: {
    fontFamily: 'Manrope_500Medium',
    fontSize: 13,
    color: COLORS.subtle,
  },
  buildText: {
    fontFamily: 'Manrope_800ExtraBold',
    fontSize: 13,
    letterSpacing: 0.78,
    color: COLORS.subtle,
  },
  notice: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: COLORS.noticeBg,
    paddingVertical: 12,
    paddingHorizontal: 18,
    borderRadius: 12,
  },
  noticeText: {
    fontFamily: 'Manrope_500Medium',
    fontSize: 15,
    color: '#ffffff',
    flexShrink: 1,
  },
  noticeCancel: {
    minHeight: 32,
    paddingHorizontal: 8,
    borderRadius: 8,
    justifyContent: 'center',
  },
  noticeCancelPressed: {
    backgroundColor: 'rgba(255, 255, 255, 0.14)',
  },
  noticeCancelText: {
    fontFamily: 'Manrope_700Bold',
    fontSize: 15,
    color: '#ffffff',
  },
  modalRoot: {
    flex: 1,
    backgroundColor: COLORS.backdrop,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 20,
  },
  dialog: {
    backgroundColor: COLORS.surface,
    borderRadius: 20,
    padding: 28,
    shadowColor: '#151226',
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.2,
    shadowRadius: 24,
    elevation: 8,
  },
  dialogBody: {
    fontFamily: 'Manrope_500Medium',
    fontSize: 16,
    lineHeight: 26,
    color: COLORS.muted,
    marginTop: 12,
    marginBottom: 22,
  },
  dialogActions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  dialogActionsSingle: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  menuMeta: {
    fontFamily: 'Manrope_500Medium',
    fontSize: 14,
    color: COLORS.meta,
    marginTop: 6,
    marginBottom: 18,
  },
  menuList: {
    gap: 8,
  },
  menuItem: {
    minHeight: 44,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  menuItemPrimary: {
    backgroundColor: COLORS.primary,
  },
  menuItemDangerText: {
    fontFamily: 'Manrope_700Bold',
    fontSize: 15,
    color: COLORS.danger,
  },
});

export default Library;
