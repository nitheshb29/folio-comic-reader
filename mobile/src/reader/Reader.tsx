import React, { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, StyleSheet, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { ensurePage } from "../formats/cbr";
import { resolveFrame, type ReaderFrame } from "./frame";
import { PageStage } from "../gestures";
import { PanelEngine } from "../guided/PanelEngine";
import { detectPanels } from "../guided";
import type { Book } from "../types";
import { PageJumpModal } from "./PageJumpModal";
import { ReaderFooter, ReaderHeader } from "./ReaderToolbars";

export interface ReaderProps {
  book: Book;
  onBack: () => void;
  onChange: (book: Book) => void;
}

interface NormalizedPanel {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface PausedGuide {
  page: number;
  rtl: boolean;
  panels: NormalizedPanel[];
  index: number;
}

const MAX_PANEL_CACHE = 96;

function clampZoom(value: number): number {
  if (!Number.isFinite(value) || value < 1.01) return 1;
  return Math.min(5, value);
}

function clampPage(page: number, count: number): number {
  if (count <= 0 || !Number.isFinite(page)) return 0;
  return Math.max(0, Math.min(count - 1, Math.trunc(page)));
}

function findMatchingPanelIndex(
  panels: NormalizedPanel[],
  target: NormalizedPanel | undefined,
): number {
  if (!target || panels.length === 0) return 0;
  const eps = 1e-4;
  const index = panels.findIndex(
    (p) =>
      Math.abs(p.x - target.x) < eps &&
      Math.abs(p.y - target.y) < eps &&
      Math.abs(p.width - target.width) < eps &&
      Math.abs(p.height - target.height) < eps,
  );
  return index >= 0 ? index : 0;
}

/**
 * Full-screen comic reader supporting page navigation, RTL mode, zoom,
 * page picker modal, and guided panel-by-panel reading.
 */
export function Reader({ book, onBack, onChange }: ReaderProps) {
  const insets = useSafeAreaInsets();
  const totalPages = book.pages.length > 0 ? book.pages.length : book.pageCount;

  const [page, setPage] = useState(() => clampPage(book.page, totalPages));
  const [rtl, setRtl] = useState(() => Boolean(book.rtl));
  const [guided, setGuided] = useState(() => Boolean(book.guided));
  const [zoom, setZoom] = useState(1);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [pickerOpen, setPickerOpen] = useState(false);

  const [panels, setPanels] = useState<NormalizedPanel[]>([]);
  const [panelIndex, setPanelIndex] = useState(0);
  const [scanning, setScanning] = useState(() => Boolean(book.guided));

  const mountedRef = useRef(true);
  const scanIdRef = useRef(0);
  const pausedGuideRef = useRef<PausedGuide | undefined>(undefined);
  const panelCacheRef = useRef(new Map<string, NormalizedPanel[]>());
  const prevBookRef = useRef(book);
  const bookRef = useRef(book);
  React.useLayoutEffect(() => {
    bookRef.current = book;
  });

  const latestStateRef = useRef({
    page,
    rtl,
    guided,
    zoom,
    scanning,
    panels,
    panelIndex,
    totalPages,
  });
  React.useLayoutEffect(() => {
    latestStateRef.current = {
      page,
      rtl,
      guided,
      zoom,
      scanning,
      panels,
      panelIndex,
      totalPages,
    };
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const cachePanelResult = useCallback(
    (uri: string, isRtl: boolean, result: NormalizedPanel[]) => {
      const key = `${uri}|${isRtl ? "rtl" : "ltr"}`;
      const cache = panelCacheRef.current;
      if (cache.size >= MAX_PANEL_CACHE) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      cache.set(key, result);
    },
    [],
  );

  const runPanelScan = useCallback(
    (
      targetPage: number,
      targetRtl: boolean,
      options?: { fromEnd?: boolean; matchPanel?: NormalizedPanel },
    ) => {
      const uri = bookRef.current.pages[targetPage] ?? "";
      const id = ++scanIdRef.current;
      if (!uri) {
        setScanning(false);
        setPanels([]);
        setPanelIndex(0);
        return;
      }

      const cacheKey = `${uri}|${targetRtl ? "rtl" : "ltr"}`;
      const cached = panelCacheRef.current.get(cacheKey);
      if (cached !== undefined) {
        setScanning(false);
        setPanels(cached);
        setPanelIndex(
          options?.matchPanel
            ? findMatchingPanelIndex(cached, options.matchPanel)
            : options?.fromEnd && cached.length > 0
              ? cached.length - 1
              : 0,
        );
        return;
      }

      setScanning(true);
      setPanels([]);
      setPanelIndex(0);

      void ensurePage(uri, targetPage).then(() => detectPanels(uri, targetRtl))
        .then((detected) => {
          if (!mountedRef.current || id !== scanIdRef.current) return;
          const normalized = Array.isArray(detected) ? detected : [];
          cachePanelResult(uri, targetRtl, normalized);
          setPanels(normalized);
          setPanelIndex(
            options?.matchPanel
              ? findMatchingPanelIndex(normalized, options.matchPanel)
              : options?.fromEnd && normalized.length > 0
                ? normalized.length - 1
                : 0,
          );
          setScanning(false);
        })
        .catch(() => {
          if (!mountedRef.current || id !== scanIdRef.current) return;
          setScanning(false);
          setPanels([]);
          setPanelIndex(0);
        });
    },
    [cachePanelResult],
  );

  // Run initial guided scan if book opens in guided mode.
  const initialScanDoneRef = useRef(false);
  useEffect(() => {
    if (!initialScanDoneRef.current) {
      initialScanDoneRef.current = true;
      if (Boolean(book.guided)) {
        runPanelScan(clampPage(book.page, totalPages), Boolean(book.rtl));
      }
    }
  }, [book.guided, book.page, book.rtl, runPanelScan, totalPages]);

  // Sync external prop changes (new book or external progress/settings update).
  useEffect(() => {
    const prev = prevBookRef.current;
    prevBookRef.current = book;
    const state = latestStateRef.current;

    if (book.id !== prev.id) {
      scanIdRef.current++;
      pausedGuideRef.current = undefined;
      const nextPage = clampPage(book.page, totalPages);
      const nextRtl = Boolean(book.rtl);
      const nextGuided = Boolean(book.guided);
      setPage(nextPage);
      setRtl(nextRtl);
      setGuided(nextGuided);
      setZoom(1);
      setPickerOpen(false);
      setScanning(false);
      setPanels([]);
      setPanelIndex(0);
      if (nextGuided) {
        runPanelScan(nextPage, nextRtl);
      }
      return;
    }

    const nextPage =
      book.page !== prev.page ? clampPage(book.page, totalPages) : state.page;
    const nextRtl =
      Boolean(book.rtl) !== Boolean(prev.rtl) ? Boolean(book.rtl) : state.rtl;
    const nextGuided =
      Boolean(book.guided) !== Boolean(prev.guided)
        ? Boolean(book.guided)
        : state.guided;

    if (nextPage !== state.page) {
      pausedGuideRef.current = undefined;
      setPage(nextPage);
      setZoom(1);
      if (nextGuided) {
        runPanelScan(nextPage, nextRtl);
      } else {
        scanIdRef.current++;
        setScanning(false);
        setPanels([]);
        setPanelIndex(0);
      }
    } else if (nextRtl !== state.rtl) {
      pausedGuideRef.current = undefined;
      const currentPanel = state.panels[state.panelIndex];
      setRtl(nextRtl);
      if (nextGuided) {
        runPanelScan(nextPage, nextRtl, { matchPanel: currentPanel });
      }
    } else if (nextGuided !== state.guided) {
      setGuided(nextGuided);
      setZoom(1);
      if (nextGuided) {
        runPanelScan(nextPage, nextRtl);
      } else {
        scanIdRef.current++;
        setScanning(false);
        setPanels([]);
        setPanelIndex(0);
      }
    }
  }, [book, runPanelScan, totalPages]);

  const emitChange = useCallback(
    (patch: Partial<Pick<Book, "page" | "rtl" | "guided">>) => {
      const nextBook: Book = {
        ...bookRef.current,
        page: patch.page ?? latestStateRef.current.page,
        rtl: patch.rtl ?? latestStateRef.current.rtl,
        guided: patch.guided ?? latestStateRef.current.guided,
        updatedAt: Date.now(),
      };
      onChange(nextBook);
    },
    [onChange],
  );

  const showPage = useCallback(
    (targetIndex: number, fromEnd = false) => {
      const state = latestStateRef.current;
      if (state.totalPages <= 0) return;
      const clamped = clampPage(targetIndex, state.totalPages);
      pausedGuideRef.current = undefined;
      setPage(clamped);
      setZoom(1);

      if (state.guided) {
        runPanelScan(clamped, state.rtl, { fromEnd });
      } else {
        scanIdRef.current++;
        setScanning(false);
        setPanels([]);
        setPanelIndex(0);
      }

      if (clamped !== state.page) {
        emitChange({ page: clamped });
      }
    },
    [emitChange, runPanelScan],
  );

  const turn = useCallback(
    (delta: number) => {
      const state = latestStateRef.current;
      if (state.scanning || state.totalPages <= 0) return;

      const step = state.panelIndex + delta;
      if (state.guided && step >= 0 && step < state.panels.length) {
        setPanelIndex(step);
        setZoom(1);
        return;
      }

      const nextPage = state.page + delta;
      if (nextPage < 0 || nextPage >= state.totalPages) return;
      showPage(nextPage, delta < 0);
    },
    [showPage],
  );

  const handleToggleDirection = useCallback(() => {
    const state = latestStateRef.current;
    const nextRtl = !state.rtl;
    pausedGuideRef.current = undefined;
    const currentPanel = state.panels[state.panelIndex];
    setRtl(nextRtl);
    if (state.guided) {
      runPanelScan(state.page, nextRtl, { matchPanel: currentPanel });
    }
    emitChange({ rtl: nextRtl });
  }, [emitChange, runPanelScan]);

  const handleToggleGuide = useCallback(() => {
    const state = latestStateRef.current;
    if (state.totalPages <= 0) return;
    const nextGuided = !state.guided;
    setGuided(nextGuided);
    setZoom(1);

    if (nextGuided) {
      const paused = pausedGuideRef.current;
      pausedGuideRef.current = undefined;
      if (paused && paused.page === state.page && paused.rtl === state.rtl) {
        scanIdRef.current++;
        setScanning(false);
        setPanels(paused.panels);
        setPanelIndex(paused.index);
      } else {
        runPanelScan(state.page, state.rtl);
      }
    } else {
      if (!state.scanning) {
        pausedGuideRef.current = {
          page: state.page,
          rtl: state.rtl,
          panels: state.panels,
          index: state.panelIndex,
        };
      } else {
        pausedGuideRef.current = undefined;
      }
      scanIdRef.current++;
      setScanning(false);
      setPanels([]);
      setPanelIndex(0);
    }

    emitChange({ guided: nextGuided });
  }, [emitChange, runPanelScan]);

  const handleZoom = useCallback((value: number) => {
    if (latestStateRef.current.scanning) return;
    setZoom(clampZoom(value));
  }, []);

  const handleToggleControls = useCallback(() => {
    setControlsVisible((v) => !v);
  }, []);

  const handleBack = useCallback(() => {
    scanIdRef.current++;
    onBack();
  }, [onBack]);

  // Stable callbacks for PageStage so gesture responders never hold stale closures.
  const handleNext = useCallback(() => turn(1), [turn]);
  const handlePrevious = useCallback(() => turn(-1), [turn]);
  const handleZoomIn = useCallback(
    () => handleZoom(latestStateRef.current.zoom + 0.5),
    [handleZoom],
  );
  const handleZoomOut = useCallback(
    () => handleZoom(latestStateRef.current.zoom - 0.5),
    [handleZoom],
  );
  const handleFit = useCallback(() => handleZoom(1), [handleZoom]);

  const currentUri = book.pages[page] ?? "";
  const [loaded, setLoaded] = useState({uri:"", error:""});
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    ensurePage(currentUri, page).then(() => {
      if (!active) return;
      setLoaded({uri:currentUri, error:""});
      const next = book.pages[page + 1];
      if (next) timer = setTimeout(() => {
        void ensurePage(next, page + 1).catch(() => {});
      }, 500);
    }).catch(error => {
      if (active) setLoaded({uri:currentUri, error:String(error)});
    });
    return () => {active = false; clearTimeout(timer);};
  }, [currentUri, page, book.pages]);
  // Keep the last committed crop until both the page and its scan are ready.
  const [presented, setPresented] = useState<ReaderFrame | null>(null);
  const ready = loaded.uri === currentUri && !loaded.error;
  const frame = resolveFrame(presented, currentUri, ready, guided, scanning, panels, panelIndex);
  if (frame !== presented) setPresented(frame);

  return (
    <View style={styles.root}>
      <PanelEngine />
      <StatusBar style="light" hidden={!controlsVisible} />

      {controlsVisible && (
        <ReaderHeader
          title={book.title}
          rtl={rtl}
          insets={insets}
          onBack={handleBack}
          onToggleDirection={handleToggleDirection}
        />
      )}

      <View style={styles.stage}>
        {loaded.uri === currentUri && loaded.error ? (
          <Text style={{color:"white",padding:24}}>{loaded.error}</Text>
        ) : !presented || (!guided && !ready) ? (
          <ActivityIndicator style={{flex:1}} color="white" />
        ) : <PageStage
          uri={presented.uri}
          zoom={zoom}
          onZoom={handleZoom}
          onNext={handleNext}
          onPrevious={handlePrevious}
          onToggle={handleToggleControls}
          rtl={rtl}
          panel={presented.panel}
        />}
      </View>

      {controlsVisible && (
        <ReaderFooter
          page={page}
          pageCount={totalPages}
          rtl={rtl}
          guided={guided}
          scanning={scanning}
          panelIndex={panelIndex}
          panelCount={panels.length}
          zoom={zoom}
          insets={insets}
          onToggleGuide={handleToggleGuide}
          onOpenPicker={() => {
            if (!scanning && totalPages > 0) setPickerOpen(true);
          }}
          onPrev={handlePrevious}
          onNext={handleNext}
          onZoomIn={handleZoomIn}
          onZoomOut={handleZoomOut}
          onFit={handleFit}
        />
      )}

      <PageJumpModal
        key={pickerOpen ? "open" : "closed"}
        visible={pickerOpen}
        page={page}
        pageCount={totalPages}
        rtl={rtl}
        onClose={() => setPickerOpen(false)}
        onSelectPage={(nextPage) => showPage(nextPage, false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: "#101015",
  },
  stage: {
    flex: 1,
    overflow: "hidden",
    backgroundColor: "#101015",
  },
});
