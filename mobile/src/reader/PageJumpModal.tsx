import React, { useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";

export interface PageJumpModalProps {
  visible: boolean;
  page: number;
  pageCount: number;
  rtl: boolean;
  onClose: () => void;
  onSelectPage: (page: number) => void;
}

const THUMB_SIZE = 22;
const THUMB_RADIUS = THUMB_SIZE / 2;

interface PageSliderProps {
  min: number;
  max: number;
  value: number;
  rtl: boolean;
  onChange: (value: number) => void;
}

function PageSlider({ min, max, value, rtl, onChange }: PageSliderProps) {
  const [trackWidth, setTrackWidth] = useState(0);
  const startXRef = useRef(0);
  const latestRef = useRef({ min, max, rtl, trackWidth, onChange });
  React.useLayoutEffect(() => {
    latestRef.current = { min, max, rtl, trackWidth, onChange };
  });

  const computeValue = (x: number) => {
    const {
      min: lo,
      max: hi,
      rtl: isRtl,
      trackWidth: width,
    } = latestRef.current;
    if (width <= 0 || hi <= lo) return lo;
    const rawRatio = Math.max(0, Math.min(1, x / width));
    const ratio = isRtl ? 1 - rawRatio : rawRatio;
    return lo + Math.round(ratio * (hi - lo));
  };

  const [panResponder] = useState(
  // eslint-disable-next-line react-hooks/refs -- PanResponder registers callbacks here. Only touch events read refs.
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => latestRef.current.max > latestRef.current.min,
        onMoveShouldSetPanResponder: () => latestRef.current.max > latestRef.current.min,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: (evt) => {
          const x = evt.nativeEvent.locationX - THUMB_RADIUS;
          startXRef.current = x;
          latestRef.current.onChange(computeValue(x));
        },
        onPanResponderMove: (_evt, gestureState) => {
          const x = startXRef.current + gestureState.dx;
          latestRef.current.onChange(computeValue(x));
        },
      }),
  );

  const clampedValue = Math.max(min, Math.min(max, value));
  const fraction = max > min ? (clampedValue - min) / (max - min) : 0;
  const pct = `${fraction * 100}%` as `${number}%`;

  return (
    <View
      style={styles.sliderHitArea}
      pointerEvents="box-only"
      accessibilityRole="adjustable"
      accessibilityLabel="Page slider"
      accessibilityValue={{ min, max, now: clampedValue }}
      {...panResponder.panHandlers}
    >
      <View
        style={styles.sliderTrackWrap}
        onLayout={(e) => setTrackWidth(e.nativeEvent.layout.width)}
      >
        <View style={styles.sliderTrack} />
        <View
          style={[
            styles.sliderFill,
            rtl ? { right: 0, width: pct } : { left: 0, width: pct },
          ]}
        />
        <View
          style={[
            styles.sliderThumb,
            rtl
              ? { right: pct, marginRight: -THUMB_RADIUS }
              : { left: pct, marginLeft: -THUMB_RADIUS },
          ]}
        />
      </View>
    </View>
  );
}

/**
 * Modal dialog for jumping directly to a page via slider or numeric input.
 */
export function PageJumpModal({
  visible,
  page,
  pageCount,
  rtl,
  onClose,
  onSelectPage,
}: PageJumpModalProps) {
  const safeCount = Math.max(1, pageCount);
  const currentOneBased = Math.max(1, Math.min(safeCount, page + 1));

  const [sliderValue, setSliderValue] = useState(currentOneBased);
  const [jumpText, setJumpText] = useState(String(currentOneBased));

  const parsedJump = Number(jumpText.trim());
  const isValidJump =
    jumpText.trim().length > 0 &&
    Number.isInteger(parsedJump) &&
    parsedJump >= 1 &&
    parsedJump <= safeCount;

  const handleSliderChange = (next: number) => {
    setSliderValue(next);
    setJumpText(String(next));
  };

  const handleTextChange = (text: string) => {
    setJumpText(text);
    const parsed = Number(text.trim());
    if (
      text.trim().length > 0 &&
      Number.isInteger(parsed) &&
      parsed >= 1 &&
      parsed <= safeCount
    ) {
      setSliderValue(parsed);
    }
  };

  const handleSubmit = () => {
    if (!isValidJump) return;
    const nextIndex = parsedJump - 1;
    onClose();
    if (nextIndex !== page) {
      onSelectPage(nextIndex);
    }
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
      statusBarTranslucent
    >
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityLabel="Close page picker"
        />
        <View style={styles.dialog} accessibilityViewIsModal>
          <Text style={styles.heading} accessibilityRole="header">
            Go to page
          </Text>

          <PageSlider
            min={1}
            max={safeCount}
            value={sliderValue}
            rtl={rtl}
            onChange={handleSliderChange}
          />

          <View style={styles.pageNumberRow}>
            <Text style={styles.label}>Page</Text>
            <TextInput
              style={styles.input}
              value={jumpText}
              onChangeText={handleTextChange}
              keyboardType="number-pad"
              returnKeyType="go"
              selectTextOnFocus
              onSubmitEditing={handleSubmit}
              accessibilityLabel="Page"
            />
            <Text style={styles.total}>/ {safeCount}</Text>
          </View>

          <View style={styles.actions}>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="Cancel"
              style={({ pressed }) => [
                styles.button,
                styles.cancelButton,
                pressed && styles.cancelPressed,
              ]}
            >
              <Text style={styles.cancelText}>Cancel</Text>
            </Pressable>
            <Pressable
              onPress={handleSubmit}
              disabled={!isValidJump}
              accessibilityRole="button"
              accessibilityLabel="Go"
              accessibilityState={{ disabled: !isValidJump }}
              style={({ pressed }) => [
                styles.button,
                styles.primaryButton,
                !isValidJump && styles.disabledButton,
                pressed && isValidJump && styles.primaryPressed,
              ]}
            >
              <Text style={styles.primaryText}>Go</Text>
            </Pressable>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "#15122699",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  dialog: {
    width: "90%",
    maxWidth: 440,
    backgroundColor: "#faf9f6",
    borderRadius: 20,
    padding: 28,
  },
  heading: {
    color: "#201d39",
    fontSize: 24,
    fontWeight: "800",
    letterSpacing: -0.6,
    marginBottom: 10,
  },
  sliderHitArea: {
    height: 38,
    justifyContent: "center",
    marginBottom: 12,
  },
  sliderTrackWrap: {
    height: 6,
    marginHorizontal: THUMB_RADIUS,
    justifyContent: "center",
  },
  sliderTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: "#dedce4",
  },
  sliderFill: {
    position: "absolute",
    top: 0,
    bottom: 0,
    borderRadius: 3,
    backgroundColor: "#4937db",
  },
  sliderThumb: {
    position: "absolute",
    top: -(THUMB_SIZE - 6) / 2,
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_RADIUS,
    backgroundColor: "#4937db",
  },
  pageNumberRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  label: {
    color: "#201d39",
    fontSize: 16,
    fontWeight: "500",
  },
  input: {
    width: 64,
    minHeight: 44,
    backgroundColor: "#eeecf4",
    color: "#201d39",
    borderRadius: 6,
    paddingHorizontal: 4,
    paddingVertical: 4,
    textAlign: "center",
    fontSize: 16,
    fontWeight: "500",
  },
  total: {
    color: "#201d39",
    fontSize: 16,
    fontWeight: "500",
  },
  actions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
    marginTop: 12,
  },
  button: {
    minWidth: 44,
    minHeight: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  cancelButton: {
    paddingHorizontal: 14,
  },
  cancelPressed: {
    backgroundColor: "#8883bc22",
  },
  cancelText: {
    color: "#201d39",
    fontSize: 15,
    fontWeight: "700",
  },
  primaryButton: {
    backgroundColor: "#4937db",
    paddingHorizontal: 18,
  },
  primaryPressed: {
    backgroundColor: "#3828b9",
  },
  primaryText: {
    color: "#ffffff",
    fontSize: 15,
    fontWeight: "700",
  },
  disabledButton: {
    opacity: 0.35,
  },
});
