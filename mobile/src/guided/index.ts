import { scanModel } from "./PanelEngine";
import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { decode as decodeJpeg } from "jpeg-js";

import {
  PANEL_SAMPLE_SIDE,
  detectPanelLayout,
  orderPanels,
  toNormalizedPanels,
  type Panel,
} from "./detector";

export type { Panel };

/**
 * Detect guided comic panels in reading order for a local page image URI.
 * Returns normalized `{ x, y, width, height }` regions in `0..1`, or `[]`
 * when detection is uncertain or fails.
 */
export async function detectPanels(
  uri: string,
  rtl: boolean,
): Promise<Panel[]> {
  if (!uri) return [];

  const releasables: { release?: () => void }[] = [];
  let savedFile: File | undefined;

  try {
    const loadContext = ImageManipulator.manipulate(uri, {
      maxWidth: PANEL_SAMPLE_SIDE,
      maxHeight: PANEL_SAMPLE_SIDE,
    });
    releasables.push(loadContext);

    let imageRef = await loadContext.renderAsync();
    releasables.push(imageRef);

    // Ensure longest side never exceeds PANEL_SAMPLE_SIDE even if a platform
    // decoder only subsamples to a larger power-of-two dimension.
    if (Math.max(imageRef.width, imageRef.height) > PANEL_SAMPLE_SIDE) {
      const resizeContext = ImageManipulator.manipulate(imageRef);
      releasables.push(resizeContext);
      resizeContext.resize(
        imageRef.width >= imageRef.height
          ? { width: PANEL_SAMPLE_SIDE, height: null }
          : { width: null, height: PANEL_SAMPLE_SIDE },
      );
      imageRef = await resizeContext.renderAsync();
      releasables.push(imageRef);
    }

    const saved = await imageRef.saveAsync({
      format: SaveFormat.JPEG,
      compress: 0.95,
    });
    savedFile = new File(saved.uri);

    const model = await scanModel(await savedFile.base64());
    if (model) return toNormalizedPanels(orderPanels(model, rtl));

    const bytes = await savedFile.bytes();
    const decoded = decodeJpeg(bytes, {
      useTArray: true,
      formatAsRGBA: true,
    });

    const layout = detectPanelLayout({
      data: decoded.data,
      width: decoded.width,
      height: decoded.height,
    });
    if (!layout) return [];

    return toNormalizedPanels(orderPanels(layout, rtl));
  } catch {
    return [];
  } finally {
    if (savedFile) {
      try {
        if (savedFile.exists) savedFile.delete();
      } catch {
        // Ignore cache cleanup errors.
      }
    }
    for (let i = releasables.length - 1; i >= 0; i--) {
      try {
        releasables[i].release?.();
      } catch {
        // Ignore native handle release errors.
      }
    }
  }
}
