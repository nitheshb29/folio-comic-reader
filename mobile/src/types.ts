export interface Book {
  id: string;
  title: string;
  coverUri: string;
  /** Zero-based page index. */
  page: number;
  pageCount: number;
  updatedAt: number;
  pages: string[];
  rtl?: boolean;
  guided?: boolean;
}
