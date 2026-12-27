import { mkdirSync, copyFileSync, cpSync } from "node:fs";
mkdirSync("public/libarchive", { recursive: true });
for (const file of ["worker-bundle.js", "libarchive.wasm"])
  copyFileSync(
    "node_modules/libarchive.js/dist/" + file,
    "public/libarchive/" + file,
  );
copyFileSync("node_modules/libarchive.js/LICENSE", "public/libarchive/LICENSE");
for (const dir of ["wasm", "cmaps", "standard_fonts", "iccs"])
  cpSync("node_modules/pdfjs-dist/" + dir, "public/pdf/" + dir, {
    recursive: true,
  });
