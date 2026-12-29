import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "io.github.nitheshb29.folio",
  appName: "Folio",
  webDir: "dist",
  server: { hostname: "localhost", androidScheme: "https" },
};

export default config;
