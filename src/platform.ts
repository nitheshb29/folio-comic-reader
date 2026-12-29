import { Capacitor, registerPlugin } from "@capacitor/core";

export const isAndroidApp = Capacitor.getPlatform() === "android";

export const androidPairing = registerPlugin<{
  requestLocalNetwork(): Promise<{ granted: boolean }>;
  copyCode(options: { code: string }): Promise<void>;
}>("FolioPairing");
