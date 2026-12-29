export interface PanelBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface Panel {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type PanelLayout =
  | PanelBounds
  | { axis: "rows" | "columns"; children: PanelLayout[] };

export interface PixelImageData {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
}

export const PANEL_SAMPLE_SIDE = 768;

const clamp01 = (n: number) => Math.max(0, Math.min(1, n));

/** Flatten a recursive panel layout tree into reading-order bounding boxes. */
export function orderPanels(
  layout: PanelLayout | null,
  rtl: boolean,
): PanelBounds[] {
  if (!layout) return [];
  if (!("children" in layout)) return [layout];
  const children =
    rtl && layout.axis === "columns"
      ? [...layout.children].reverse()
      : layout.children;
  return children.flatMap((child) => orderPanels(child, rtl));
}

/** Convert normalized `{left, top, right, bottom}` bounds to `{x, y, width, height}`. */
export function toNormalizedPanels(bounds: PanelBounds[]): Panel[] {
  const panels: Panel[] = [];
  for (const box of bounds) {
    const x = clamp01(box.left);
    const y = clamp01(box.top);
    const width = clamp01(box.right) - x;
    const height = clamp01(box.bottom) - y;
    if (width > 0 && height > 0) {
      panels.push({ x, y, width, height });
    }
  }
  return panels;
}

/**
 * Detect comic panels from raw RGBA pixel data using integral-image gutter
 * projections and three-edge frame validation. Returns `null` when the page
 * layout is ambiguous or contains fewer than two panels.
 */
export function detectPanelLayout({
  data,
  width,
  height,
}: PixelImageData): PanelLayout | null {
  if (
    width <= 0 ||
    height <= 0 ||
    Math.min(width, height) < 40 ||
    data.length < width * height * 4
  ) {
    return null;
  }

  function tone(offset: number) {
    const alpha = data[offset + 3] / 255;
    const white = (1 - alpha) * 255;
    const r = data[offset] * alpha + white;
    const g = data[offset + 1] * alpha + white;
    const b = data[offset + 2] * alpha + white;
    const min = Math.min(r, g, b);
    const max = Math.max(r, g, b);
    if (min >= 224 && max - min < 32) return 1;
    if (max <= 25) return -1;
    return 0;
  }

  let dark = 0;
  const stride = width + 1;
  // The integral image gives constant-time ink counts for any row or column.
  const pixels = new Uint32Array(stride * (height + 1));
  for (let x = 0; x < width; x++) {
    dark +=
      Number(tone(x * 4) === -1) +
      Number(tone(((height - 1) * width + x) * 4) === -1);
  }
  for (let y = 1; y < height - 1; y++) {
    dark +=
      Number(tone(y * width * 4) === -1) +
      Number(tone((y * width + width - 1) * 4) === -1);
  }
  // A light gutter can separate artwork that bleeds to the page edges.
  const paper = dark > width + height - 2 ? -1 : 1;

  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += Number(tone((y * width + x) * 4) !== paper);
      pixels[(y + 1) * stride + x + 1] = pixels[y * stride + x + 1] + row;
    }
  }

  function ink(left: number, top: number, right: number, bottom: number) {
    return (
      pixels[bottom * stride + right] -
      pixels[top * stride + right] -
      pixels[bottom * stride + left] +
      pixels[top * stride + left]
    );
  }

  function gutterCuts(
    box: PanelBounds,
    horizontal: boolean,
    interrupted = false,
  ) {
    const start = horizontal ? box.top : box.left;
    const end = horizontal ? box.bottom : box.right;
    const pageLength = horizontal ? height : width;
    const crossLength = horizontal
      ? box.right - box.left
      : box.bottom - box.top;
    const minPanel = Math.round(pageLength * (horizontal ? 0.085 : 0.105));
    const reach = Math.max(6, Math.round(pageLength * 0.022));
    const inkLimit = interrupted ? 0.16 : 0.012;
    const projection = new Float32Array(end - start);
    for (let i = start; i < end; i++) {
      projection[i - start] =
        (horizontal
          ? ink(box.left, i, box.right, i + 1)
          : ink(i, box.top, i + 1, box.bottom)) / crossLength;
    }

    function hasArt(from: number, to: number) {
      for (let i = from; i < to; i++) if (projection[i] >= 0.26) return true;
      return false;
    }

    const cuts: number[] = [];
    let previous = 0;
    for (let i = 0; i < projection.length; ) {
      if (projection[i] > inkLimit) {
        i++;
        continue;
      }
      const gap = i;
      while (i < projection.length && projection[i] <= inkLimit) i++;
      const mid = (gap + i) >> 1;
      if (mid - previous < minPanel || projection.length - mid < minPanel)
        continue;
      // Slightly tilted borders can leave only one nearly clean sample line.
      const narrow =
        !interrupted &&
        projection[gap] <= 0.008 &&
        (projection[gap - 1] ?? 1) <= 0.33 &&
        (projection[i] ?? 1) <= 0.33;
      if (i - gap < 2 && !narrow) continue;
      if (
        !hasArt(Math.max(0, gap - reach), gap) ||
        !hasArt(i, Math.min(projection.length, i + reach))
      )
        continue;
      cuts.push(start + mid);
      previous = mid;
    }
    return cuts;
  }

  function framed(box: PanelBounds) {
    let { left, top, right, bottom } = box;
    while (top < bottom && !ink(left, top, right, top + 1)) top++;
    if (top === bottom) return false;
    while (!ink(left, bottom - 1, right, bottom)) bottom--;
    while (!ink(left, top, left + 1, bottom)) left++;
    while (!ink(right - 1, top, right, bottom)) right--;
    const w = right - left;
    const h = bottom - top;
    if (w < width * 0.12 || h < height * 0.09) return false;

    // Require three straight edges so a faded or bleeding edge can pass without
    // accepting isolated objects and text floating in open background.
    const depth = Math.min(8, Math.max(2, Math.round(Math.min(w, h) * 0.04)));
    let topEdge = 0;
    let bottomEdge = 0;
    let leftEdge = 0;
    let rightEdge = 0;
    for (let i = 0; i < depth; i++) {
      topEdge = Math.max(topEdge, ink(left, top + i, right, top + i + 1));
      bottomEdge = Math.max(
        bottomEdge,
        ink(left, bottom - i - 1, right, bottom - i),
      );
      leftEdge = Math.max(leftEdge, ink(left + i, top, left + i + 1, bottom));
      rightEdge = Math.max(
        rightEdge,
        ink(right - i - 1, top, right - i, bottom),
      );
    }
    const sides = [topEdge / w, bottomEdge / w, leftEdge / h, rightEdge / h];
    return sides.filter((fraction) => fraction >= 0.56).length >= 3;
  }

  let count = 0;
  function split(box: PanelBounds, depth: number): PanelLayout | null {
    const { left, top, right, bottom } = box;
    const rows = gutterCuts(box, true);
    const columns = rows.length ? [] : gutterCuts(box, false);
    if (rows.length || columns.length) {
      if (depth >= 5) return null;
      const horizontal = rows.length > 0;
      const boundaries = horizontal
        ? [top, ...rows, bottom]
        : [left, ...columns, right];
      const children: PanelLayout[] = [];
      for (let i = 1; i < boundaries.length; i++) {
        const start = boundaries[i - 1];
        const end = boundaries[i];
        const child = split(
          horizontal
            ? { ...box, top: start, bottom: end }
            : { ...box, left: start, right: end },
          depth + 1,
        );
        if (!child) return null;
        children.push(child);
      }
      return { axis: horizontal ? "rows" : "columns", children };
    }

    // A likely gutter blocked by dialogue or art makes this region ambiguous.
    if (
      ++count > 12 ||
      !framed(box) ||
      gutterCuts(box, true, true).length ||
      gutterCuts(box, false, true).length
    )
      return null;

    // Adjacent crops overlap slightly so edge details survive uneven gutters.
    const overlap = Math.max(width, height) * 0.004;
    return {
      left: Math.max(0, left - overlap) / width,
      top: Math.max(0, top - overlap) / height,
      right: Math.min(width, right + overlap) / width,
      bottom: Math.min(height, bottom + overlap) / height,
    };
  }

  const layout = split({ left: 0, top: 0, right: width, bottom: height }, 0);
  return count > 1 ? layout : null;
}
