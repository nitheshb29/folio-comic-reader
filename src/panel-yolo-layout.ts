import type { Panel, PanelLayout } from "./panel-detector";

export const YOLO_SIZE = 640;

export interface Letterbox {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Detection {
  box: Panel;
  score: number;
}

interface Group {
  box: Panel;
  layout: PanelLayout;
}

function area(box: Panel) {
  return (box.right - box.left) * (box.bottom - box.top);
}

function intersection(a: Panel, b: Panel) {
  return (
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
  );
}

function union(a: Panel, b: Panel): Panel {
  return {
    left: Math.min(a.left, b.left),
    top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
  };
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));

function suppressOverlaps(detections: Detection[]) {
  const kept: Detection[] = [];
  for (const detection of detections.sort((a, b) => b.score - a.score)) {
    const box = detection.box;
    if (
      kept.some(({ box: other }) => {
        const shared = intersection(box, other);
        return shared / (area(box) + area(other) - shared) > 0.5;
      })
    )
      continue;
    kept.push(detection);
  }
  return kept.map(({ box }) => box);
}

function arrange(groups: Group[]): PanelLayout | null {
  if (groups.length === 1) return groups[0].layout;

  // Prefer a shared row break. A column break can then group stacked panels
  // beside a tall one. Use uncropped boxes so balloons cannot change the order.
  for (const axis of ["rows", "columns"] as const) {
    const start = axis === "rows" ? "top" : "left";
    const end = axis === "rows" ? "bottom" : "right";
    const sorted = [...groups].sort((a, b) => a.box[start] - b.box[start]);
    const sections: Group[][] = [[sorted[0]]];
    let edge = sorted[0].box;
    for (const group of sorted.slice(1)) {
      // Predicted borders can overlap a little where the printed gutters are thin.
      const box = group.box;
      const sharedWidth =
        Math.min(edge.right, box.right) - Math.max(edge.left, box.left);
      const aligned =
        axis === "rows" &&
        sharedWidth >=
          0.68 * Math.min(edge.right - edge.left, box.right - box.left);
      // Aligned wide panels sometimes have intentionally overlapping frames.
      const overlap = aligned
        ? Math.max(
            0.027,
            Math.min(
              0.055,
              0.28 * Math.min(edge.bottom - edge.top, box.bottom - box.top),
            ),
          )
        : 0.027;
      if (box[start] >= edge[end] - overlap) {
        sections.push([group]);
        edge = box;
      } else {
        sections.at(-1)!.push(group);
        if (box[end] > edge[end]) edge = box;
      }
    }
    if (sections.length < 2) continue;
    const children = sections.map(arrange);
    if (children.every((child) => child !== null)) return { axis, children };
  }
  return null;
}

/** Decode the model's [1, 6, anchors] output into normalized reading regions. */
export function yoloLayout(
  predictions: Float32Array,
  { x, y, width, height }: Letterbox,
): PanelLayout | null {
  const anchors = predictions.length / 6;
  if (!Number.isInteger(anchors)) return null;
  const panelHits: Detection[] = [];
  const bubbleHits: Detection[] = [];
  for (let i = 0; i < anchors; i++) {
    const panel = predictions[4 * anchors + i];
    const bubble = predictions[5 * anchors + i];
    if (panel < 0.4 && bubble < 0.45) continue;
    const cx = predictions[i] - x;
    const cy = predictions[anchors + i] - y;
    const w = predictions[2 * anchors + i];
    const h = predictions[3 * anchors + i];
    const box = {
      left: clamp((cx - w / 2) / width),
      top: clamp((cy - h / 2) / height),
      right: clamp((cx + w / 2) / width),
      bottom: clamp((cy + h / 2) / height),
    };
    const size = area(box);
    if (
      panel >= 0.4 &&
      size >= 0.009 &&
      box.right - box.left >= 0.05 &&
      box.bottom - box.top >= 0.05
    ) {
      panelHits.push({ box, score: panel });
    }
    if (bubble >= 0.45 && size >= 0.0002)
      bubbleHits.push({ box, score: bubble });
  }

  const boxes = suppressOverlaps(panelHits);
  if (boxes.length < 2 || boxes.length > 12) return null;

  const frames = new Map(boxes.map((box) => [box, box]));
  for (const bubble of suppressOverlaps(bubbleHits)) {
    const bubbleArea = area(bubble);
    let owner: Panel | undefined;
    let bestCoverage = 0;
    for (const box of boxes) {
      const coverage = intersection(bubble, box) / bubbleArea;
      if (
        coverage > bestCoverage + 0.04 ||
        (owner && coverage >= bestCoverage - 0.04 && area(box) < area(owner))
      ) {
        owner = box;
        bestCoverage = coverage;
      }
    }
    if (!owner || bestCoverage < 0.15) return null;
    frames.set(owner, union(frames.get(owner)!, bubble));
  }

  const children = new Map<Panel, Panel[]>();
  const roots: Panel[] = [];
  for (const box of boxes) {
    const parent = boxes
      .filter(
        (other) =>
          area(box) <= area(other) * 0.55 &&
          intersection(box, other) >= area(box) * 0.8,
      )
      .sort((a, b) => area(a) - area(b))[0];
    if (!parent) roots.push(box);
    else children.set(parent, [...(children.get(parent) ?? []), box]);
  }

  function group(box: Panel): Group | null {
    const frame = frames.get(box)!;
    const padded = {
      left: clamp(frame.left - 0.012),
      top: clamp(frame.top - 0.004),
      right: clamp(frame.right + 0.012),
      bottom: clamp(frame.bottom + 0.004),
    };
    // Split narrow gutters without trimming a speech bubble that crosses the border.
    for (const other of boxes) {
      if (other === box) continue;
      if (other.left < box.right && other.right > box.left) {
        if (other.top >= frame.bottom)
          padded.bottom = Math.min(
            padded.bottom,
            (frame.bottom + other.top) / 2,
          );
        if (other.bottom <= frame.top)
          padded.top = Math.max(padded.top, (frame.top + other.bottom) / 2);
      }
      if (other.top < box.bottom && other.bottom > box.top) {
        if (other.left >= frame.right)
          padded.right = Math.min(padded.right, (frame.right + other.left) / 2);
        if (other.right <= frame.left)
          padded.left = Math.max(padded.left, (frame.left + other.right) / 2);
      }
    }
    const insets = children.get(box);
    if (!insets) return { box, layout: padded };
    const nested = insets.map(group);
    if (!nested.every((item) => item !== null)) return null;
    const sequence = arrange(nested);
    if (!sequence) return null;
    // Insets near the top can be encountered from the leading edge of the
    // parent. Lower insets follow the main scene in either reading direction.
    const inset = insets[0];
    if (
      insets.length === 1 &&
      inset.top - box.top <= (box.bottom - box.top) * 0.16
    ) {
      const leadingLeft = inset.left + inset.right < box.left + box.right;
      return {
        box,
        layout: {
          axis: "columns",
          children: leadingLeft ? [sequence, padded] : [padded, sequence],
        },
      };
    }
    return { box, layout: { axis: "rows", children: [padded, sequence] } };
  }

  const groups = roots.map(group);
  return groups.every((item) => item !== null) ? arrange(groups) : null;
}
