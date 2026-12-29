import type { CapacitorConfig } from "@capacitor/cli";

const config: CapacitorConfig = {
  appId: "io.github.nitheshb29.folio",
  appName: "Folio",
  webDir: "dist",
  backgroundColor: "#faf9f6",
  server: { hostname: "localhost", androidScheme: "https" },
  plugins: {
    SystemBars: {
      insetsHandling: "native",
      initialViewportFitValueHint: "cover",
      style: "LIGHT",
    },
  },
};

export default config;
