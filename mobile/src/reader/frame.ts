type Panel = { x: number; y: number; width: number; height: number };
export type ReaderFrame = { uri: string; panel?: Panel };

export function resolveFrame(
  previous: ReaderFrame | null, uri: string, loaded: boolean,
  guided: boolean, scanning: boolean, panels: Panel[], index: number,
): ReaderFrame | null {
  if (guided && (!loaded || scanning)) return previous;
  if (!loaded) return null;
  const panel = guided ? panels[index] : undefined;
  return previous?.uri === uri && previous.panel === panel ? previous : { uri, panel };
}
