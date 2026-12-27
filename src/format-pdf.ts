import {
  GlobalWorkerOptions,
  PDFDataRangeTransport,
  PasswordException,
  getDocument,
  type PDFDocumentLoadingTask,
  type PDFDocumentProxy,
  type RenderTask,
} from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import {
  ComicFormatError,
  LIMITS,
  assertNotClosed,
  assertPageIndex,
  assertValidWidth,
  getErrorMessage,
  type ComicSource,
} from "./format-shared";

let pdfWorkerConfigured = false;

function ensurePdfWorker(): void {
  if (pdfWorkerConfigured) {
    return;
  }
  GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  pdfWorkerConfigured = true;
}

class FileRangeTransport extends PDFDataRangeTransport {
  private readonly file: File;
  private aborted = false;

  constructor(
    file: File,
    initialData: Uint8Array | null,
    progressiveDone: boolean,
  ) {
    super(file.size, initialData, progressiveDone);
    this.file = file;
  }

  override requestDataRange(begin: number, end: number): void {
    if (this.aborted) {
      return;
    }
    const clampedBegin = Math.max(0, Math.min(begin, this.file.size));
    const clampedEnd = Math.max(clampedBegin, Math.min(end, this.file.size));
    void this.file
      .slice(clampedBegin, clampedEnd)
      .arrayBuffer()
      .then((buffer) => {
        if (this.aborted) {
          return;
        }
        this.onDataRange(clampedBegin, new Uint8Array(buffer));
      })
      .catch(() => {
        if (this.aborted) {
          return;
        }
        this.onDataRange(clampedBegin, null);
      });
  }

  override abort(): void {
    this.aborted = true;
  }
}

function mapPdfError(
  error: unknown,
  fallbackMessage: string,
): ComicFormatError {
  if (error instanceof ComicFormatError) {
    return error;
  }
  if (error instanceof PasswordException) {
    return new ComicFormatError(
      "encrypted",
      "Password-protected PDF files are not supported.",
      { cause: error },
    );
  }
  const message = getErrorMessage(error);
  if (/password/i.test(message)) {
    return new ComicFormatError(
      "encrypted",
      "Password-protected PDF files are not supported.",
      { cause: error },
    );
  }
  return new ComicFormatError(
    "corrupt-file",
    `${fallbackMessage}: ${message}`,
    {
      cause: error,
    },
  );
}

function computeBoundedScale(
  baseWidth: number,
  baseHeight: number,
  requestedWidth: number,
): number {
  const safeBaseWidth = Math.max(1, baseWidth);
  const safeBaseHeight = Math.max(1, baseHeight);
  const clampedTargetWidth = Math.max(
    1,
    Math.min(requestedWidth, LIMITS.maxPdfCanvasSide),
  );

  let scale = clampedTargetWidth / safeBaseWidth;
  const maxSide = Math.max(safeBaseWidth, safeBaseHeight);
  if (maxSide * scale > LIMITS.maxPdfCanvasSide) {
    scale = LIMITS.maxPdfCanvasSide / maxSide;
  }
  const pixelArea = safeBaseWidth * scale * safeBaseHeight * scale;
  if (pixelArea > LIMITS.maxPdfCanvasPixels) {
    scale *= Math.sqrt(LIMITS.maxPdfCanvasPixels / pixelArea);
  }
  return scale;
}

async function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(
          new ComicFormatError(
            "corrupt-file",
            "Failed to encode rendered PDF page.",
          ),
        );
      }
    }, "image/png");
  });
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

export async function openPdf(file: File): Promise<ComicSource> {
  if (file.size > LIMITS.maxPdfFileBytes) {
    throw new ComicFormatError(
      "file-too-large",
      `PDF file exceeds the maximum allowed size of ${LIMITS.maxPdfFileBytes} bytes.`,
    );
  }

  ensurePdfWorker();

  let initialData: Uint8Array | null = null;
  try {
    const initialEnd = Math.min(file.size, LIMITS.pdfRangeChunkSize);
    initialData = new Uint8Array(await file.slice(0, initialEnd).arrayBuffer());
  } catch (error) {
    throw mapPdfError(error, "Failed to read PDF header");
  }

  const progressiveDone = file.size <= LIMITS.pdfRangeChunkSize;
  const rangeTransport = new FileRangeTransport(
    file,
    initialData,
    progressiveDone,
  );
  const loadingTask: PDFDocumentLoadingTask = getDocument({
    range: rangeTransport,
    wasmUrl: "/pdf/wasm/",
    cMapUrl: "/pdf/cmaps/",
    standardFontDataUrl: "/pdf/standard_fonts/",
    iccUrl: "/pdf/iccs/",
    rangeChunkSize: LIMITS.pdfRangeChunkSize,
    disableAutoFetch: !progressiveDone,
    disableStream: true,
    useSystemFonts: true,
    disableFontFace: false,
    enableXfa: false,
    maxImageSize: 50_000_000,
    canvasMaxAreaInBytes: LIMITS.maxPdfCanvasPixels * 4,
  });

  let pdf: PDFDocumentProxy;
  try {
    pdf = await loadingTask.promise;
  } catch (error) {
    rangeTransport.abort();
    await loadingTask.destroy().catch(() => undefined);
    throw mapPdfError(error, "Failed to open PDF document");
  }

  if (pdf.numPages <= 0) {
    rangeTransport.abort();
    await loadingTask.destroy().catch(() => undefined);
    throw new ComicFormatError("no-pages", "PDF document contains no pages.");
  }

  if (pdf.numPages > LIMITS.maxPages) {
    rangeTransport.abort();
    await loadingTask.destroy().catch(() => undefined);
    throw new ComicFormatError(
      "too-many-pages",
      `PDF document has more than ${LIMITS.maxPages} pages.`,
    );
  }

  let closed = false;
  const activeRenders = new Set<RenderTask>();

  return {
    count: pdf.numPages,
    async page(index: number, width: number): Promise<Blob> {
      assertNotClosed(closed);
      assertPageIndex(index, pdf.numPages);
      assertValidWidth(width);

      if (typeof document === "undefined") {
        throw new ComicFormatError(
          "unsupported-format",
          "PDF page rendering requires a browser canvas environment.",
        );
      }

      const pageProxy = await pdf.getPage(index + 1).catch((error: unknown) => {
        throw mapPdfError(error, `Failed to load PDF page ${index + 1}`);
      });

      const canvas = document.createElement("canvas");
      let renderTask: RenderTask | null = null;
      try {
        assertNotClosed(closed);
        const baseViewport = pageProxy.getViewport({ scale: 1 });
        const scale = computeBoundedScale(
          baseViewport.width,
          baseViewport.height,
          width,
        );
        const viewport = pageProxy.getViewport({ scale });

        const targetWidth = Math.max(
          1,
          Math.min(LIMITS.maxPdfCanvasSide, Math.round(viewport.width)),
        );
        const targetHeight = Math.max(
          1,
          Math.min(LIMITS.maxPdfCanvasSide, Math.round(viewport.height)),
        );
        canvas.width = targetWidth;
        canvas.height = targetHeight;

        const ctx = canvas.getContext("2d", { alpha: false });
        if (!ctx) {
          throw new ComicFormatError(
            "corrupt-file",
            "Failed to acquire 2D canvas context for PDF render.",
          );
        }
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, targetWidth, targetHeight);

        renderTask = pageProxy.render({
          canvas,
          viewport,
          background: "#ffffff",
        });
        activeRenders.add(renderTask);
        await renderTask.promise;
        assertNotClosed(closed);

        const blob = await canvasToPngBlob(canvas);
        if (blob.size > LIMITS.maxPageBlobBytes) {
          throw new ComicFormatError(
            "page-too-large",
            `Rendered PDF page ${index + 1} exceeds the maximum allowed size of ${LIMITS.maxPageBlobBytes} bytes.`,
          );
        }
        return blob;
      } catch (error) {
        if (closed) {
          throw new ComicFormatError(
            "closed",
            "Comic source was closed while rendering a PDF page.",
            {
              cause: error,
            },
          );
        }
        throw mapPdfError(error, `Failed to render PDF page ${index + 1}`);
      } finally {
        if (renderTask) {
          activeRenders.delete(renderTask);
        }
        releaseCanvas(canvas);
        pageProxy.cleanup();
      }
    },
    async close(): Promise<void> {
      if (closed) {
        return;
      }
      closed = true;
      for (const task of activeRenders) {
        try {
          task.cancel();
        } catch {
          // Ignore cancellation races.
        }
      }
      activeRenders.clear();
      rangeTransport.abort();
      await loadingTask.destroy().catch(() => undefined);
    },
  };
}
