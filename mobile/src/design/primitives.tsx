import React from "react";
import {
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type ImageSourcePropType,
  type PressableProps,
  type StyleProp,
  type TextInputProps,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  FolioMark,
  MinusIcon,
  OrbitIllustration,
  PlusIcon,
  Trash2Icon,
} from "./icons";
import {
  borders,
  colors,
  fonts,
  getResponsiveDesign,
  layout,
  radii,
  shadows,
  spacing,
  typography,
} from "./tokens";

export type FolioTextVariant = keyof typeof typography;

export type FolioTextProps = TextProps & {
  variant?: FolioTextVariant;
};

/**
 * Shared text primitive implementing Folio's Manrope typography scale and responsive `h1`/`h2` clamp sizing.
 */
export function FolioText({
  variant = "body",
  style,
  children,
  ...props
}: FolioTextProps) {
  const { width, height } = useWindowDimensions();
  const responsive = getResponsiveDesign(width, height);

  const responsiveOverride: TextStyle | undefined =
    variant === "h1"
      ? {
          fontSize: responsive.h1FontSize,
          letterSpacing: responsive.h1LetterSpacing,
          lineHeight: Math.round(responsive.h1FontSize * 1.18),
        }
      : variant === "h2"
        ? {
            fontSize: responsive.h2FontSize,
            letterSpacing: responsive.h2LetterSpacing,
            lineHeight: Math.round(responsive.h2FontSize * 1.2),
          }
        : undefined;

  return (
    <Text
      style={[typography[variant], responsiveOverride, style]}
      {...props}
    >
      {children}
    </Text>
  );
}

export type FolioButtonVariant =
  | "ghost"
  | "primary"
  | "accent"
  | "danger"
  | "reader"
  | "readerOutline";

export type FolioButtonProps = Omit<PressableProps, "style" | "children"> & {
  variant?: FolioButtonVariant;
  label?: string;
  icon?: React.ReactNode;
  iconRight?: React.ReactNode;
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
};

/**
 * 1:1 button primitive matching `button`, `.primary`, `#sync`, `#unlink`, `#guide`, and reader bar controls.
 */
export function FolioButton({
  variant = "ghost",
  label,
  icon,
  iconRight,
  children,
  disabled = false,
  style,
  textStyle,
  accessibilityLabel,
  ...props
}: FolioButtonProps) {
  const { width, height } = useWindowDimensions();
  const responsive = getResponsiveDesign(width, height);

  const baseVariantStyle: ViewStyle =
    variant === "primary"
      ? {
          backgroundColor: colors.primary,
          paddingHorizontal: responsive.primaryButtonPaddingX,
        }
      : variant === "readerOutline"
        ? {
            ...borders.readerControl,
            paddingHorizontal: 10,
          }
        : variant === "reader"
          ? {
              paddingHorizontal: 6,
            }
          : {};

  const variantTextStyle: TextStyle =
    variant === "primary"
      ? {
          color: colors.white,
          fontSize: responsive.primaryButtonFontSize,
        }
      : variant === "accent"
        ? { color: colors.primary }
        : variant === "danger"
          ? { color: colors.danger }
          : variant === "readerOutline"
            ? {
                color: colors.readerControlText,
                fontSize: 13,
              }
            : variant === "reader"
              ? {
                  color: colors.white,
                }
              : { color: colors.ink };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      style={({ pressed }) => [
        styles.buttonBase,
        baseVariantStyle,
        pressed && !disabled
          ? variant === "primary"
            ? styles.buttonPrimaryPressed
            : styles.buttonGhostPressed
          : undefined,
        disabled ? styles.buttonDisabled : undefined,
        style,
      ]}
      {...props}
    >
      {icon}
      {label !== undefined ? (
        <Text
          numberOfLines={1}
          style={[typography.button, variantTextStyle, textStyle]}
        >
          {label}
        </Text>
      ) : null}
      {children}
      {iconRight}
    </Pressable>
  );
}

export type FolioHeaderProps = {
  title?: string;
  right?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
};

/**
 * Library top bar (`header`): 80px (66px on <= 500px), `#dedce4` bottom border, `FolioMark` + `Folio` wordmark.
 */
export function FolioHeader({
  title = "Folio",
  right,
  style,
}: FolioHeaderProps) {
  const { width, height } = useWindowDimensions();
  const responsive = getResponsiveDesign(width, height);

  return (
    <View
      style={[
        styles.header,
        {
          height: responsive.headerHeight,
          paddingHorizontal: responsive.headerPaddingX,
        },
        style,
      ]}
    >
      <View style={styles.brandRow}>
        <FolioMark size={layout.brandMarkSize} />
        <Text style={typography.brand}>{title}</Text>
      </View>
      {right ? <View style={styles.row}>{right}</View> : null}
    </View>
  );
}

export type FolioSectionProps = {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
};

/**
 * Library content container (`section`): `min(90%, 1160px)` centered with responsive vertical margin.
 */
export function FolioSection({ children, style }: FolioSectionProps) {
  const { width, height } = useWindowDimensions();
  const responsive = getResponsiveDesign(width, height);

  return (
    <View
      style={[
        styles.section,
        {
          width: responsive.sectionWidth,
          marginVertical: responsive.sectionVerticalMargin,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export type FolioCoverCardProps = {
  title: string;
  meta: string;
  coverSource?: ImageSourcePropType;
  onPress: () => void;
  onRemove: () => void;
  disabled?: boolean;
  style?: StyleProp<ViewStyle>;
};

/**
 * 1:1 port of `#shelf article`: 2/3 aspect cover, title, meta line, and bottom-right trash action.
 */
export function FolioCoverCard({
  title,
  meta,
  coverSource,
  onPress,
  onRemove,
  disabled = false,
  style,
}: FolioCoverCardProps) {
  return (
    <View style={[styles.card, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={title}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [
          styles.cardMainButton,
          pressed && !disabled ? styles.buttonGhostPressed : undefined,
        ]}
      >
        <View style={styles.coverFrame}>
          {coverSource ? (
            <Image
              source={coverSource}
              resizeMode="contain"
              style={styles.coverImage}
            />
          ) : null}
        </View>
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={[typography.cardTitle, styles.cardTitle]}
        >
          {title}
        </Text>
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={typography.cardMeta}
        >
          {meta}
        </Text>
      </Pressable>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${title}`}
        disabled={disabled}
        onPress={onRemove}
        hitSlop={4}
        style={({ pressed }) => [
          styles.cardRemoveButton,
          pressed && !disabled ? styles.buttonGhostPressed : undefined,
          disabled ? styles.buttonDisabled : undefined,
        ]}
      >
        <Trash2Icon size={layout.iconSize} color={colors.ink} />
      </Pressable>
    </View>
  );
}

export type FolioEmptyStateProps = {
  heading?: string;
  description?: string;
  formats?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * 1:1 port of `#empty`: centered `OrbitIllustration`, heading, copy, and format label.
 */
export function FolioEmptyState({
  heading = "Bring your own comics",
  description = "Choose Import comics to add files.\nBooks stay on this device.",
  formats = "CBZ  /  CBR  /  PDF",
  style,
}: FolioEmptyStateProps) {
  const { width, height } = useWindowDimensions();
  const responsive = getResponsiveDesign(width, height);
  const orbitWidth = Math.min(responsive.sectionWidth, layout.orbitMaxWidth);

  return (
    <View
      style={[
        styles.emptyState,
        { paddingTop: responsive.emptyPaddingTop },
        style,
      ]}
    >
      <OrbitIllustration
        width={orbitWidth}
        style={styles.emptyIllustration}
      />
      <FolioText variant="h2" style={styles.emptyHeading}>
        {heading}
      </FolioText>
      <FolioText variant="body" style={styles.emptyBody}>
        {description}
      </FolioText>
      <FolioText variant="small">{formats}</FolioText>
    </View>
  );
}

export type FolioReaderBarProps = {
  children: React.ReactNode;
  position?: "top" | "bottom";
  insetTop?: number;
  insetBottom?: number;
  insetLeft?: number;
  insetRight?: number;
  style?: StyleProp<ViewStyle>;
};

/**
 * Dark `#1d1d25` toolbar container for `#reader-heading` and `#reader footer`.
 */
export function FolioReaderBar({
  children,
  position = "top",
  insetTop = 0,
  insetBottom = 0,
  insetLeft = 0,
  insetRight = 0,
  style,
}: FolioReaderBarProps) {
  const paddingLeft = Math.max(layout.readerBarPaddingX, insetLeft);
  const paddingRight = Math.max(layout.readerBarPaddingX, insetRight);
  const paddingTop =
    position === "top"
      ? Math.max(layout.readerBarPaddingY, insetTop)
      : layout.readerFooterPaddingTop;
  const paddingBottom =
    position === "bottom"
      ? Math.max(layout.readerBarPaddingX, insetBottom)
      : layout.readerBarPaddingY;

  return (
    <View
      style={[
        styles.readerBar,
        {
          paddingTop,
          paddingBottom,
          paddingLeft,
          paddingRight,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export type FolioPagePickerProps = {
  pageLabel: string;
  panelLabel?: string;
  showPanelLabel?: boolean;
  disabled?: boolean;
  onPress: () => void;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * 1:1 port of `#reading-position`, `#page-picker`, and `#panel-count`.
 */
export function FolioPagePicker({
  pageLabel,
  panelLabel,
  showPanelLabel = false,
  disabled = false,
  onPress,
  accessibilityLabel,
  style,
}: FolioPagePickerProps) {
  return (
    <View style={[styles.readingPosition, style]}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? `${pageLabel}. Go to page`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={onPress}
        style={({ pressed }) => [
          styles.pagePickerButton,
          showPanelLabel ? styles.pagePickerWithPanel : undefined,
          pressed && !disabled ? styles.buttonGhostPressed : undefined,
          disabled ? styles.buttonDisabled : undefined,
        ]}
      >
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          style={[typography.readerTabular, styles.pageCountText]}
        >
          {pageLabel}
        </Text>
        <ChevronDownIcon
          size={layout.pagePickerChevronSize}
          color={colors.readerMutedText}
        />
      </Pressable>
      {showPanelLabel && panelLabel ? (
        <Text
          numberOfLines={1}
          style={[typography.readerPanelCount, styles.panelCountText]}
        >
          {panelLabel}
        </Text>
      ) : null}
    </View>
  );
}

export type FolioTurnControlsProps = {
  rtl?: boolean;
  prevDisabled?: boolean;
  nextDisabled?: boolean;
  onPrev: () => void;
  onNext: () => void;
  prevLabel?: string;
  nextLabel?: string;
  prevAccessibilityLabel?: string;
  nextAccessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
};

/**
 * 1:1 port of `#turn-controls` (`#d8ceff` segmented Prev/Next pill with RTL flip & compact icon-only mode).
 */
export function FolioTurnControls({
  rtl = false,
  prevDisabled = false,
  nextDisabled = false,
  onPrev,
  onNext,
  prevLabel = "Prev",
  nextLabel = "Next",
  prevAccessibilityLabel = "Previous page",
  nextAccessibilityLabel = "Next page",
  style,
}: FolioTurnControlsProps) {
  const { width, height } = useWindowDimensions();
  const { isCompactReader } = getResponsiveDesign(width, height);

  const iconSize = isCompactReader
    ? layout.turnIconSizeCompact
    : layout.iconSize;
  const buttonStyle: ViewStyle = isCompactReader
    ? styles.turnButtonCompact
    : styles.turnButtonRegular;

  return (
    <View
      style={[
        styles.turnControls,
        { flexDirection: rtl ? "row-reverse" : "row" },
        style,
      ]}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={prevAccessibilityLabel}
        accessibilityState={{ disabled: prevDisabled }}
        disabled={prevDisabled}
        onPress={onPrev}
        style={({ pressed }) => [
          styles.turnButtonBase,
          buttonStyle,
          pressed && !prevDisabled ? styles.turnButtonPressed : undefined,
        ]}
      >
        <ChevronLeftIcon
          size={iconSize}
          color={prevDisabled ? colors.turnDisabledInk : colors.turnInk}
          mirrored={rtl}
        />
        {!isCompactReader ? (
          <Text
            style={[
              typography.button,
              {
                color: prevDisabled ? colors.turnDisabledInk : colors.turnInk,
              },
            ]}
          >
            {prevLabel}
          </Text>
        ) : null}
      </Pressable>

      <View style={styles.turnDivider} />

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={nextAccessibilityLabel}
        accessibilityState={{ disabled: nextDisabled }}
        disabled={nextDisabled}
        onPress={onNext}
        style={({ pressed }) => [
          styles.turnButtonBase,
          buttonStyle,
          pressed && !nextDisabled ? styles.turnButtonPressed : undefined,
        ]}
      >
        {!isCompactReader ? (
          <Text
            style={[
              typography.button,
              {
                color: nextDisabled ? colors.turnDisabledInk : colors.turnInk,
              },
            ]}
          >
            {nextLabel}
          </Text>
        ) : null}
        <ChevronRightIcon
          size={iconSize}
          color={nextDisabled ? colors.turnDisabledInk : colors.turnInk}
          mirrored={rtl}
        />
      </Pressable>
    </View>
  );
}

export type FolioZoomControlsProps = {
  zoom?: number;
  disabled?: boolean;
  onZoomOut: () => void;
  onFit: () => void;
  onZoomIn: () => void;
  style?: StyleProp<ViewStyle>;
};

/**
 * 1:1 port of `#zoom-controls`: outlined `#484352` cluster that stacks Fit over `-`/`+` on `<= 600px`.
 */
export function FolioZoomControls({
  zoom = 1,
  disabled = false,
  onZoomOut,
  onFit,
  onZoomIn,
  style,
}: FolioZoomControlsProps) {
  const { width, height } = useWindowDimensions();
  const { isCompactReader } = getResponsiveDesign(width, height);

  const fitText = zoom === 1 ? "Fit" : `${Math.round(zoom * 100)}%`;
  const fitAccessibilityLabel =
    zoom === 1 ? "Fit to view" : `${Math.round(zoom * 100)}%. Fit to view`;

  const fitButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={fitAccessibilityLabel}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onFit}
      style={({ pressed }) => [
        styles.zoomButton,
        isCompactReader ? styles.zoomFitCompact : styles.zoomFitRegular,
        pressed && !disabled ? styles.buttonGhostPressed : undefined,
        disabled ? styles.buttonDisabled : undefined,
      ]}
    >
      <Text
        style={[
          typography.readerTabular,
          { color: colors.readerControlText },
        ]}
      >
        {fitText}
      </Text>
    </Pressable>
  );

  const minusButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Zoom out"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onZoomOut}
      style={({ pressed }) => [
        styles.zoomButton,
        isCompactReader ? styles.zoomStepCompact : styles.zoomStepRegular,
        pressed && !disabled ? styles.buttonGhostPressed : undefined,
        disabled ? styles.buttonDisabled : undefined,
      ]}
    >
      <MinusIcon size={layout.iconSize} color={colors.readerControlText} />
    </Pressable>
  );

  const plusButton = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Zoom in"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onZoomIn}
      style={({ pressed }) => [
        styles.zoomButton,
        isCompactReader ? styles.zoomStepCompact : styles.zoomStepRegular,
        pressed && !disabled ? styles.buttonGhostPressed : undefined,
        disabled ? styles.buttonDisabled : undefined,
      ]}
    >
      <PlusIcon size={layout.iconSize} color={colors.readerControlText} />
    </Pressable>
  );

  if (isCompactReader) {
    return (
      <View style={[styles.zoomControlsCompact, style]}>
        {fitButton}
        <View style={styles.zoomStepRowCompact}>
          {minusButton}
          {plusButton}
        </View>
      </View>
    );
  }

  return (
    <View style={[styles.zoomControlsRegular, style]}>
      {minusButton}
      {fitButton}
      {plusButton}
    </View>
  );
}

export type FolioDialogProps = {
  visible: boolean;
  onClose: () => void;
  title?: string;
  showCloseButton?: boolean;
  closeAccessibilityLabel?: string;
  children: React.ReactNode;
  scrollable?: boolean;
  cardStyle?: StyleProp<ViewStyle>;
};

/**
 * 1:1 port of `dialog` and `dialog::backdrop` (`#15122699`, `border-radius: 20px`, `padding: 28px`, `min(90%, 440px)`).
 */
export function FolioDialog({
  visible,
  onClose,
  title,
  showCloseButton = false,
  closeAccessibilityLabel = "Close",
  children,
  scrollable = true,
  cardStyle,
}: FolioDialogProps) {
  const { width, height } = useWindowDimensions();
  const responsive = getResponsiveDesign(width, height);

  const content = (
    <>
      {title || showCloseButton ? (
        <View style={styles.dialogHeader}>
          {title ? (
            <FolioText variant="h2" style={styles.dialogTitle}>
              {title}
            </FolioText>
          ) : (
            <View />
          )}
          {showCloseButton ? (
            <FolioButton
              variant="ghost"
              accessibilityLabel={closeAccessibilityLabel}
              onPress={onClose}
              icon={<CloseIcon size={layout.iconSize} color={colors.ink} />}
            />
          ) : null}
        </View>
      ) : null}
      {children}
    </>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <View style={styles.dialogBackdrop}>
        <Pressable
          accessibilityLabel={closeAccessibilityLabel}
          style={StyleSheet.absoluteFill}
          onPress={onClose}
        />
        <View
          style={[
            styles.dialogCard,
            {
              width: responsive.dialogWidth,
              maxHeight: responsive.dialogMaxHeight,
            },
            cardStyle,
          ]}
        >
          {scrollable ? (
            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              {content}
            </ScrollView>
          ) : (
            content
          )}
        </View>
      </View>
    </Modal>
  );
}

export type FolioInputVariant = "jump" | "code";

export type FolioInputProps = TextInputProps & {
  variant?: FolioInputVariant;
};

/**
 * Styled input primitive matching `#jump` (`64x44`, `#eeecf4`, radius `6`) and `#code` (`100%`, padding `10`).
 */
export function FolioInput({
  variant = "code",
  style,
  placeholderTextColor = colors.textMuted,
  ...props
}: FolioInputProps) {
  return (
    <TextInput
      placeholderTextColor={placeholderTextColor}
      style={[
        styles.inputBase,
        variant === "jump" ? styles.inputJump : styles.inputCode,
        style,
      ]}
      {...props}
    />
  );
}

export type FolioNoticeProps = {
  visible: boolean;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  bottomOffset?: number;
  style?: StyleProp<ViewStyle>;
};

/**
 * 1:1 port of `#notice`: dark `#242238` floating pill toast with optional action button.
 */
export function FolioNotice({
  visible,
  message,
  actionLabel = "Cancel",
  onAction,
  bottomOffset,
  style,
}: FolioNoticeProps) {
  const { height } = useWindowDimensions();
  if (!visible || !message) return null;

  return (
    <View
      pointerEvents="box-none"
      style={[
        styles.noticeWrapper,
        { bottom: bottomOffset ?? Math.round(height * 0.12) },
      ]}
    >
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        style={[styles.noticeCard, style]}
      >
        <Text style={[typography.notice, styles.noticeText]}>{message}</Text>
        {onAction ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={actionLabel}
            onPress={onAction}
            style={({ pressed }) => [
              styles.noticeAction,
              pressed ? styles.buttonGhostPressed : undefined,
            ]}
          >
            <Text style={[typography.button, { color: colors.white }]}>
              {actionLabel}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    backgroundColor: colors.background,
    ...borders.header,
  },
  section: {
    alignSelf: "center",
  },
  buttonBase: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    minWidth: layout.minTouchTarget,
    minHeight: layout.minTouchTarget,
    borderRadius: radii.control,
  },
  buttonGhostPressed: {
    backgroundColor: colors.hoverTint,
  },
  buttonPrimaryPressed: {
    backgroundColor: colors.primaryPressed,
  },
  buttonDisabled: {
    opacity: 0.35,
  },
  card: {
    minWidth: 0,
    position: "relative",
  },
  cardMainButton: {
    width: "100%",
    borderRadius: radii.cover,
  },
  coverFrame: {
    width: "100%",
    aspectRatio: layout.coverAspectRatio,
    backgroundColor: colors.coverBg,
    borderRadius: radii.cover,
    overflow: "hidden",
    ...shadows.cover,
  },
  coverImage: {
    width: "100%",
    height: "100%",
  },
  cardTitle: {
    marginTop: 10,
    marginRight: 32,
    marginBottom: 4,
  },
  cardRemoveButton: {
    position: "absolute",
    right: -10,
    bottom: 12,
    minWidth: layout.minTouchTarget,
    minHeight: layout.minTouchTarget,
    borderRadius: radii.control,
    alignItems: "center",
    justifyContent: "center",
  },
  emptyState: {
    alignItems: "center",
    paddingBottom: 42,
  },
  emptyIllustration: {
    marginBottom: 23,
  },
  emptyHeading: {
    textAlign: "center",
  },
  emptyBody: {
    textAlign: "center",
    marginTop: 12,
    marginBottom: 22,
  },
  readerBar: {
    backgroundColor: colors.readerBar,
  },
  readingPosition: {
    flexDirection: "column",
    alignItems: "flex-start",
    minWidth: 0,
  },
  pagePickerButton: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    maxWidth: "100%",
    minWidth: layout.minTouchTarget,
    minHeight: layout.minTouchTarget,
    paddingHorizontal: 4,
    gap: 4,
    borderRadius: radii.control,
  },
  pagePickerWithPanel: {
    paddingBottom: 14,
  },
  pageCountText: {
    flexShrink: 1,
  },
  panelCountText: {
    marginTop: -17,
    marginLeft: 4,
  },
  turnControls: {
    backgroundColor: colors.turnBg,
    borderRadius: radii.turn,
    overflow: "hidden",
    alignItems: "center",
  },
  turnButtonBase: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 6,
  },
  turnButtonRegular: {
    width: layout.turnButtonWidth,
    minHeight: layout.turnButtonMinHeight,
  },
  turnButtonCompact: {
    flex: 1,
    minHeight: layout.turnButtonMinHeightCompact,
  },
  turnButtonPressed: {
    backgroundColor: colors.turnBgPressed,
  },
  turnDivider: {
    width: 1,
    alignSelf: "stretch",
    backgroundColor: colors.turnDivider,
  },
  zoomControlsRegular: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: radii.control,
    overflow: "hidden",
    ...borders.readerControl,
  },
  zoomControlsCompact: {
    flexDirection: "column",
    alignSelf: "flex-end",
    borderRadius: radii.control,
    overflow: "hidden",
    ...borders.readerControl,
  },
  zoomStepRowCompact: {
    flexDirection: "row",
  },
  zoomButton: {
    alignItems: "center",
    justifyContent: "center",
    minWidth: layout.minTouchTarget,
    minHeight: layout.minTouchTarget,
  },
  zoomStepRegular: {
    borderRadius: radii.control,
  },
  zoomStepCompact: {
    width: layout.zoomButtonSizeCompact,
    height: layout.zoomButtonSizeCompact,
  },
  zoomFitRegular: {
    minWidth: layout.zoomFitMinWidth,
    paddingHorizontal: 8,
    borderRadius: radii.control,
  },
  zoomFitCompact: {
    width: layout.zoomButtonSizeCompact * 2,
    minHeight: layout.zoomButtonSizeCompact,
    borderBottomWidth: 1,
    borderBottomColor: colors.readerControlBorder,
  },
  dialogBackdrop: {
    flex: 1,
    backgroundColor: colors.backdrop,
    alignItems: "center",
    justifyContent: "center",
  },
  dialogCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.dialog,
    padding: layout.dialogPadding,
    ...shadows.dialog,
  },
  dialogHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  dialogTitle: {
    flex: 1,
  },
  inputBase: {
    fontFamily: fonts.faces[500],
    fontSize: 16,
    color: colors.ink,
    backgroundColor: colors.inputBg,
    minHeight: layout.minTouchTarget,
  },
  inputJump: {
    width: layout.jumpInputWidth,
    padding: 4,
    textAlign: "center",
    borderRadius: radii.input,
  },
  inputCode: {
    width: "100%",
    padding: 10,
    borderRadius: radii.control,
  },
  noticeWrapper: {
    position: "absolute",
    left: 0,
    right: 0,
    alignItems: "center",
    paddingHorizontal: "5%",
  },
  noticeCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    maxWidth: "100%",
    backgroundColor: colors.noticeBg,
    borderRadius: radii.control,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    ...shadows.notice,
  },
  noticeText: {
    flexShrink: 1,
  },
  noticeAction: {
    minWidth: layout.minTouchTarget,
    minHeight: layout.minTouchTarget,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.control,
    alignItems: "center",
    justifyContent: "center",
  },
});
