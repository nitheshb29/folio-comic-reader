import {
  ComicFormatError,
  LIMITS,
  assertDestinationDirectory,
  openSourceFileReadOnly,
  readHandleRange,
} from "./shared";

function asciiDecode(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.byteLength; i++) {
    out += String.fromCharCode(bytes[i] ?? 0);
  }
  return out;
}

function hasPdfHeader(head: Uint8Array): boolean {
  for (let i = 0; i <= head.byteLength - 5; i++) {
    if (
      head[i] === 0x25 &&
      head[i + 1] === 0x50 &&
      head[i + 2] === 0x44 &&
      head[i + 3] === 0x46 &&
      head[i + 4] === 0x2d
    ) {
      return true;
    }
  }
  return false;
}

export async function extractPdfPages(
  uri: string,
  destinationUri: string,
): Promise<string[]> {
  assertDestinationDirectory(destinationUri);
  const { handle, size } = openSourceFileReadOnly(uri);

  try {
    if (size > LIMITS.maxPdfFileBytes) {
      throw new ComicFormatError(
        "file-too-large",
        `PDF file exceeds the maximum allowed size of ${LIMITS.maxPdfFileBytes} bytes.`,
      );
    }

    const head = await readHandleRange(handle, 0, Math.min(size, 1024));
    if (!hasPdfHeader(head)) {
      throw new ComicFormatError(
        "corrupt-file",
        "File does not start with a valid PDF header.",
      );
    }

    // Check the PDF trailer region (last 64 KB) for an encryption dictionary entry.
    const tailSize = Math.min(size, 64 * 1024);
    const tailOffset = size - tailSize;
    const tailText = asciiDecode(
      await readHandleRange(handle, tailOffset, tailSize),
    );
    const trailerIndex = tailText.lastIndexOf("trailer");
    if (trailerIndex !== -1 && /\/Encrypt\b/.test(tailText.slice(trailerIndex))) {
      throw new ComicFormatError(
        "encrypted",
        "Password-protected PDF files are not supported.",
      );
    }

    throw new ComicFormatError(
      "unsupported-format",
      "PDF page rendering is not supported in Expo Go without WebView or a native PDF module. Rendering PDF pages to images requires native PDFKit (iOS) / PdfRenderer (Android) bindings in an Expo development build.",
    );
  } finally {
    handle.close();
  }
}
