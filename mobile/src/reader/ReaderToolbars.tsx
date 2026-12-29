import React from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import type { EdgeInsets } from "react-native-safe-area-context";
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  MinusIcon,
  PlusIcon,
} from "./icons";

export interface ReaderHeaderProps {
  title: string;
  rtl: boolean;
  insets: EdgeInsets;
  onBack: () => void;
  onToggleDirection: () => void;
}

export function ReaderHeader({
  title,
  rtl,
  insets,
  onBack,
  onToggleDirection,
}: ReaderHeaderProps) {
  return (
    <View
      style={[
        styles.header,
        {
          paddingTop: Math.max(6, insets.top),
          paddingBottom: 6,
          paddingLeft: Math.max(8, insets.left),
          paddingRight: Math.max(8, insets.right),
        },
      ]}
      accessibilityRole="header"
    >
      <Pressable
        onPress={onBack}
        accessibilityRole="button"
        accessibilityLabel="Back to library"
        style={({ pressed }) => [
          styles.iconButton,
          styles.backButton,
          pressed && styles.darkButtonPressed,
        ]}
      >
        <ArrowLeftIcon size={21} color="#ffffff" />
        <Text style={styles.backText}>Library</Text>
      </Pressable>

      <Text
        style={styles.title}
        numberOfLines={1}
        ellipsizeMode="tail"
      >
        {title}
      </Text>

      <Pressable
        onPress={onToggleDirection}
        accessibilityRole="button"
        accessibilityLabel={
          rtl
            ? "Right to left. Change to left to right"
            : "Left to right. Change to right to left"
        }
        style={({ pressed }) => [
          styles.iconButton,
          styles.directionButton,
          pressed && styles.darkButtonPressed,
        ]}
      >
        <Text style={styles.directionText}>
          {rtl ? "Right to left" : "Left to right"}
        </Text>
      </Pressable>
    </View>
  );
}

export interface ReaderFooterProps {
  page: number;
  pageCount: number;
  rtl: boolean;
  guided: boolean;
  scanning: boolean;
  panelIndex: number;
  panelCount: number;
  zoom: number;
  insets: EdgeInsets;
  onToggleGuide: () => void;
  onOpenPicker: () => void;
  onPrev: () => void;
  onNext: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onFit: () => void;
}

export function ReaderFooter({
  page,
  pageCount,
  rtl,
  guided,
  scanning,
  panelIndex,
  panelCount,
  zoom,
  insets,
  onToggleGuide,
  onOpenPicker,
  onPrev,
  onNext,
  onZoomIn,
  onZoomOut,
  onFit,
}: ReaderFooterProps) {
  const { width } = useWindowDimensions();
  const compact = width <= 600;
  const hasPages = pageCount > 0;

  const hasPrevPanel = guided && panelIndex > 0;
  const hasNextPanel = guided && panelIndex + 1 < panelCount;
  const prevDisabled = !hasPages || scanning || (!hasPrevPanel && page <= 0);
  const nextDisabled =
    !hasPages || scanning || (!hasNextPanel && page >= pageCount - 1);
  const zoomDisabled = !hasPages || scanning;
  const pickerDisabled = !hasPages || scanning;
  const guideDisabled = !hasPages;

  const positionLabel = hasPages ? `Page ${page + 1} / ${pageCount}` : "Page 0 / 0";
  const panelSummary = scanning
    ? "Finding panels…"
    : panelCount > 0
      ? `Panel ${panelIndex + 1} / ${panelCount}`
      : "No clear panels";

  const fitLabel = zoom === 1 ? "Fit" : `${Math.round(100 * zoom)}%`;
  const fitAccessibilityLabel =
    zoom === 1 ? "Fit to view" : `${Math.round(zoom * 100)}%. Fit to view`;

  const turnIconSize = compact ? 24 : 21;
  const prevColor = prevDisabled ? "#776d8d" : "#241b37";
  const nextColor = nextDisabled ? "#776d8d" : "#241b37";

  const prevButton = (
    <Pressable
      onPress={onPrev}
      disabled={prevDisabled}
      accessibilityRole="button"
      accessibilityLabel={hasPrevPanel ? "Previous panel" : "Previous page"}
      accessibilityState={{ disabled: prevDisabled }}
      style={({ pressed }) => [
        styles.turnButton,
        compact ? styles.turnButtonCompact : styles.turnButtonWide,
        { flexDirection: rtl ? "row-reverse" : "row" },
        pressed && !prevDisabled && styles.turnButtonPressed,
      ]}
    >
      <View style={rtl ? styles.flippedIcon : undefined}>
        <ChevronLeftIcon size={turnIconSize} color={prevColor} />
      </View>
      {!compact && (
        <Text style={[styles.turnText, prevDisabled && styles.turnTextDisabled]}>
          Prev
        </Text>
      )}
    </Pressable>
  );

  const nextButton = (
    <Pressable
      onPress={onNext}
      disabled={nextDisabled}
      accessibilityRole="button"
      accessibilityLabel={hasNextPanel ? "Next panel" : "Next page"}
      accessibilityState={{ disabled: nextDisabled }}
      style={({ pressed }) => [
        styles.turnButton,
        compact ? styles.turnButtonCompact : styles.turnButtonWide,
        { flexDirection: rtl ? "row-reverse" : "row" },
        pressed && !nextDisabled && styles.turnButtonPressed,
      ]}
    >
      {!compact && (
        <Text style={[styles.turnText, nextDisabled && styles.turnTextDisabled]}>
          Next
        </Text>
      )}
      <View style={rtl ? styles.flippedIcon : undefined}>
        <ChevronRightIcon size={turnIconSize} color={nextColor} />
      </View>
    </Pressable>
  );

  return (
    <View
      style={[
        styles.footer,
        {
          paddingTop: 8,
          paddingBottom: Math.max(8, insets.bottom),
          paddingLeft: Math.max(8, insets.left),
          paddingRight: Math.max(8, insets.right),
        },
      ]}
    >
      <View style={[styles.footerInner, compact && styles.footerInnerCompact]}>
        {/* Left: view controls */}
        <View
          style={[
            styles.viewControls,
            compact ? styles.viewControlsCompact : styles.viewControlsWide,
          ]}
        >
          <Pressable
            onPress={onToggleGuide}
            disabled={guideDisabled}
            accessibilityRole="button"
            accessibilityLabel={guided ? "Full page" : "Guided"}
            accessibilityState={{ disabled: guideDisabled, selected: guided }}
            style={({ pressed }) => [
              styles.iconButton,
              styles.guideButton,
              guideDisabled && styles.disabledControl,
              pressed && !guideDisabled && styles.darkButtonPressed,
            ]}
          >
            <Text style={styles.guideText}>
              {guided ? "Full page" : "Guided"}
            </Text>
          </Pressable>

          <View style={styles.readingPosition}>
            <Pressable
              onPress={onOpenPicker}
              disabled={pickerDisabled}
              accessibilityRole="button"
              accessibilityLabel={`${positionLabel}. Go to page`}
              accessibilityState={{ disabled: pickerDisabled }}
              style={({ pressed }) => [
                styles.pagePicker,
                guided && styles.pagePickerWithPanel,
                pickerDisabled && styles.disabledControl,
                pressed && !pickerDisabled && styles.darkButtonPressed,
              ]}
            >
              <Text
                style={styles.pageCountText}
                numberOfLines={1}
                ellipsizeMode="tail"
                accessibilityLiveRegion="polite"
              >
                {positionLabel}
              </Text>
              <ChevronDownIcon size={14} color="#bcb5cb" />
            </Pressable>

            {guided && (
              <Text
                style={styles.panelCountText}
                numberOfLines={1}
                pointerEvents="none"
                accessibilityLiveRegion="polite"
              >
                {panelSummary}
              </Text>
            )}
          </View>
        </View>

        {/* Center: turn controls */}
        <View
          style={[
            styles.turnControls,
            compact ? styles.turnControlsCompact : styles.turnControlsWide,
            { flexDirection: rtl ? "row-reverse" : "row" },
          ]}
        >
          {prevButton}
          <View style={styles.turnDivider} />
          {nextButton}
        </View>

        {/* Right: zoom controls */}
        <View style={compact ? styles.zoomColCompact : styles.zoomColWide}>
          {compact ? (
            <View style={styles.zoomControlsCompact}>
              <Pressable
                onPress={onFit}
                disabled={zoomDisabled}
                accessibilityRole="button"
                accessibilityLabel={fitAccessibilityLabel}
                accessibilityState={{ disabled: zoomDisabled }}
                style={({ pressed }) => [
                  styles.iconButton,
                  styles.fitButtonCompact,
                  zoomDisabled && styles.disabledControl,
                  pressed && !zoomDisabled && styles.darkButtonPressed,
                ]}
              >
                <Text style={styles.fitText}>{fitLabel}</Text>
              </Pressable>
              <View style={styles.zoomRowCompact}>
                <Pressable
                  onPress={onZoomOut}
                  disabled={zoomDisabled}
                  accessibilityRole="button"
                  accessibilityLabel="Zoom out"
                  accessibilityState={{ disabled: zoomDisabled }}
                  style={({ pressed }) => [
                    styles.iconButton,
                    styles.zoomIconButtonCompactLeft,
                    zoomDisabled && styles.disabledControl,
                    pressed && !zoomDisabled && styles.darkButtonPressed,
                  ]}
                >
                  <MinusIcon size={21} color="#d6d0e2" />
                </Pressable>
                <Pressable
                  onPress={onZoomIn}
                  disabled={zoomDisabled}
                  accessibilityRole="button"
                  accessibilityLabel="Zoom in"
                  accessibilityState={{ disabled: zoomDisabled }}
                  style={({ pressed }) => [
                    styles.iconButton,
                    styles.zoomIconButtonCompactRight,
                    zoomDisabled && styles.disabledControl,
                    pressed && !zoomDisabled && styles.darkButtonPressed,
                  ]}
                >
                  <PlusIcon size={21} color="#d6d0e2" />
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.zoomControlsWide}>
              <Pressable
                onPress={onZoomOut}
                disabled={zoomDisabled}
                accessibilityRole="button"
                accessibilityLabel="Zoom out"
                accessibilityState={{ disabled: zoomDisabled }}
                style={({ pressed }) => [
                  styles.iconButton,
                  zoomDisabled && styles.disabledControl,
                  pressed && !zoomDisabled && styles.darkButtonPressed,
                ]}
              >
                <MinusIcon size={21} color="#d6d0e2" />
              </Pressable>
              <Pressable
                onPress={onFit}
                disabled={zoomDisabled}
                accessibilityRole="button"
                accessibilityLabel={fitAccessibilityLabel}
                accessibilityState={{ disabled: zoomDisabled }}
                style={({ pressed }) => [
                  styles.iconButton,
                  styles.fitButtonWide,
                  zoomDisabled && styles.disabledControl,
                  pressed && !zoomDisabled && styles.darkButtonPressed,
                ]}
              >
                <Text style={styles.fitText}>{fitLabel}</Text>
              </Pressable>
              <Pressable
                onPress={onZoomIn}
                disabled={zoomDisabled}
                accessibilityRole="button"
                accessibilityLabel="Zoom in"
                accessibilityState={{ disabled: zoomDisabled }}
                style={({ pressed }) => [
                  styles.iconButton,
                  zoomDisabled && styles.disabledControl,
                  pressed && !zoomDisabled && styles.darkButtonPressed,
                ]}
              >
                <PlusIcon size={21} color="#d6d0e2" />
              </Pressable>
            </View>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  header: {
    backgroundColor: "#1d1d25",
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  iconButton: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
  },
  darkButtonPressed: {
    backgroundColor: "#8883bc22",
  },
  disabledControl: {
    opacity: 0.35,
  },
  backButton: {
    gap: 4,
    paddingHorizontal: 6,
  },
  backText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "700",
  },
  title: {
    flex: 1,
    minWidth: 0,
    fontSize: 14,
    fontWeight: "700",
    color: "#c9c4d4",
  },
  directionButton: {
    paddingHorizontal: 10,
    marginLeft: "auto",
  },
  directionText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#d6d0e2",
  },
  footer: {
    backgroundColor: "#1d1d25",
  },
  footerInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 20,
    maxWidth: 720,
    width: "100%",
    alignSelf: "center",
  },
  footerInnerCompact: {
    gap: 6,
  },
  viewControls: {
    flex: 1,
    minWidth: 0,
  },
  viewControlsWide: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 10,
  },
  viewControlsCompact: {
    flexDirection: "column",
    alignItems: "flex-start",
    gap: 0,
  },
  guideButton: {
    paddingHorizontal: 10,
    borderWidth: 1,
    borderColor: "#484352",
  },
  guideText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#d6d0e2",
  },
  readingPosition: {
    flexDirection: "column",
    alignItems: "flex-start",
    minWidth: 0,
    maxWidth: "100%",
  },
  pagePicker: {
    maxWidth: "100%",
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 4,
    borderRadius: 12,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  pagePickerWithPanel: {
    paddingBottom: 14,
  },
  pageCountText: {
    color: "#ffffff",
    fontSize: 13,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
    writingDirection: "ltr",
  },
  panelCountText: {
    marginTop: -17,
    marginLeft: 4,
    fontSize: 11,
    color: "#bcb5cb",
  },
  turnControls: {
    backgroundColor: "#d8ceff",
    borderRadius: 14,
    overflow: "hidden",
    alignItems: "stretch",
  },
  turnControlsWide: {
    flexShrink: 0,
  },
  turnControlsCompact: {
    width: "34%",
    minWidth: 96,
  },
  turnButton: {
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    paddingHorizontal: 6,
  },
  turnButtonWide: {
    width: 92,
    minHeight: 54,
  },
  turnButtonCompact: {
    flex: 1,
    minHeight: 60,
  },
  turnButtonPressed: {
    backgroundColor: "#eee8ff",
  },
  turnDivider: {
    width: 1,
    backgroundColor: "#241b3726",
  },
  turnText: {
    color: "#241b37",
    fontSize: 15,
    fontWeight: "700",
  },
  turnTextDisabled: {
    color: "#776d8d",
  },
  flippedIcon: {
    transform: [{ scaleX: -1 }],
  },
  zoomColWide: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-start",
  },
  zoomColCompact: {
    flex: 1,
    minWidth: 0,
    alignItems: "flex-end",
  },
  zoomControlsWide: {
    flexDirection: "row",
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#484352",
    overflow: "hidden",
  },
  fitButtonWide: {
    minWidth: 48,
  },
  zoomControlsCompact: {
    width: 88,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#484352",
    overflow: "hidden",
  },
  fitButtonCompact: {
    width: "100%",
    minHeight: 44,
    borderRadius: 0,
    borderBottomWidth: 1,
    borderBottomColor: "#484352",
  },
  zoomRowCompact: {
    flexDirection: "row",
  },
  zoomIconButtonCompactLeft: {
    flex: 1,
    minWidth: 43,
    borderRadius: 0,
  },
  zoomIconButtonCompactRight: {
    flex: 1,
    minWidth: 43,
    borderRadius: 0,
  },
  fitText: {
    fontSize: 13,
    fontWeight: "700",
    color: "#d6d0e2",
    fontVariant: ["tabular-nums"],
  },
});
