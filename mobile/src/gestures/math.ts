export interface Size {
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface NormalizedPanel {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface StageLayout {
  fit: number;
  frameWidth: number;
  frameHeight: number;
  imageWidth: number;
  imageHeight: number;
  imageLeft: number;
  imageTop: number;
}

export type TurnDirection = 'next' | 'previous';
export type TapAction = TurnDirection | 'toggle';

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 5;
export const ZOOM_SNAP_THRESHOLD = 1.01;
export const DOUBLE_TAP_ZOOM = 2.5;
export const PANEL_INSET = 16;
export const SWIPE_MIN_DISTANCE = 60;
export const SWIPE_FLICK_DISTANCE = 28;
export const SWIPE_FLICK_VELOCITY = 0.5;
export const TAP_EDGE_RATIO = 0.2;

const FULL_PAGE_PANEL: NormalizedPanel = { x: 0, y: 0, width: 1, height: 1 };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function clampZoom(value: number): number {
  if (!Number.isFinite(value)) return MIN_ZOOM;
  return value < ZOOM_SNAP_THRESHOLD ? MIN_ZOOM : Math.min(MAX_ZOOM, value);
}

export function clampPinchZoom(value: number): number {
  if (!Number.isFinite(value)) return MIN_ZOOM;
  return clamp(value, MIN_ZOOM, MAX_ZOOM);
}

export function normalizePanel(panel?: NormalizedPanel): {
  rect: NormalizedPanel;
  isGuided: boolean;
} {
  if (!panel) {
    return { rect: FULL_PAGE_PANEL, isGuided: false };
  }
  const { x, y, width, height } = panel;
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return { rect: FULL_PAGE_PANEL, isGuided: false };
  }
  const clampedX = clamp(x, 0, 1);
  const clampedY = clamp(y, 0, 1);
  const clampedWidth = clamp(width, 0, 1 - clampedX);
  const clampedHeight = clamp(height, 0, 1 - clampedY);
  if (clampedWidth <= 0 || clampedHeight <= 0) {
    return { rect: FULL_PAGE_PANEL, isGuided: false };
  }
  return {
    rect: {
      x: clampedX,
      y: clampedY,
      width: clampedWidth,
      height: clampedHeight,
    },
    isGuided: true,
  };
}

export function computeStageLayout(
  stage: Size,
  image: Size,
  panel?: NormalizedPanel,
): StageLayout {
  const { rect, isGuided } = normalizePanel(panel);
  const cropWidth = Math.max(1, image.width * rect.width);
  const cropHeight = Math.max(1, image.height * rect.height);
  const inset = isGuided ? PANEL_INSET : 0;
  const fit = Math.min(
    Math.max(1, stage.width - inset) / cropWidth,
    Math.max(1, stage.height - inset) / cropHeight,
  );
  const imageWidth = image.width * fit;
  const imageHeight = image.height * fit;
  return {
    fit,
    frameWidth: cropWidth * fit,
    frameHeight: cropHeight * fit,
    imageWidth,
    imageHeight,
    imageLeft: rect.x === 0 ? 0 : -rect.x * imageWidth,
    imageTop: rect.y === 0 ? 0 : -rect.y * imageHeight,
  };
}

export function clampTranslation(
  tx: number,
  ty: number,
  frame: Size,
  stage: Size,
  scale: number,
): Point {
  const maxTx = Math.max(0, (frame.width * scale - stage.width) / 2);
  const maxTy = Math.max(0, (frame.height * scale - stage.height) / 2);
  return {
    x: clamp(tx, -maxTx, maxTx) || 0,
    y: clamp(ty, -maxTy, maxTy) || 0,
  };
}

export function computeFocalTranslation(params: {
  oldScale: number;
  newScale: number;
  oldTx: number;
  oldTy: number;
  start: Point;
  end: Point;
  stage: Size;
  frame: Size;
}): Point {
  const { oldScale, newScale, oldTx, oldTy, start, end, stage, frame } = params;
  if (newScale <= MIN_ZOOM || oldScale <= 0) {
    return { x: 0, y: 0 };
  }
  const cx = stage.width / 2;
  const cy = stage.height / 2;
  const ratio = newScale / oldScale;
  const rawTx = end.x - cx - (start.x - cx - oldTx) * ratio;
  const rawTy = end.y - cy - (start.y - cy - oldTy) * ratio;
  return clampTranslation(rawTx, rawTy, frame, stage, newScale);
}

export function pinchMetrics(
  a: Point,
  b: Point,
): { distance: number; center: Point } {
  return {
    distance: Math.hypot(a.x - b.x, a.y - b.y),
    center: {
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2,
    },
  };
}

export function resolveSwipeDirection(
  dx: number,
  dy: number,
  vx: number,
  rtl: boolean,
): TurnDirection | null {
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  const meetsDistance = absDx > Math.max(SWIPE_MIN_DISTANCE, 1.25 * absDy);
  const meetsFlick =
    Math.abs(vx) > SWIPE_FLICK_VELOCITY &&
    absDx > SWIPE_FLICK_DISTANCE &&
    absDx > 1.25 * absDy;
  if (!meetsDistance && !meetsFlick) {
    return null;
  }
  return (dx < 0) !== rtl ? 'next' : 'previous';
}

export function resolveTapAction(
  x: number,
  stageWidth: number,
  zoom: number,
  rtl: boolean,
): TapAction {
  if (zoom >= ZOOM_SNAP_THRESHOLD || stageWidth <= 0) {
    return 'toggle';
  }
  if (x < stageWidth * TAP_EDGE_RATIO) {
    return rtl ? 'next' : 'previous';
  }
  if (x > stageWidth * (1 - TAP_EDGE_RATIO)) {
    return rtl ? 'previous' : 'next';
  }
  return 'toggle';
}
