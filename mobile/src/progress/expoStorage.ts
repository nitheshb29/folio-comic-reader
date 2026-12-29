import { Directory, File, Paths } from "expo-file-system";
import { createBaselineStore } from "./baselines";
import { createPreferencesStore } from "./preferences";
import type {
  PreferencesStore,
  ProgressBaselineStore,
  TextFileAdapter,
} from "./types";

export const DEFAULT_FOLIO_STORAGE_DIR = "folio";
export const DEFAULT_PREFERENCES_FILE = "preferences.json";
export const DEFAULT_BASELINES_FILE = "progress-baselines.json";

export interface ExpoFileStorageOptions {
  directoryName?: string;
  fileName?: string;
}

/**
 * Creates a `TextFileAdapter` backed by `expo-file-system` inside `Paths.document`.
 */
export function createExpoFileAdapter(
  directoryName = DEFAULT_FOLIO_STORAGE_DIR,
  fileName = DEFAULT_PREFERENCES_FILE,
): TextFileAdapter {
  const getTargets = () => {
    const dir = new Directory(Paths.document, directoryName);
    const file = new File(dir, fileName);
    return { dir, file };
  };

  return {
    async readText(): Promise<string | null> {
      const { file } = getTargets();
      if (!file.exists) {
        return null;
      }
      return file.text();
    },

    async writeText(content: string): Promise<void> {
      const { dir, file } = getTargets();
      dir.create({ intermediates: true, idempotent: true });
      if (!file.exists) {
        file.create({ intermediates: true, overwrite: true });
      }
      await file.write(content);
    },

    async delete(): Promise<void> {
      const { file } = getTargets();
      if (file.exists) {
        file.delete();
      }
    },
  };
}

/**
 * Creates a persistent `PreferencesStore` stored in `Paths.document/folio/preferences.json`.
 */
export function createExpoPreferencesStore(
  options: ExpoFileStorageOptions = {},
): PreferencesStore {
  return createPreferencesStore(
    createExpoFileAdapter(
      options.directoryName ?? DEFAULT_FOLIO_STORAGE_DIR,
      options.fileName ?? DEFAULT_PREFERENCES_FILE,
    ),
  );
}

/**
 * Creates a persistent `ProgressBaselineStore` stored in `Paths.document/folio/progress-baselines.json`.
 */
export function createExpoBaselineStore(
  options: ExpoFileStorageOptions = {},
): ProgressBaselineStore & {
  getAll(): Promise<Record<string, { rev: number; page: number }>>;
  clear(): Promise<void>;
} {
  return createBaselineStore(
    createExpoFileAdapter(
      options.directoryName ?? DEFAULT_FOLIO_STORAGE_DIR,
      options.fileName ?? DEFAULT_BASELINES_FILE,
    ),
  );
}
