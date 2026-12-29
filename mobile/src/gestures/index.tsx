import { Image as ComicImage, type ImageLoadEventData } from 'expo-image';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  Easing,

  type LayoutChangeEvent,
  type NativeTouchEvent,
  PanResponder,
  StyleSheet,
  View,
  type ViewInstance,
} from 'react-native';
import {
  clampPinchZoom,
  clampTranslation,
  clampZoom,
  computeFocalTranslation,
  computeStageLayout,
  DOUBLE_TAP_ZOOM,
  MIN_ZOOM,
  pinchMetrics,
  type NormalizedPanel,
  type Point,
  resolveSwipeDirection,
  resolveTapAction,
  type Size,
  ZOOM_SNAP_THRESHOLD,
} from './math';
import { useReducedMotion } from './useReducedMotion';

export type { NormalizedPanel } from './math';

export interface PageStageProps {
  uri: string;
  zoom: number;
  onZoom: (n: number) => void;
  onNext: () => void;
  onPrevious: () => void;
  onToggle: () => void;
  rtl: boolean;
  panel?: NormalizedPanel;
}

const ZOOM_TRANSITION_MS = 180;
const SWIPE_SNAP_MS = 180;
const TAP_MAX_DISTANCE = 10;
const TAP_MAX_DURATION_MS = 300;
const DOUBLE_TAP_DELAY_MS = 240;
const DOUBLE_TAP_MAX_DISTANCE = 32;
const SWIPE_DRAG_DAMPING = 0.55;

type PinchState = {
  distance: number;
  center: Point;
  value: number;
};

type TapRecord = {
  time: number;
  point: Point;
};

type GestureTracking = {
  active: boolean;
  hadMultiTouch: boolean;
  lastTouchCount: number;
  startPoint: Point | null;
  startTime: number;
  maxMove: number;
  lastFinger: Point | null;
  pinch: PinchState | null;
  swipeAxisLocked: 'x' | 'y' | null;
  lastReportedZoom: number;
};

function createIdleTracking(): GestureTracking {
  return {
    active: false,
    hadMultiTouch: false,
    lastTouchCount: 0,
    startPoint: null,
    startTime: 0,
    maxMove: 0,
    lastFinger: null,
    pinch: null,
    swipeAxisLocked: null,
    lastReportedZoom: MIN_ZOOM,
  };
}

export function PageStage({
  uri,
  zoom,
  onZoom,
  onNext,
  onPrevious,
  onToggle,
  rtl,
  panel,
}: PageStageProps) {
  const reducedMotion = useReducedMotion();

  const stageRef = useRef<ViewInstance>(null);
  const stageOriginRef = useRef<Point>({ x: 0, y: 0 });

  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 });
  const [imageState, setImageState] = useState<{ uri: string; size: Size } | null>(
    null,
  );

  const naturalSize = imageState?.uri === uri ? imageState.size : null;

  const layout = useMemo(() => {
    if (!stageSize.width || !stageSize.height || !naturalSize) {
      return null;
    }
    return computeStageLayout(stageSize, naturalSize, panel);
  }, [stageSize, naturalSize, panel]);

  // Native-driver transform values for 60/120fps pan, pinch, and swipe.
  const [scaleAnim] = useState(() => new Animated.Value(clampZoom(zoom)));
  const [txAnim] = useState(() => new Animated.Value(0));
  const [tyAnim] = useState(() => new Animated.Value(0));

  const scaleValRef = useRef(clampZoom(zoom));
  const txValRef = useRef(0);
  const tyValRef = useRef(0);

  useEffect(() => {
    const sId = scaleAnim.addListener(({ value }) => {
      scaleValRef.current = value;
    });
    const xId = txAnim.addListener(({ value }) => {
      txValRef.current = value;
    });
    const yId = tyAnim.addListener(({ value }) => {
      tyValRef.current = value;
    });
    return () => {
      scaleAnim.removeListener(sId);
      txAnim.removeListener(xId);
      tyAnim.removeListener(yId);
    };
  }, [scaleAnim, txAnim, tyAnim]);

  const prevUriRef = useRef(uri);
  const prevPanelKeyRef = useRef<string>('');

  const propsRef = useRef({
    uri,
    zoom,
    onZoom,
    onNext,
    onPrevious,
    onToggle,
    rtl,
    panel,
    reducedMotion,
  });
  React.useLayoutEffect(() => {
    propsRef.current = {
      uri,
      zoom,
      onZoom,
      onNext,
      onPrevious,
      onToggle,
      rtl,
      panel,
      reducedMotion,
    };
  });

  const geometryRef = useRef<{ stage: Size; frame: Size }>({
    stage: { width: 0, height: 0 },
    frame: { width: 0, height: 0 },
  });
  React.useLayoutEffect(() => {
    geometryRef.current = {
      stage: stageSize,
      frame: layout
        ? { width: layout.frameWidth, height: layout.frameHeight }
        : { width: 0, height: 0 },
    };
  });

  const trackingRef = useRef<GestureTracking>(createIdleTracking());
  const pendingTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTapRef = useRef<TapRecord | null>(null);
  const transformAnimationRef = useRef<Animated.CompositeAnimation | null>(null);

  const clearPendingTap = useCallback(() => {
    if (pendingTapTimerRef.current !== null) {
      clearTimeout(pendingTapTimerRef.current);
      pendingTapTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      clearPendingTap();
      transformAnimationRef.current?.stop();
    };
  }, [clearPendingTap]);

  const stopTransformAnimation = useCallback(() => {
    transformAnimationRef.current?.stop();
    transformAnimationRef.current = null;
    scaleAnim.setValue(scaleValRef.current);
    txAnim.setValue(txValRef.current);
    tyAnim.setValue(tyValRef.current);
  }, [scaleAnim, txAnim, tyAnim]);

  const setTransformImmediate = useCallback(
    (scale: number, tx: number, ty: number) => {
      transformAnimationRef.current?.stop();
      transformAnimationRef.current = null;
      scaleValRef.current = scale;
      txValRef.current = tx;
      tyValRef.current = ty;
      scaleAnim.setValue(scale);
      txAnim.setValue(tx);
      tyAnim.setValue(ty);
    },
    [scaleAnim, txAnim, tyAnim],
  );

  const animateTransform = useCallback(
    (scale: number, tx: number, ty: number, duration: number) => {
      if (propsRef.current.reducedMotion || duration <= 0) {
        setTransformImmediate(scale, tx, ty);
        return;
      }
      transformAnimationRef.current?.stop();
      const anim = Animated.parallel(
        [
          Animated.timing(scaleAnim, {
            toValue: scale,
            duration,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(txAnim, {
            toValue: tx,
            duration,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          Animated.timing(tyAnim, {
            toValue: ty,
            duration,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
        ],
        { stopTogether: false },
      );
      transformAnimationRef.current = anim;
      anim.start(({ finished }) => {
        if (finished && transformAnimationRef.current === anim) {
          transformAnimationRef.current = null;
          scaleValRef.current = scale;
          txValRef.current = tx;
          tyValRef.current = ty;
        }
      });
    },
    [scaleAnim, setTransformImmediate, txAnim, tyAnim],
  );

  // Reset per-page transient state when uri changes.
  React.useLayoutEffect(() => {
    if (prevUriRef.current === uri) return;
    prevUriRef.current = uri;
    clearPendingTap();
    lastTapRef.current = null;
    trackingRef.current = createIdleTracking();
    setTransformImmediate(clampZoom(propsRef.current.zoom), 0, 0);
  }, [clearPendingTap, setTransformImmediate, uri]);

  // Crop geometry is committed together, never interpolated between panels.
  const panelKey = panel
    ? `${panel.x}:${panel.y}:${panel.width}:${panel.height}`
    : 'full';

  React.useLayoutEffect(() => {
    if (!layout) return;
    if (prevPanelKeyRef.current !== panelKey) {
      prevPanelKeyRef.current = panelKey;
      setTransformImmediate(clampZoom(propsRef.current.zoom), 0, 0);
      return;
    }
    const currentScale = clampZoom(scaleValRef.current);
    const clamped = clampTranslation(
      txValRef.current, tyValRef.current,
      { width: layout.frameWidth, height: layout.frameHeight },
      stageSize, currentScale,
    );
    if (clamped.x !== txValRef.current || clamped.y !== tyValRef.current) {
      setTransformImmediate(currentScale, clamped.x, clamped.y);
    }
  }, [layout, panelKey, setTransformImmediate, stageSize]);

  // Sync controlled zoom prop changes (e.g. external +/-/fit controls) when not actively pinching.
  useEffect(() => {
    if (trackingRef.current.active) return;
    const targetScale = clampZoom(zoom);
    if (Math.abs(targetScale - scaleValRef.current) < 0.002) {
      if (
        targetScale === MIN_ZOOM &&
        (txValRef.current !== 0 || tyValRef.current !== 0)
      ) {
        animateTransform(MIN_ZOOM, 0, 0, ZOOM_TRANSITION_MS);
      }
      return;
    }

    const { stage, frame } = geometryRef.current;
    const nextOffset =
      targetScale === MIN_ZOOM || !stage.width || !frame.width
        ? { x: 0, y: 0 }
        : computeFocalTranslation({
            oldScale: scaleValRef.current,
            newScale: targetScale,
            oldTx: txValRef.current,
            oldTy: tyValRef.current,
            start: { x: stage.width / 2, y: stage.height / 2 },
            end: { x: stage.width / 2, y: stage.height / 2 },
            stage,
            frame,
          });
    animateTransform(targetScale, nextOffset.x, nextOffset.y, ZOOM_TRANSITION_MS);
  }, [animateTransform, zoom]);

  const measureStageOrigin = useCallback(() => {
    stageRef.current?.measureInWindow((x, y) => {
      if (Number.isFinite(x) && Number.isFinite(y)) {
        stageOriginRef.current = { x, y };
      }
    });
  }, []);

  const handleStageLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const { width, height } = event.nativeEvent.layout;
      setStageSize((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
      measureStageOrigin();
    },
    [measureStageOrigin],
  );

  const handleImageLoad = useCallback(
    (event: ImageLoadEventData) => {
      const { width, height } = event.source;
      if (width > 0 && height > 0) {
        setImageState((prev) =>
          prev?.uri === uri &&
          prev.size.width === width &&
          prev.size.height === height
            ? prev
            : { uri, size: { width, height } },
        );
      }
    },
    [uri],
  );

  const toStagePoint = useCallback((touch: NativeTouchEvent): Point => {
    const origin = stageOriginRef.current;
    return {
      x: touch.pageX - origin.x,
      y: touch.pageY - origin.y,
    };
  }, []);

  const handleTap = useCallback(
    (tapPoint: Point) => {
      const now = Date.now();
      const prevTap = lastTapRef.current;
      const isDoubleTap =
        prevTap !== null &&
        now - prevTap.time <= DOUBLE_TAP_DELAY_MS &&
        Math.hypot(tapPoint.x - prevTap.point.x, tapPoint.y - prevTap.point.y) <=
          DOUBLE_TAP_MAX_DISTANCE;

      if (isDoubleTap) {
        clearPendingTap();
        lastTapRef.current = null;
        const { stage, frame } = geometryRef.current;
        if (!stage.width || !frame.width) return;

        const currentScale = scaleValRef.current;
        if (currentScale >= ZOOM_SNAP_THRESHOLD) {
          animateTransform(MIN_ZOOM, 0, 0, ZOOM_TRANSITION_MS);
          propsRef.current.onZoom(MIN_ZOOM);
        } else {
          const nextZoom = DOUBLE_TAP_ZOOM;
          const nextOffset = computeFocalTranslation({
            oldScale: currentScale,
            newScale: nextZoom,
            oldTx: txValRef.current,
            oldTy: tyValRef.current,
            start: tapPoint,
            end: tapPoint,
            stage,
            frame,
          });
          animateTransform(nextZoom, nextOffset.x, nextOffset.y, ZOOM_TRANSITION_MS);
          propsRef.current.onZoom(nextZoom);
        }
        return;
      }

      lastTapRef.current = { time: now, point: tapPoint };
      clearPendingTap();
      pendingTapTimerRef.current = setTimeout(() => {
        pendingTapTimerRef.current = null;
        lastTapRef.current = null;
        const { stage } = geometryRef.current;
        const action = resolveTapAction(
          tapPoint.x,
          stage.width,
          scaleValRef.current,
          propsRef.current.rtl,
        );
        if (action === 'next') {
          propsRef.current.onNext();
        } else if (action === 'previous') {
          propsRef.current.onPrevious();
        } else {
          propsRef.current.onToggle();
        }
      }, DOUBLE_TAP_DELAY_MS);
    },
    [animateTransform, clearPendingTap],
  );

  // eslint-disable-next-line react-hooks/refs -- PanResponder registers callbacks here. Only touch events read refs.
  const [panResponder] = useState(() =>
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,

      onPanResponderGrant: (event) => {
        measureStageOrigin();
        stopTransformAnimation();

        const touches = event.nativeEvent.touches;
        const count = touches.length;
        const currentScale = scaleValRef.current;
        const tracking = trackingRef.current;
        tracking.active = true;
        tracking.hadMultiTouch = count >= 2;
        tracking.lastTouchCount = count;
        tracking.swipeAxisLocked = null;
        tracking.maxMove = 0;
        tracking.lastReportedZoom = currentScale;

        if (count >= 2) {
          clearPendingTap();
          lastTapRef.current = null;
          const a = toStagePoint(touches[0]);
          const b = toStagePoint(touches[1]);
          tracking.pinch = { ...pinchMetrics(a, b), value: currentScale };
          tracking.startPoint = null;
          tracking.lastFinger = null;
        } else if (count === 1) {
          const finger = toStagePoint(touches[0]);
          tracking.startPoint = finger;
          tracking.startTime = event.nativeEvent.timestamp;
          tracking.lastFinger = finger;
          tracking.pinch = null;
        }
      },

      onPanResponderMove: (event) => {
        const touches = event.nativeEvent.touches;
        const count = touches.length;
        const tracking = trackingRef.current;
        const { stage, frame } = geometryRef.current;

        if (count >= 2) {
          tracking.hadMultiTouch = true;
          clearPendingTap();
          lastTapRef.current = null;

          const a = toStagePoint(touches[0]);
          const b = toStagePoint(touches[1]);
          const next = pinchMetrics(a, b);

          if (!tracking.pinch || tracking.lastTouchCount < 2) {
            // Transitioning from 1 finger (possibly mid-swipe) into 2-finger pinch.
            if (scaleValRef.current < ZOOM_SNAP_THRESHOLD && txValRef.current !== 0) {
              txValRef.current = 0;
              txAnim.setValue(0);
            }
            tracking.pinch = { ...next, value: scaleValRef.current };
            tracking.lastFinger = null;
            tracking.startPoint = null;
            tracking.lastTouchCount = count;
            return;
          }

          const prev = tracking.pinch;
          const nextScale =
            prev.distance > 0 && next.distance > 0
              ? clampPinchZoom((prev.value * next.distance) / prev.distance)
              : scaleValRef.current;

          if (stage.width > 0 && frame.width > 0) {
            const nextOffset = computeFocalTranslation({
              oldScale: prev.value,
              newScale: nextScale,
              oldTx: txValRef.current,
              oldTy: tyValRef.current,
              start: prev.center,
              end: next.center,
              stage,
              frame,
            });
            setTransformImmediate(nextScale, nextOffset.x, nextOffset.y);
          } else {
            scaleValRef.current = nextScale;
            scaleAnim.setValue(nextScale);
          }

          tracking.pinch = { ...next, value: nextScale };
          tracking.lastTouchCount = count;

          if (Math.abs(nextScale - tracking.lastReportedZoom) >= 0.01) {
            tracking.lastReportedZoom = nextScale;
            propsRef.current.onZoom(nextScale);
          }
          return;
        }

        if (count === 1) {
          const finger = toStagePoint(touches[0]);

          // Handle lifting one finger out of a 2-finger pinch cleanly.
          if (tracking.lastTouchCount >= 2 || !tracking.lastFinger) {
            tracking.pinch = null;
            tracking.lastFinger = finger;
            tracking.lastTouchCount = 1;
            return;
          }

          tracking.lastTouchCount = 1;
          const currentScale = scaleValRef.current;

          if (tracking.startPoint) {
            const dist = Math.hypot(
              finger.x - tracking.startPoint.x,
              finger.y - tracking.startPoint.y,
            );
            if (dist > tracking.maxMove) {
              tracking.maxMove = dist;
            }
          }

          if (currentScale >= ZOOM_SNAP_THRESHOLD) {
            if (stage.width > 0 && frame.width > 0) {
              const clamped = clampTranslation(
                txValRef.current + (finger.x - tracking.lastFinger.x),
                tyValRef.current + (finger.y - tracking.lastFinger.y),
                frame,
                stage,
                currentScale,
              );
              txValRef.current = clamped.x;
              tyValRef.current = clamped.y;
              txAnim.setValue(clamped.x);
              tyAnim.setValue(clamped.y);
            }
          } else if (tracking.startPoint) {
            const dx = finger.x - tracking.startPoint.x;
            const dy = finger.y - tracking.startPoint.y;
            if (!tracking.swipeAxisLocked && Math.hypot(dx, dy) > TAP_MAX_DISTANCE) {
              tracking.swipeAxisLocked =
                Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
            }
            if (tracking.swipeAxisLocked === 'x') {
              const dragX = propsRef.current.panel ? 0 : dx * SWIPE_DRAG_DAMPING;
              txValRef.current = dragX;
              txAnim.setValue(dragX);
            }
          }

          tracking.lastFinger = finger;
        }
      },

      onPanResponderRelease: (event, gestureState) => {
        const tracking = trackingRef.current;
        tracking.active = false;
        const currentScale = scaleValRef.current;
        const snappedZoom = clampZoom(currentScale);

        if (tracking.hadMultiTouch) {
          trackingRef.current = createIdleTracking();
          if (snappedZoom === MIN_ZOOM) {
            animateTransform(MIN_ZOOM, 0, 0, SWIPE_SNAP_MS);
          } else {
            const { stage, frame } = geometryRef.current;
            if (stage.width > 0 && frame.width > 0) {
              const clamped = clampTranslation(
                txValRef.current,
                tyValRef.current,
                frame,
                stage,
                snappedZoom,
              );
              setTransformImmediate(snappedZoom, clamped.x, clamped.y);
            }
          }
          if (Math.abs(snappedZoom - propsRef.current.zoom) >= 0.001) {
            propsRef.current.onZoom(snappedZoom);
          }
          return;
        }

        const changed = event.nativeEvent.changedTouches[0];
        const endPoint = changed ? toStagePoint(changed) : tracking.lastFinger;
        const startPoint = tracking.startPoint;
        const duration = event.nativeEvent.timestamp - tracking.startTime;

        const isTap =
          startPoint !== null &&
          endPoint !== null &&
          tracking.maxMove < TAP_MAX_DISTANCE &&
          Math.hypot(endPoint.x - startPoint.x, endPoint.y - startPoint.y) <
            TAP_MAX_DISTANCE &&
          duration < TAP_MAX_DURATION_MS;

        if (isTap && endPoint) {
          trackingRef.current = createIdleTracking();
          if (snappedZoom === MIN_ZOOM && txValRef.current !== 0) {
            animateTransform(MIN_ZOOM, 0, 0, SWIPE_SNAP_MS);
          }
          handleTap(endPoint);
          return;
        }

        if (snappedZoom === MIN_ZOOM && startPoint && endPoint) {
          const dx = endPoint.x - startPoint.x;
          const dy = endPoint.y - startPoint.y;
          const turn = resolveSwipeDirection(
            dx,
            dy,
            gestureState.vx,
            propsRef.current.rtl,
          );
          trackingRef.current = createIdleTracking();
          animateTransform(MIN_ZOOM, 0, 0, SWIPE_SNAP_MS);
          if (turn === 'next') {
            propsRef.current.onNext();
          } else if (turn === 'previous') {
            propsRef.current.onPrevious();
          }
          return;
        }

        trackingRef.current = createIdleTracking();
        if (snappedZoom === MIN_ZOOM && txValRef.current !== 0) {
          animateTransform(MIN_ZOOM, 0, 0, SWIPE_SNAP_MS);
        }
      },

      onPanResponderTerminate: () => {
        const currentScale = clampZoom(scaleValRef.current);
        trackingRef.current = createIdleTracking();
        if (currentScale === MIN_ZOOM) {
          animateTransform(MIN_ZOOM, 0, 0, SWIPE_SNAP_MS);
        }
      },
    }),
  );

  return (
    <View
      ref={stageRef}
      style={styles.stage}
      onLayout={handleStageLayout}
      {...panResponder.panHandlers}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          styles.transformLayer,
          {
            transform: [
              { translateX: txAnim },
              { translateY: tyAnim },
              { scale: scaleAnim },
            ],
          },
        ]}
      >
        <Animated.View
          style={[
            styles.frame,
            layout
              ? {
                  width: layout.frameWidth,
                  height: layout.frameHeight,
                  opacity: 1,
                }
              : styles.hiddenFrame,
          ]}
        >
          <Animated.View
            style={[
              styles.page,
              layout
                ? {
                    width: layout.imageWidth,
                    height: layout.imageHeight,
                    left: layout.imageLeft,
                    top: layout.imageTop,
                  }
                : stageSize,
            ]}
          >
            <ComicImage
              key={uri}
              source={{ uri }}
              transition={0}
              contentFit="fill"
              allowDownscaling={false}
              cachePolicy="none"
              onLoad={handleImageLoad}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  stage: {
    flex: 1,
    overflow: 'hidden',
    backgroundColor: '#101015',
    alignItems: 'center',
    justifyContent: 'center',
  },
  transformLayer: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  frame: {
    position: 'relative',
    overflow: 'hidden',
  },
  hiddenFrame: {
    width: 1,
    height: 1,
    opacity: 0,
  },
  page: {
    position: 'absolute',
  },

});

export default PageStage;
