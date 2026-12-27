import { openCbr } from "./format-cbr";
import { openCbz } from "./format-cbz";
import { openPdf } from "./format-pdf";
import {
  ComicFormatError,
  detectComicFormat,
  type ComicFormat,
  type ComicFormatErrorCode,
  type ComicSource,
} from "./format-shared";

export {
  ComicFormatError,
  type ComicFormat,
  type ComicFormatErrorCode,
  type ComicSource,
};

export async function openComic(file: File): Promise<ComicSource> {
  if (!(file instanceof File)) {
    throw new ComicFormatError(
      "unsupported-format",
      "Expected a File instance.",
    );
  }

  const format = await detectComicFormat(file);
  switch (format) {
    case "cbz":
      return await openCbz(file);
    case "cbr":
      return await openCbr(file);
    case "pdf":
      return await openPdf(file);
  }
}
