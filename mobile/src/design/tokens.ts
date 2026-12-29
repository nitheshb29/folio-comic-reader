import type { TextStyle, ViewStyle } from "react-native";

/**
 * 1:1 color palette extracted from Folio `index.html`, `src/style.css`,
 * `public/mark.svg`, and `public/orbit.svg`.
 */
export const colors = {
  // Light library surface & ink
  background: "#faf9f6",
  surface: "#ffffff",
  ink: "#201d39",
  textPrimary: "#201d39",
  textSecondary: "#605e70",
  textMuted: "#68667a",
  textMeta: "#626074",
  border: "#dedce4",
  coverBg: "#ebe8ef",
  coverShadow: "#241b401a",
  inputBg: "#eeecf4",
  hoverTint: "#8883bc22",
  backdrop: "#15122699",

  // Brand, interactive accents & semantic colors
  primary: "#4937db",
  primaryPressed: "#3828b9",
  brandMark: "#4234d6",
  danger: "#a32434",
  white: "#ffffff",

  // Dark reader surface & controls
  readerBg: "#101015",
  readerBar: "#1d1d25",
  readerTitle: "#c9c4d4",
  readerControlText: "#d6d0e2",
  readerControlBorder: "#484352",
  readerMutedText: "#bcb5cb",
  turnBg: "#d8ceff",
  turnBgPressed: "#eee8ff",
  turnInk: "#241b37",
  turnDivider: "#241b3726",
  turnDisabledInk: "#776d8d",
  readerFocusRing: "#c8bfff",
  turnFocusRing: "#473575",

  // Notice toast
  noticeBg: "#242238",
  noticeInk: "#ffffff",

  // Orbit empty-state illustration palette
  orbitPurple: "#6556ff",
  orbitPurpleLight: "#695cff",
  orbitLavender: "#c6c0ff",
  orbitAmber: "#ffbd49",
  orbitDot: "#262142",
  orbitStroke: "#201d39",
} as const;

export type FolioColorName = keyof typeof colors;

/**
 * Manrope font configuration.
 * Compatible with Expo SDK 58 multi-face `useFonts([{ fontFamily: "Manrope", fontDefinitions }])`
 * or a variable Manrope font registered as `"Manrope"`.
 */
export const fonts = {
  family: "Manrope",
  variableFamily: "Manrope Variable",
  faces: {
    400: "Manrope_400Regular",
    500: "Manrope_500Medium",
    600: "Manrope_600SemiBold",
    700: "Manrope_700Bold",
    800: "Manrope_800ExtraBold",
  },
} as const;

export const radii = {
  cover: 5,
  input: 6,
  control: 12,
  turn: 14,
  dialog: 20,
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 18,
  xl: 22,
  xxl: 28,
  sectionGap: 36,
} as const;

export const layout = {
  minTouchTarget: 44,
  iconSize: 21,
  turnIconSizeCompact: 24,
  pagePickerChevronSize: 14,
  brandMarkSize: 34,
  headerHeight: 80,
  headerHeightCompact: 66,
  sectionMaxWidth: 1160,
  sectionWidthRatio: 0.9,
  shelfMinCardWidth: 160,
  shelfMinCardRatio: 0.43,
  shelfRowGap: 30,
  shelfColumnGap: 22,
  shelfColumnGapCompact: 16,
  shelfMarginTop: 36,
  coverAspectRatio: 2 / 3,
  readerBarPaddingY: 6,
  readerBarPaddingX: 8,
  readerFooterPaddingTop: 8,
  readerFooterMaxWidth: 720,
  turnButtonWidth: 92,
  turnButtonMinHeight: 54,
  turnButtonMinHeightCompact: 60,
  zoomFitMinWidth: 48,
  zoomButtonSizeCompact: 44,
  dialogMaxWidth: 440,
  dialogWidthRatio: 0.9,
  dialogPadding: 28,
  orbitAspectRatio: 440 / 216,
  orbitMaxWidth: 410,
  qrMaxWidth: 300,
  jumpInputWidth: 64,
  compactLibraryBreakpoint: 500,
  compactReaderBreakpoint: 600,
} as const;

export const shadows = {
  cover: {
    shadowColor: "#241b40",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.1,
    shadowRadius: 12,
    elevation: 4,
  } satisfies ViewStyle,
  dialog: {
    shadowColor: "#151226",
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.24,
    shadowRadius: 24,
    elevation: 12,
  } satisfies ViewStyle,
  notice: {
    shadowColor: "#151226",
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
    elevation: 6,
  } satisfies ViewStyle,
} as const;

export const borders = {
  header: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  } satisfies ViewStyle,
  readerControl: {
    borderWidth: 1,
    borderColor: colors.readerControlBorder,
  } satisfies ViewStyle,
  turnDivider: {
    width: 1,
    backgroundColor: colors.turnDivider,
  } satisfies ViewStyle,
} as const;

export function responsiveClamp(
  viewportDimension: number,
  minPx: number,
  ratio: number,
  maxPx: number,
): number {
  return Math.max(minPx, Math.min(maxPx, viewportDimension * ratio));
}

export type ResponsiveDesign = {
  isCompactLibrary: boolean;
  isCompactReader: boolean;
  headerHeight: number;
  headerPaddingX: number;
  sectionWidth: number;
  sectionVerticalMargin: number;
  h1FontSize: number;
  h1LetterSpacing: number;
  h2FontSize: number;
  h2LetterSpacing: number;
  primaryButtonPaddingX: number;
  primaryButtonFontSize: number;
  shelfColumnGap: number;
  shelfColumns: number;
  dialogWidth: number;
  dialogMaxHeight: number;
  emptyPaddingTop: number;
};

/**
 * Mirrors `@media (max-width: 500px)`, `@media (max-width: 600px)`, and CSS `clamp()`/`min()`/`max()` rules.
 */
export function getResponsiveDesign(
  viewportWidth: number,
  viewportHeight: number,
): ResponsiveDesign {
  const isCompactLibrary = viewportWidth <= layout.compactLibraryBreakpoint;
  const isCompactReader = viewportWidth <= layout.compactReaderBreakpoint;

  const sectionWidth = Math.min(
    viewportWidth * layout.sectionWidthRatio,
    layout.sectionMaxWidth,
  );
  const shelfColumnGap = isCompactLibrary
    ? layout.shelfColumnGapCompact
    : layout.shelfColumnGap;
  const minTrack = Math.min(
    layout.shelfMinCardWidth,
    sectionWidth * layout.shelfMinCardRatio,
  );
  const shelfColumns = Math.max(
    1,
    Math.floor((sectionWidth + shelfColumnGap) / (minTrack + shelfColumnGap)),
  );

  const h1FontSize = responsiveClamp(viewportWidth, 28, 0.05, 44);
  const h2FontSize = responsiveClamp(viewportWidth, 24, 0.04, 32);

  return {
    isCompactLibrary,
    isCompactReader,
    headerHeight: isCompactLibrary
      ? layout.headerHeightCompact
      : layout.headerHeight,
    headerPaddingX: Math.max(
      viewportWidth * 0.05,
      (viewportWidth - layout.sectionMaxWidth) / 2,
    ),
    sectionWidth,
    sectionVerticalMargin: responsiveClamp(viewportHeight, 32, 0.06, 70),
    h1FontSize,
    h1LetterSpacing: Number((-0.055 * h1FontSize).toFixed(2)),
    h2FontSize,
    h2LetterSpacing: Number((-0.055 * h2FontSize).toFixed(2)),
    primaryButtonPaddingX: isCompactLibrary ? 12 : 18,
    primaryButtonFontSize: isCompactLibrary ? 14 : 15,
    shelfColumnGap,
    shelfColumns,
    dialogWidth: Math.min(
      viewportWidth * layout.dialogWidthRatio,
      layout.dialogMaxWidth,
    ),
    dialogMaxHeight: viewportHeight * 0.9,
    emptyPaddingTop: responsiveClamp(viewportHeight, 30, 0.08, 94),
  };
}

/**
 * Typography scale matching Folio `src/style.css`.
 * Maps CSS Manrope Variable weights to the loaded `@expo-google-fonts/manrope` faces:
 * 500 -> Manrope_500Medium, 550 -> Manrope_600SemiBold,
 * 750 -> Manrope_700Bold, 800/820/850 -> Manrope_800ExtraBold.
 */
export const typography = {
  brand: {
    fontFamily: fonts.faces[800],
    fontSize: 27,
    letterSpacing: -1.4,
    color: colors.ink,
  } satisfies TextStyle,
  h1: {
    fontFamily: fonts.faces[800],
    fontSize: 28,
    letterSpacing: -1.54,
    lineHeight: 34,
    color: colors.ink,
  } satisfies TextStyle,
  h2: {
    fontFamily: fonts.faces[800],
    fontSize: 24,
    letterSpacing: -1.32,
    lineHeight: 30,
    color: colors.ink,
  } satisfies TextStyle,
  body: {
    fontFamily: fonts.faces[500],
    fontSize: 16,
    lineHeight: 26.4,
    color: colors.textSecondary,
  } satisfies TextStyle,
  bodyInk: {
    fontFamily: fonts.faces[500],
    fontSize: 16,
    lineHeight: 22,
    color: colors.ink,
  } satisfies TextStyle,
  button: {
    fontFamily: fonts.faces[700],
    fontSize: 15,
    color: colors.ink,
  } satisfies TextStyle,
  small: {
    fontFamily: fonts.faces[800],
    fontSize: 13,
    letterSpacing: 0.78,
    color: colors.textMuted,
  } satisfies TextStyle,
  offline: {
    fontFamily: fonts.faces[500],
    fontSize: 13,
    color: colors.textMuted,
  } satisfies TextStyle,
  cardTitle: {
    fontFamily: fonts.faces[700],
    fontSize: 16,
    color: colors.ink,
  } satisfies TextStyle,
  cardMeta: {
    fontFamily: fonts.faces[600],
    fontSize: 13,
    color: colors.textMeta,
  } satisfies TextStyle,
  readerTitle: {
    fontFamily: fonts.faces[700],
    fontSize: 14,
    color: colors.readerTitle,
  } satisfies TextStyle,
  readerControl: {
    fontFamily: fonts.faces[700],
    fontSize: 13,
    color: colors.readerControlText,
  } satisfies TextStyle,
  readerTabular: {
    fontFamily: fonts.faces[700],
    fontSize: 13,
    fontVariant: ["tabular-nums"],
    color: colors.white,
  } satisfies TextStyle,
  readerPanelCount: {
    fontFamily: fonts.faces[500],
    fontSize: 11,
    color: colors.readerMutedText,
  } satisfies TextStyle,
  pairBody: {
    fontFamily: fonts.faces[500],
    fontSize: 14,
    lineHeight: 23.1,
    color: colors.textSecondary,
  } satisfies TextStyle,
  pairState: {
    fontFamily: fonts.faces[700],
    fontSize: 14,
    lineHeight: 23.1,
    color: colors.ink,
  } satisfies TextStyle,
  connection: {
    fontFamily: fonts.faces[500],
    fontSize: 14,
    lineHeight: 23.1,
    color: colors.primary,
  } satisfies TextStyle,
  notice: {
    fontFamily: fonts.faces[500],
    fontSize: 16,
    lineHeight: 22,
    color: colors.noticeInk,
  } satisfies TextStyle,
} as const;

export const theme = {
  colors,
  fonts,
  radii,
  spacing,
  layout,
  shadows,
  borders,
  typography,
} as const;
