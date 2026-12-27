# Third-party notices

Folio's [Apache-2.0 license](LICENSE) covers the original project code. The third-party components below keep their upstream terms. Versions of npm packages are recorded in `package-lock.json`.

| Component | License and attribution |
| --- | --- |
| [Manrope](https://github.com/sharanda/manrope), packaged by Fontsource | SIL Open Font License 1.1. Copyright and license travel with the font. |
| [zip.js](https://github.com/gildas-lormeau/zip.js) | BSD-3-Clause |
| [hash-wasm](https://github.com/Daninet/hash-wasm) | MIT |
| [idb](https://github.com/jakearchibald/idb) | ISC |
| [jsQR](https://github.com/cozmo/jsQR) | Apache-2.0 |
| [libarchive.js](https://github.com/nika-begiashvili/libarchivejs/tree/v2.0.2) | MIT wrapper. See the additional decoder terms below. |
| [Lucide](https://lucide.dev/license) | ISC and the upstream notices for inherited icons |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) | MIT. Microsoft's license and bundled dependency notices are in `public/licenses/onnxruntime/` in source and `licenses/onnxruntime/` in builds. |
| [PDF.js](https://github.com/mozilla/pdf.js) | Apache-2.0. PDF fonts, character maps, color profiles, and decoder libraries carry the notices shipped in the upstream package. |
| [node-qrcode](https://github.com/soldair/node-qrcode) | MIT |

## CBR decoder

Folio uses the `libarchive.js@2.0.2` worker and WebAssembly binary from npm. The upstream [build script](https://github.com/nika-begiashvili/libarchivejs/blob/v2.0.2/lib/tools/build.sh) and [toolchain configuration](https://github.com/nika-begiashvili/libarchivejs/blob/v2.0.2/lib/tools/docker/Dockerfile) identify the components below. Their notices are in `public/licenses/libarchive/` in source and `licenses/libarchive/` in builds.

- [libarchive 3.7.2](https://github.com/libarchive/libarchive/blob/v3.7.2/COPYING)
- [zlib 1.3](https://github.com/madler/zlib/blob/v1.3/LICENSE) and [bzip2 1.0.8](https://github.com/libarchive/bzip2/blob/bzip2-1.0.8/LICENSE)
- [XZ Utils 5.2.11](https://github.com/tukaani-project/xz/blob/v5.2.11/COPYING) for liblzma
- [OpenSSL 1.0.2s](https://github.com/openssl/openssl/blob/OpenSSL_1_0_2s/LICENSE)
- [Emscripten](https://github.com/emscripten-core/emscripten/blob/3619a4ccc0caf429721179071c1f2c52c47e961c/LICENSE) and its [musl notices](https://github.com/emscripten-core/emscripten/blob/3619a4ccc0caf429721179071c1f2c52c47e961c/system/lib/libc/musl/COPYRIGHT)

This product includes software developed by the OpenSSL Project for use in the OpenSSL Toolkit (http://www.openssl.org/). This product includes cryptographic software written by Eric Young (eay@cryptsoft.com).

## Guided reading model

The browser loads the ONNX panel and speech-bubble model from [Gunnm92/comic-panel-bubble-detection-yolo13n](https://huggingface.co/Gunnm92/comic-panel-bubble-detection-yolo13n/tree/891e15bc042279aab8718861e514805ec2dd23bd). The publisher declares Apache-2.0 at the revision Folio uses. The model weights are downloaded directly by the browser and are separate from the repository and web build.

## Notices in web builds

- `dist/licenses/` contains the Folio license, this inventory, the native decoder notices, and the ONNX Runtime notices.
- `dist/licenses/npm/` contains notice files from installed, non-optional runtime npm packages. The ONNX Runtime notices above are supplied separately because the npm packages omit those files.
- `dist/libarchive/LICENSE` preserves the JavaScript wrapper license. The PDF.js component notices travel alongside the resources under `dist/pdf/`.

When changing bundled dependencies or assets, review their upstream notices at the new version and keep applicable terms with the distributed files.
