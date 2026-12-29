import { importClassicArchive } from "./cbr";
import { extractCbzPages } from "./cbz";
import { extractPdfPages } from "./pdf";
import {
  ComicFormatError,
  LIMITS,
  compareNaturalPaths,
  detectComicFormat,
  getExtension,
  isComicImagePath,
  normalizeArchivePath,
  sniffImageMime,
  type ComicFormat,
  type ComicFormatErrorCode,
} from "./shared";

export {
  ComicFormatError,
  LIMITS,
  compareNaturalPaths,
  detectComicFormat,
  getExtension,
  isComicImagePath,
  normalizeArchivePath,
  sniffImageMime,
  type ComicFormat,
  type ComicFormatErrorCode,
};

export async function extractPages(
  uri: string,
  name: string,
  destinationUri: string,
): Promise<string[]> {
  const format = await detectComicFormat(uri, name);
  switch (format) {
    case "cbz":
      return await extractCbzPages(uri, destinationUri);
    case "cbr":
      return await importClassicArchive(uri, destinationUri);
    case "pdf":
      return await extractPdfPages(uri, destinationUri);
  }
}
