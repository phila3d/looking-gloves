import { PrivacyType } from '@lookingglass/blocks.js';
import cls from 'classnames';
import React, { FC, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';

import useBlocksAPI from '@/components/blocks/useBlocksAPI';
import { PrinterConnectButton, PrintSlipButton } from '@/components/event/PrinterControls';
import { addHologramToPlaylist } from '@/utils/blocksPlaylist';
import { canvasToBlob, drawBlobToCanvas } from '@/utils/canvas';
import { COLS } from '@/utils/constant';
import {
  buildBlocksMetadata,
  buildCaptureFileNames,
  EventCaptureRecord,
  EventConfig,
  getNextSequenceNumber,
  listCapturesForEvent,
  patchCapture,
  readFileFromEventDir,
  saveCapture,
  saveEvent,
  syncGuestbookJsonToEventDir,
  verifyDirectoryPermission,
  writeBlobToEventDir,
} from '@/utils/eventDb';
import { holoplayClient } from '@/utils/holoplay';
import { getPhomemoPrinterState, printCanvasToPhomemo } from '@/utils/phomemoPrinter';
import {
  buildLogoSplashQuilt,
  buildQuiltCanvas,
  buildStatusSplashQuilt,
  canvasToPngBlob,
  extractFramesFromVideoBlob,
  getQuiltTileAspect,
} from '@/utils/quiltBuilder';
import {
  loadImageFromBlob,
  renderReceiptCanvas,
  RenderReceiptOptions,
} from '@/utils/receiptCanvas';

export interface LiveBoothRunnerProps {
  event: EventConfig;
  initialSpotlightCapture?: EventCaptureRecord;
  onSpotlightConsumed?: () => void;
  onExit: () => void;
  onEditCapture: (capture: EventCaptureRecord) => void;
}

type BoothStage = 'idle' | 'countdown' | 'capturing' | 'processing' | 'spotlight';

interface LoopEntry {
  id: string;
  label: string;
  fileName?: string;
  isLogoBumper?: boolean;
  viewCount: number;
  isIntro: boolean;
}

const MANUAL_CEILING_SEC = 90;

function releaseCanvas(canvas: HTMLCanvasElement | null | undefined) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

function getThumbFileName(quiltFileName: string): string {
  if (/_quilt\.png$/i.test(quiltFileName)) {
    return quiltFileName.replace(/_quilt\.png$/i, '_thumb.jpg');
  }
  return `${quiltFileName}.thumb.jpg`;
}

async function createThumbBlobFromCanvas(
  source: HTMLCanvasElement,
  maxWidth = 360
): Promise<Blob> {
  const scale = Math.min(1, maxWidth / Math.max(1, source.width));
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const thumbCanvas = document.createElement('canvas');
  thumbCanvas.width = w;
  thumbCanvas.height = h;
  try {
    const ctx = thumbCanvas.getContext('2d')!;
    ctx.drawImage(source, 0, 0, w, h);
    return await canvasToBlob(thumbCanvas, 0.78);
  } finally {
    releaseCanvas(thumbCanvas);
  }
}

function playBeep(freq = 880, durationMs = 140) {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    gain.gain.value = 0.15;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    setTimeout(() => {
      osc.stop();
      ctx.close();
    }, durationMs);
  } catch {
    // Ignore audio context restrictions if muted
  }
}

export const LiveBoothRunner: FC<LiveBoothRunnerProps> = ({
  event: initialEvent,
  initialSpotlightCapture,
  onSpotlightConsumed,
  onExit,
  onEditCapture,
}) => {
  const { blocksClient, loggedIn } = useBlocksAPI();

  // Default to Manual Capture Mode on booth launch until toggled to Auto
  const [event, setEvent] = useState<EventConfig>(() => ({
    ...initialEvent,
    autoTrim: false,
    autoUploadToBlocks: initialEvent.autoUploadToBlocks !== false,
  }));

  // Persist Manual Capture Mode to IndexedDB on mount so the Event card stays in sync
  const syncedInitModeForIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (syncedInitModeForIdRef.current === initialEvent.id) return;
    syncedInitModeForIdRef.current = initialEvent.id;
    if (initialEvent.autoTrim) {
      const manualEvent = {
        ...initialEvent,
        autoTrim: false,
        autoUploadToBlocks: initialEvent.autoUploadToBlocks !== false,
      };
      setEvent(manualEvent);
      saveEvent(manualEvent).catch(() => {});
    }
  }, [initialEvent]);

  const [stage, setStage] = useState<BoothStage>(
    initialSpotlightCapture ? 'spotlight' : 'idle'
  );
  const [isLoopPaused, setIsLoopPaused] = useState<boolean>(false);
  const [countdown, setCountdown] = useState<number>(3);
  const [captureElapsedSec, setCaptureElapsedSec] = useState<number>(0);

  const [loopQueue, setLoopQueue] = useState<LoopEntry[]>([]);
  const [queueHydrated, setQueueHydrated] = useState<boolean>(false);
  const [activeLoopIndex, setActiveLoopIndex] = useState<number>(0);
  const [captures, setCaptures] = useState<EventCaptureRecord[]>([]);
  const [latestCapture, setLatestCapture] = useState<EventCaptureRecord | null>(null);

  // Spotlight & Auto-Mode Wiggle Preview state
  const [spotlightCapture, setSpotlightCapture] = useState<EventCaptureRecord | null>(
    initialSpotlightCapture ?? null
  );
  const [spotlightRemainingSec, setSpotlightRemainingSec] = useState<number>(
    initialSpotlightCapture ? Math.max(3, initialEvent.spotlightDurationSec || 15) : 0
  );
  const [spotlightPaused, setSpotlightPaused] = useState<boolean>(false);
  const [spotlightFromManual, setSpotlightFromManual] = useState<boolean>(
    Boolean(initialSpotlightCapture)
  );
  const [spotlightWiggleUrls, setSpotlightWiggleUrls] = useState<string[]>([]);
  const [wiggleFrameIdx, setWiggleFrameIdx] = useState<number>(0);

  // Spotlight guest metadata & local notes
  const [spotlightTitleAppend, setSpotlightTitleAppend] = useState<string>(
    initialSpotlightCapture?.blocksTitleAppend || ''
  );
  const [spotlightDescription, setSpotlightDescription] = useState<string>(
    initialSpotlightCapture?.blocksDescription || ''
  );
  const [spotlightPrivateNotes, setSpotlightPrivateNotes] = useState<string>(
    initialSpotlightCapture?.privateNotes || ''
  );
  const spotlightTitleAppendRef = useRef<string>(
    initialSpotlightCapture?.blocksTitleAppend || ''
  );
  const spotlightDescriptionRef = useRef<string>(
    initialSpotlightCapture?.blocksDescription || ''
  );
  const spotlightPrivateNotesRef = useRef<string>(
    initialSpotlightCapture?.privateNotes || ''
  );
  const spotlightFromManualRef = useRef<boolean>(Boolean(initialSpotlightCapture));

  const [logoSplashCanvas, setLogoSplashCanvas] = useState<HTMLCanvasElement | null>(null);
  const [showSafeGuides, setShowSafeGuides] = useState<boolean>(true);
  const [cameraReady, setCameraReady] = useState<boolean>(false);
  const [cameraResolution, setCameraResolution] = useState<string>('');
  const [folderGranted, setFolderGranted] = useState<boolean>(false);
  const [statusNote, setStatusNote] = useState<string>(
    initialSpotlightCapture
      ? `Spotlight #${String(initialSpotlightCapture.sequenceNumber).padStart(3, '0')}`
      : 'Initializing booth...'
  );

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const capturingSplashRef = useRef<HTMLCanvasElement | null>(null);
  const processingSplashRef = useRef<HTMLCanvasElement | null>(null);
  const spotlightQuiltCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const wiggleUrlsRef = useRef<string[]>([]);
  const navigatingToEditorRef = useRef<boolean>(false);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const captureTimeoutRef = useRef<number | null>(null);
  const abortedRef = useRef<boolean>(false);

  const isAutoCaptureMode = event.autoTrim;
  const isAutoBlocksUpload = event.autoUploadToBlocks !== false;
  const maxCaptureSec = isAutoCaptureMode
    ? Math.max(3, event.passDurationSec || 15)
    : MANUAL_CEILING_SEC;

  // Push finalized manual capture to 16" display once, then immediately release temporary canvas
  useEffect(() => {
    if (!initialSpotlightCapture) return;
    onSpotlightConsumed?.();

    let cancelled = false;
    (async () => {
      if (!event.dirHandle) return;
      let tempCanvas: HTMLCanvasElement | null = null;
      try {
        const file = await readFileFromEventDir(
          event.dirHandle,
          initialSpotlightCapture.quiltFileName
        );
        if (cancelled) return;
        tempCanvas = await drawBlobToCanvas(file);
        if (cancelled) return;
        await holoplayClient.showQuiltImage(tempCanvas, initialSpotlightCapture.viewCount, {
          silent: true,
        });
      } catch (err) {
        console.error('Failed to push finalized capture to 16" spotlight:', err);
      } finally {
        releaseCanvas(tempCanvas);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Release temporary canvases/URLs and clear 16" display when leaving booth (not when entering Review editor)
  useEffect(() => {
    return () => {
      wiggleUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
      wiggleUrlsRef.current = [];
      releaseCanvas(spotlightQuiltCanvasRef.current);
      spotlightQuiltCanvasRef.current = null;
      if (!navigatingToEditorRef.current) {
        holoplayClient.clearDisplay({ silent: true }).catch(() => {});
      }
    };
  }, []);

  const resetSpotlightNoteFields = useCallback(() => {
    setSpotlightTitleAppend('');
    setSpotlightDescription('');
    setSpotlightPrivateNotes('');
    spotlightTitleAppendRef.current = '';
    spotlightDescriptionRef.current = '';
    spotlightPrivateNotesRef.current = '';
  }, []);

  const playDoneChime = useCallback(() => {
    playBeep(880, 130);
    window.setTimeout(() => playBeep(1320, 260), 150);
  }, []);

  // Pre-build 3D Z-pop status quilts once & release on change/unmount
  useEffect(() => {
    const capSplash = buildStatusSplashQuilt(
      'Capturing hologram...',
      'Hold steady & look at the camera',
      {
        viewCount: event.targetFrameCount,
        aspectRatio: event.aspectRatio,
        popPx: 14,
        accentColor: '#38bdf8',
      }
    );
    const procSplash = buildStatusSplashQuilt(
      'Processing hologram...',
      'Stitching light-field views',
      {
        viewCount: event.targetFrameCount,
        aspectRatio: event.aspectRatio,
        popPx: 26,
        accentColor: '#a855f7',
      }
    );
    capturingSplashRef.current = capSplash;
    processingSplashRef.current = procSplash;

    return () => {
      releaseCanvas(capSplash);
      releaseCanvas(procSplash);
      if (capturingSplashRef.current === capSplash) capturingSplashRef.current = null;
      if (processingSplashRef.current === procSplash) processingSplashRef.current = null;
    };
  }, [event.targetFrameCount, event.aspectRatio]);

  // Build 3D logo splash quilt for Loop Paused / idle logo bumpers & release on change/unmount
  useEffect(() => {
    let active = true;
    let builtQuilt: HTMLCanvasElement | null = null;
    (async () => {
      const quilt = await buildLogoSplashQuilt(event.logoImageDataUrl, {
        viewCount: event.targetFrameCount,
        aspectRatio: event.aspectRatio,
        glassesPopPx: event.logoGlassesPopPx ?? 22,
        darkBackground: event.logoDarkBackground ?? true,
        subtitle: event.name,
      });
      if (active) {
        builtQuilt = quilt;
        setLogoSplashCanvas(quilt);
      } else {
        releaseCanvas(quilt);
      }
    })();
    return () => {
      active = false;
      releaseCanvas(builtQuilt);
    };
  }, [
    event.logoImageDataUrl,
    event.targetFrameCount,
    event.aspectRatio,
    event.logoGlassesPopPx,
    event.logoDarkBackground,
    event.name,
  ]);

  // Show paused standby state on the 16" display
  const showPausedScreenOnDisplay = useCallback(async () => {
    if (event.standbyMode === 'black' || !logoSplashCanvas) {
      await holoplayClient.clearDisplay({ silent: true });
    } else {
      await holoplayClient.showQuiltImage(logoSplashCanvas, event.targetFrameCount, {
        silent: true,
      });
    }
  }, [event.standbyMode, event.targetFrameCount, logoSplashCanvas]);

  // Hydrate lightweight metadata-only loop queue (O(1) RAM: zero Quilt PNGs decoded here)
  const hydrateLoopQueue = useCallback(async () => {
    const ok = await verifyDirectoryPermission(event.dirHandle, false);
    setFolderGranted(ok);

    const savedCaptures = await listCapturesForEvent(event.id);
    const nonDiscarded = savedCaptures.filter((c) => c.status !== 'discarded');
    setLatestCapture(nonDiscarded.length > 0 ? nonDiscarded[nonDiscarded.length - 1] : null);

    const activeCaptures = savedCaptures.filter((c) => c.status === 'active');
    setCaptures(activeCaptures);

    const entries: LoopEntry[] = [];

    if (ok && event.dirHandle) {
      for (const intro of event.pinnedIntroAssets || []) {
        try {
          await event.dirHandle.getFileHandle(intro.fileName, { create: false });
          entries.push({
            id: intro.id,
            label: intro.label,
            fileName: intro.fileName,
            viewCount: intro.viewCount,
            isIntro: true,
          });
        } catch {
          // Skip missing optional intro file
        }
      }

      for (let idx = 0; idx < activeCaptures.length; idx++) {
        const cap = activeCaptures[idx];
        entries.push({
          id: cap.id,
          label: `#${String(cap.sequenceNumber).padStart(3, '0')}`,
          fileName: cap.quiltFileName,
          viewCount: cap.viewCount,
          isIntro: false,
        });

        if (
          event.includeLogoInLoop &&
          (idx + 1) % Math.max(1, event.logoLoopEveryN || 4) === 0
        ) {
          entries.push({
            id: `logo_bumper_${idx}`,
            label: '3D Logo',
            isLogoBumper: true,
            viewCount: event.targetFrameCount,
            isIntro: true,
          });
        }
      }
    }

    setQueueHydrated(true);
    setLoopQueue(entries);
    setStatusNote((prev) =>
      prev.startsWith('Spotlight #')
        ? prev
        : entries.length > 0
        ? `Ready • ${entries.length} hologram${entries.length === 1 ? '' : 's'} in rotation`
        : 'Ready • Press Spacebar or Capture to begin'
    );
  }, [event]);

  useEffect(() => {
    hydrateLoopQueue();
  }, [hydrateLoopQueue]);

  // Camera initialization (respects event.cameraResolution: '4k' | '1080p')
  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;

    const targetWidth = event.cameraResolution === '1080p' ? 1920 : 3840;
    const targetHeight = event.cameraResolution === '1080p' ? 1080 : 2160;

    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setStatusNote('Camera API unavailable in this browser');
        return;
      }

      try {
        const constraints: MediaStreamConstraints = {
          video: event.cameraDeviceId
            ? {
                deviceId: { exact: event.cameraDeviceId },
                width: { ideal: targetWidth },
                height: { ideal: targetHeight },
                frameRate: { ideal: 30 },
              }
            : {
                width: { ideal: targetWidth },
                height: { ideal: targetHeight },
                frameRate: { ideal: 30 },
              },
          audio: false,
        };

        stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }

        streamRef.current = stream;
        const track = stream.getVideoTracks()[0];
        const settings = track.getSettings();
        setCameraResolution(
          `${settings.width || '?'}×${settings.height || '?'} @ ${Math.round(
            settings.frameRate || 30
          )}fps`
        );
        setCameraReady(true);

        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
      } catch (err) {
        console.error('Camera start failed:', err);
        setCameraReady(false);
        setStatusNote('Camera unavailable — check USB connection');
      }
    })();

    return () => {
      cancelled = true;
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
      }
      streamRef.current = null;
    };
  }, [event.cameraDeviceId, event.cameraResolution]);

  // Idle slideshow index advance timer
  useEffect(() => {
    if (stage !== 'idle' || isLoopPaused || !queueHydrated || loopQueue.length <= 1) return;

    const timer = window.setInterval(() => {
      setActiveLoopIndex((prev) => (prev + 1) % loopQueue.length);
    }, Math.max(2, event.idleLoopIntervalSec || 10) * 1000);

    return () => window.clearInterval(timer);
  }, [stage, isLoopPaused, queueHydrated, loopQueue.length, event.idleLoopIntervalSec]);

  // Lazy-load and push ONLY the single active idle Quilt to the 16" display, then free canvas immediately
  useEffect(() => {
    if (stage !== 'idle') return;

    if (isLoopPaused) {
      showPausedScreenOnDisplay();
      return;
    }
    if (!queueHydrated) return;
    if (loopQueue.length === 0) {
      showPausedScreenOnDisplay();
      return;
    }

    let cancelled = false;
    const currentEntry = loopQueue[activeLoopIndex % loopQueue.length];

    (async () => {
      if (!currentEntry) return;

      if (currentEntry.isLogoBumper) {
        if (logoSplashCanvas) {
          await holoplayClient.showQuiltImage(logoSplashCanvas, currentEntry.viewCount, {
            silent: true,
          });
        }
        return;
      }

      if (!currentEntry.fileName || !event.dirHandle) return;

      let tempCanvas: HTMLCanvasElement | null = null;
      try {
        const file = await readFileFromEventDir(event.dirHandle, currentEntry.fileName);
        if (cancelled) return;
        tempCanvas = await drawBlobToCanvas(file);
        if (cancelled) return;
        await holoplayClient.showQuiltImage(tempCanvas, currentEntry.viewCount, {
          silent: true,
        });
      } catch {
        // Skip missing or unreadable Quilt PNG without crashing the loop
      } finally {
        releaseCanvas(tempCanvas);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    stage,
    isLoopPaused,
    queueHydrated,
    loopQueue,
    activeLoopIndex,
    event.dirHandle,
    logoSplashCanvas,
    showPausedScreenOnDisplay,
  ]);

  // Wiggle preview animation while spotlight is visible
  useEffect(() => {
    if (stage !== 'spotlight' || spotlightWiggleUrls.length <= 1) return;
    const wiggleTimer = window.setInterval(() => {
      setWiggleFrameIdx((prev) => (prev + 1) % spotlightWiggleUrls.length);
    }, 140);
    return () => window.clearInterval(wiggleTimer);
  }, [stage, spotlightWiggleUrls]);

  // Cleanup wiggle object URLs & spotlight canvas when leaving spotlight
  const clearSpotlightWiggle = useCallback(() => {
    setSpotlightWiggleUrls((prev) => {
      prev.forEach((u) => URL.revokeObjectURL(u));
      return [];
    });
    wiggleUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    wiggleUrlsRef.current = [];
    releaseCanvas(spotlightQuiltCanvasRef.current);
    spotlightQuiltCanvasRef.current = null;
    spotlightFromManualRef.current = false;
    setSpotlightFromManual(false);
    setWiggleFrameIdx(0);
    setSpotlightPaused(false);
    resetSpotlightNoteFields();
  }, [resetSpotlightNoteFields]);

  // Build thermal slip render options for the active spotlight capture (in-memory or from disk)
  const getSpotlightRenderOptions = useCallback(async (): Promise<RenderReceiptOptions | null> => {
    if (!spotlightCapture) return null;

    let quiltSource: HTMLCanvasElement | HTMLImageElement | null = spotlightQuiltCanvasRef.current;
    if (!quiltSource && event.dirHandle) {
      try {
        const file = await readFileFromEventDir(event.dirHandle, spotlightCapture.quiltFileName);
        quiltSource = await loadImageFromBlob(file);
      } catch {
        quiltSource = null;
      }
    }

    return {
      eventName: event.name,
      eventPageUrl: event.eventPageUrl,
      sequenceNumber: spotlightCapture.sequenceNumber,
      blocksTitleAppend:
        spotlightTitleAppendRef.current.trim() || spotlightCapture.blocksTitleAppend,
      blocksPermalink: spotlightCapture.blocksPermalink,
      quiltSource,
      viewCount: spotlightCapture.viewCount,
      quiltCols: COLS,
      printerConfig: event.printerConfig,
    };
  }, [spotlightCapture, event]);

  // Background Blocks upload helper (only sends title & description; never privateNotes)
  const queueBlocksUpload = useCallback(
    async (
      captureRecord: EventCaptureRecord,
      quiltCanvas: HTMLCanvasElement,
      releaseAfterUpload = false
    ) => {
      try {
        if (!loggedIn || !blocksClient) {
          await patchCapture(captureRecord.id, {
            blocksSyncStatus: 'error',
            blocksError: 'Not logged in to Blocks when captured',
          });
          return;
        }

        await patchCapture(captureRecord.id, {
          blocksSyncStatus: 'uploading',
          blocksError: undefined,
        });

        const jpegBlob = await canvasToBlob(quiltCanvas, 0.92);
        const jpegFile = new File(
          [jpegBlob],
          captureRecord.quiltFileName.replace(/\.png$/i, '.jpg'),
          { type: 'image/jpeg' }
        );

        const { title, description } = buildBlocksMetadata(
          event.name,
          captureRecord.sequenceNumber,
          captureRecord,
          event.blocksTitlePrefix
        );

        const rows = Math.ceil(captureRecord.viewCount / COLS);
        const created = await blocksClient.uploadAndCreateQuiltHologram(jpegFile, {
          isPublished: true,
          privacy: PrivacyType.Unlisted,
          title,
          description,
          aspectRatio: captureRecord.aspectRatio,
          quiltCols: COLS,
          quiltRows: rows,
          quiltTileCount: captureRecord.viewCount,
        });

        const hologramId = created?.id ? String(created.id) : undefined;
        if (created?.id && event.blocksPlaylistId) {
          await addHologramToPlaylist(
            blocksClient,
            Number(event.blocksPlaylistId),
            Number(created.id)
          );
        }

        await patchCapture(captureRecord.id, {
          blocksSyncStatus: 'synced',
          blocksHologramId: hologramId,
          blocksPermalink: created?.permalink,
          blocksError: undefined,
        });
        await syncGuestbookJsonToEventDir(event);

        // Optional Auto-Print to Phomemo M02X as soon as Blocks returns the embed permalink
        if (event.printerConfig?.autoPrintOnSync && getPhomemoPrinterState().connected) {
          try {
            const slipCanvas = renderReceiptCanvas({
              eventName: event.name,
              eventPageUrl: event.eventPageUrl,
              sequenceNumber: captureRecord.sequenceNumber,
              blocksTitleAppend: captureRecord.blocksTitleAppend,
              blocksPermalink: created?.permalink,
              quiltSource: quiltCanvas,
              viewCount: captureRecord.viewCount,
              quiltCols: COLS,
              printerConfig: event.printerConfig,
            });
            printCanvasToPhomemo(slipCanvas, {
              chunkDelayMs: event.printerConfig.bleChunkDelayMs ?? 20,
            })
              .then(() => {
                toast.success(`Auto-printed slip for #${captureRecord.sequenceNumber}!`);
              })
              .catch((printErr) => {
                console.error('Auto-print failed:', printErr);
                toast.warn(
                  `Auto-print skipped: ${
                    printErr instanceof Error ? printErr.message : String(printErr)
                  }`
                );
              })
              .finally(() => releaseCanvas(slipCanvas));
          } catch (printBuildErr) {
            console.error('Failed to render auto-print slip:', printBuildErr);
          }
        }
      } catch (err) {
        console.error('Blocks upload error:', err);
        await patchCapture(captureRecord.id, {
          blocksSyncStatus: 'error',
          blocksError: err instanceof Error ? err.message : 'Blocks upload failed',
        });
      } finally {
        if (releaseAfterUpload) {
          releaseCanvas(quiltCanvas);
        }
      }
    },
    [blocksClient, loggedIn, event]
  );

  // Persist any spotlight note fields entered before closing spotlight
  const commitSpotlightFields = useCallback(
    async (captureRecord: EventCaptureRecord): Promise<EventCaptureRecord> => {
      const blocksTitleAppend = spotlightTitleAppendRef.current.trim() || undefined;
      const blocksDescription = spotlightDescriptionRef.current.trim() || undefined;
      const privateNotes = spotlightPrivateNotesRef.current.trim() || undefined;

      if (blocksTitleAppend || blocksDescription || privateNotes) {
        const updated = await patchCapture(captureRecord.id, {
          blocksTitleAppend,
          blocksDescription,
          privateNotes,
        });
        await syncGuestbookJsonToEventDir(event);
        return updated || { ...captureRecord, blocksTitleAppend, blocksDescription, privateNotes };
      }

      return captureRecord;
    },
    [event]
  );

  // Spotlight countdown (Auto Capture Mode + Manual Finalized handoff)
  useEffect(() => {
    if (stage !== 'spotlight' || !spotlightCapture || spotlightPaused) return;

    if (spotlightRemainingSec <= 0) {
      const doneCapture = spotlightCapture;
      const wasManual = spotlightFromManualRef.current;
      const willUpload = !wasManual && isAutoBlocksUpload && Boolean(spotlightQuiltCanvasRef.current);
      const quiltToUpload = willUpload ? spotlightQuiltCanvasRef.current : null;
      if (willUpload) {
        // Detach so clearSpotlightWiggle doesn't zero it before queueBlocksUpload finishes
        spotlightQuiltCanvasRef.current = null;
      }

      (async () => {
        const enriched = await commitSpotlightFields(doneCapture);
        clearSpotlightWiggle();
        setSpotlightCapture(null);
        setStatusNote('Resuming idle rotation...');
        setStage('idle');
        await hydrateLoopQueue();
        if (quiltToUpload) {
          queueBlocksUpload(enriched, quiltToUpload, true);
        }
      })();
      return;
    }

    const tick = window.setTimeout(() => {
      setSpotlightRemainingSec((s) => s - 1);
    }, 1000);

    return () => window.clearTimeout(tick);
  }, [
    stage,
    spotlightCapture,
    spotlightRemainingSec,
    spotlightPaused,
    commitSpotlightFields,
    clearSpotlightWiggle,
    hydrateLoopQueue,
    queueBlocksUpload,
    isAutoBlocksUpload,
  ]);

  const handleStopCapture = useCallback(() => {
    if (captureTimeoutRef.current) {
      window.clearTimeout(captureTimeoutRef.current);
      captureTimeoutRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
  }, []);

  const handleAbortCapture = useCallback(() => {
    abortedRef.current = true;
    if (captureTimeoutRef.current) {
      window.clearTimeout(captureTimeoutRef.current);
      captureTimeoutRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    setStage('idle');
    setStatusNote(isLoopPaused ? 'Loop Paused' : 'Capture cancelled');
    toast.info('Capture cancelled');
  }, [isLoopPaused]);

  const handleExitBooth = useCallback(async () => {
    navigatingToEditorRef.current = false;
    try {
      await holoplayClient.clearDisplay({ silent: true });
    } catch {
      // Ignore Bridge offline errors on exit
    }
    onExit();
  }, [onExit]);

  const triggerCaptureSequence = useCallback(async () => {
    if (stage !== 'idle') return;
    if (!cameraReady || !streamRef.current) {
      toast.warn('Camera is not ready yet.');
      return;
    }
    if (!event.dirHandle) {
      toast.warn('No local archive folder selected. Configure one in Setup.');
      return;
    }

    const writable = await verifyDirectoryPermission(event.dirHandle, true);
    if (!writable) {
      toast.error('Folder write permission denied.');
      return;
    }

    abortedRef.current = false;
    setStage('countdown');
    setCountdown(3);
    playBeep(660, 120);

    if (capturingSplashRef.current) {
      holoplayClient.showQuiltImage(capturingSplashRef.current, event.targetFrameCount, {
        silent: true,
      });
    }

    for (let c = 2; c >= 1; c--) {
      await new Promise((r) => window.setTimeout(r, 900));
      if (abortedRef.current) return;
      setCountdown(c);
      playBeep(660, 120);
    }

    await new Promise((r) => window.setTimeout(r, 900));
    if (abortedRef.current) return;

    playBeep(1046, 220);
    setStage('capturing');
    setCaptureElapsedSec(0);

    const mimeCandidates = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
      'video/mp4',
    ];
    const supportedMime =
      mimeCandidates.find(
        (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)
      ) || '';
    const extension = supportedMime.includes('mp4') ? 'mp4' : 'webm';

    const chunks: BlobPart[] = [];
    const bitrateBps = Math.max(5, event.videoBitrateMbps || 18) * 1_000_000;
    const recorder = supportedMime
      ? new MediaRecorder(streamRef.current, {
          mimeType: supportedMime,
          videoBitsPerSecond: bitrateBps,
        })
      : new MediaRecorder(streamRef.current);

    recorderRef.current = recorder;
    recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        chunks.push(ev.data);
      }
    };

    const startTimeMs = performance.now();
    const elapsedTimer = window.setInterval(() => {
      setCaptureElapsedSec((performance.now() - startTimeMs) / 1000);
    }, 100);

    const videoBlob: Blob = await new Promise((resolve) => {
      recorder.onstop = () => {
        window.clearInterval(elapsedTimer);
        resolve(new Blob(chunks, { type: supportedMime || 'video/webm' }));
      };
      recorder.start(250);

      captureTimeoutRef.current = window.setTimeout(() => {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        }
      }, maxCaptureSec * 1000);
    });

    const recordedDurationSec = Math.max(0.5, (performance.now() - startTimeMs) / 1000);

    if (abortedRef.current) {
      return;
    }

    playDoneChime();
    setStage('processing');
    setStatusNote(
      isAutoCaptureMode ? 'Stitching light-field Quilt...' : 'Saving raw capture...'
    );

    if (processingSplashRef.current) {
      holoplayClient.showQuiltImage(processingSplashRef.current, event.targetFrameCount, {
        silent: true,
      });
    }

    try {
      const seqNum = await getNextSequenceNumber(event.id);
      const { rawVideoFileName, quiltFileName } = buildCaptureFileNames(
        event.slug,
        seqNum,
        extension
      );

      await writeBlobToEventDir(event.dirHandle, rawVideoFileName, videoBlob);

      const focusVal = event.lockConvergence ? event.convergenceOffset : 0;

      // Manual Capture Mode: skip throwaway 48-frame pre-stitch to save RAM & jump straight to Trim editor
      if (!isAutoCaptureMode) {
        const now = Date.now();
        const draftRecord: EventCaptureRecord = {
          id: `cap_${event.id}_${now}`,
          eventId: event.id,
          sequenceNumber: seqNum,
          createdAt: now,
          updatedAt: now,
          rawVideoFileName,
          quiltFileName,
          durationSec: recordedDurationSec,
          trimStartSec: 0,
          trimEndSec: 0,
          convergenceOffset: focusVal,
          cropRegion: event.cropRegion,
          reverseViewOrder: event.reverseViewOrder,
          viewCount: event.targetFrameCount,
          aspectRatio: event.aspectRatio,
          status: 'pending',
          blocksSyncStatus: 'pending',
        };

        await saveCapture(draftRecord);
        await syncGuestbookJsonToEventDir(event);
        navigatingToEditorRef.current = true;
        onEditCapture(draftRecord);
        return;
      }

      // Auto Capture Mode: extract frames, build Quilt + tiny thumbnail, then immediately free extracted frames
      const trimStart = event.trimStartSec;
      const trimEnd = event.trimEndSec;

      const { frames: extractedFrames, durationSec } = await extractFramesFromVideoBlob(videoBlob, {
        targetCount: event.targetFrameCount,
        trimStartSec: trimStart,
        trimEndSec: trimEnd,
      });

      let quiltCanvas: HTMLCanvasElement;
      let effectiveAspect: number;
      const wiggleUrls: string[] = [];

      try {
        effectiveAspect = getQuiltTileAspect(
          extractedFrames[0],
          event.cropRegion,
          event.aspectRatio
        );

        quiltCanvas = buildQuiltCanvas(extractedFrames, {
          focus: focusVal,
          cropRegion: event.cropRegion,
          reverseOrder: event.reverseViewOrder,
          targetAspectRatio: event.aspectRatio,
        });

        const quiltBlob = await canvasToPngBlob(quiltCanvas);
        await writeBlobToEventDir(event.dirHandle, quiltFileName, quiltBlob);

        // Save lightweight JPEG poster thumbnail for the filmstrip
        const midFrame = extractedFrames[Math.floor(extractedFrames.length / 2)];
        if (midFrame) {
          const thumbBlob = await createThumbBlobFromCanvas(midFrame);
          await writeBlobToEventDir(event.dirHandle, getThumbFileName(quiltFileName), thumbBlob);
        }

        // Build 5-frame in-browser wiggle preview
        const sampleIndices = [0, 0.25, 0.5, 0.75, 1].map((pct) =>
          Math.min(extractedFrames.length - 1, Math.floor(pct * (extractedFrames.length - 1)))
        );
        for (const idx of sampleIndices) {
          const b = await canvasToBlob(extractedFrames[idx], 0.85);
          wiggleUrls.push(URL.createObjectURL(b));
        }
      } finally {
        extractedFrames.forEach(releaseCanvas);
      }

      const now = Date.now();
      const record: EventCaptureRecord = {
        id: `cap_${event.id}_${now}`,
        eventId: event.id,
        sequenceNumber: seqNum,
        createdAt: now,
        updatedAt: now,
        rawVideoFileName,
        quiltFileName,
        durationSec,
        trimStartSec: trimStart,
        trimEndSec: trimEnd,
        convergenceOffset: focusVal,
        cropRegion: event.cropRegion,
        reverseViewOrder: event.reverseViewOrder,
        viewCount: extractedFrames.length,
        aspectRatio: effectiveAspect,
        status: 'active',
        blocksSyncStatus: 'pending',
      };

      await saveCapture(record);
      await syncGuestbookJsonToEventDir(event);

      resetSpotlightNoteFields();
      releaseCanvas(spotlightQuiltCanvasRef.current);
      spotlightQuiltCanvasRef.current = quiltCanvas;
      spotlightFromManualRef.current = false;
      setSpotlightFromManual(false);
      wiggleUrlsRef.current = wiggleUrls;
      setSpotlightWiggleUrls(wiggleUrls);
      setWiggleFrameIdx(0);
      setSpotlightPaused(false);
      setSpotlightCapture(record);
      setSpotlightRemainingSec(Math.max(3, event.spotlightDurationSec || 15));
      setStage('spotlight');
      setStatusNote(`Spotlight #${String(seqNum).padStart(3, '0')}`);

      await holoplayClient.showQuiltImage(quiltCanvas, record.viewCount, { silent: true });
      await hydrateLoopQueue();
    } catch (err) {
      console.error('Capture processing failed:', err);
      toast.error('Failed to process hologram capture.');
      setStage('idle');
    }
  }, [
    stage,
    cameraReady,
    streamRef,
    event,
    maxCaptureSec,
    playDoneChime,
    isAutoCaptureMode,
    onEditCapture,
    resetSpotlightNoteFields,
    hydrateLoopQueue,
  ]);

  // Spacebar (Start / Finish) & Escape (Abort) shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName;
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || activeEl?.isContentEditable) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        if (stage === 'idle') {
          triggerCaptureSequence();
        } else if (stage === 'capturing') {
          handleStopCapture();
        }
      } else if (e.code === 'Escape') {
        if (stage === 'countdown' || stage === 'capturing') {
          e.preventDefault();
          handleAbortCapture();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [stage, triggerCaptureSequence, handleStopCapture, handleAbortCapture]);

  // Spotlight Action 1: Keep / Done immediately
  const handleSpotlightKeepNow = async () => {
    if (!spotlightCapture) return;
    const target = spotlightCapture;
    const wasManual = spotlightFromManualRef.current;
    const willUpload = !wasManual && isAutoBlocksUpload && Boolean(spotlightQuiltCanvasRef.current);
    const quiltToUpload = willUpload ? spotlightQuiltCanvasRef.current : null;
    if (willUpload) {
      spotlightQuiltCanvasRef.current = null;
    }

    const enriched = await commitSpotlightFields(target);
    clearSpotlightWiggle();
    setSpotlightCapture(null);
    setStatusNote('Resuming idle rotation...');
    setStage('idle');
    await hydrateLoopQueue();

    if (!wasManual) {
      if (quiltToUpload) {
        queueBlocksUpload(enriched, quiltToUpload, true);
      } else if (!isAutoBlocksUpload) {
        toast.info(
          `Saved #${String(target.sequenceNumber).padStart(3, '0')} locally (Blocks sync off)`
        );
      }
    }
  };

  // Spotlight Action 2: Edit capture
  const handleSpotlightEdit = async () => {
    if (!spotlightCapture) return;
    const target = spotlightCapture;
    const enriched = await commitSpotlightFields(target);
    clearSpotlightWiggle();
    setSpotlightCapture(null);
    setStage('idle');
    navigatingToEditorRef.current = true;
    onEditCapture(enriched);
  };

  // Spotlight Action 3: Discard & Cancel
  const handleSpotlightDiscard = async () => {
    if (!spotlightCapture) return;
    const target = spotlightCapture;
    await patchCapture(target.id, { status: 'discarded' });
    await syncGuestbookJsonToEventDir(event);
    clearSpotlightWiggle();
    setSpotlightCapture(null);
    setStatusNote('Capture discarded');
    setStage('idle');
    await hydrateLoopQueue();
    toast.info(`Discarded capture #${String(target.sequenceNumber).padStart(3, '0')}`);
  };

  const handleToggleCaptureMode = async () => {
    const nextAuto = !event.autoTrim;
    const updated = await saveEvent({ ...event, autoTrim: nextAuto });
    setEvent(updated);
    toast.info(
      nextAuto
        ? 'Switched to Auto Capture Mode (auto-trim & spotlight)'
        : 'Switched to Manual Capture Mode (90s ceiling & trim editor)'
    );
  };

  const handleToggleBlocksUploadMode = async () => {
    const nextAutoUpload = !isAutoBlocksUpload;
    const updated = await saveEvent({ ...event, autoUploadToBlocks: nextAutoUpload });
    setEvent(updated);
    toast.info(
      nextAutoUpload
        ? 'Blocks Sync: Auto (captures publish to Blocks & Playlist)'
        : 'Blocks Sync: Local Only (captures stay on disk until uploaded)'
    );
  };

  const handleTogglePauseLoop = () => {
    setIsLoopPaused((prev) => {
      const next = !prev;
      setStatusNote(
        next
          ? event.standbyMode === 'black'
            ? 'Loop Paused (Black Screen)'
            : 'Loop Paused (3D Logo)'
          : `Loop active (${loopQueue.length} items)`
      );
      return next;
    });
  };

  const handleIdleIntervalChange = async (seconds: number) => {
    const updated = await saveEvent({ ...event, idleLoopIntervalSec: seconds });
    setEvent(updated);
  };

  const pausedBadgeLabel = useMemo(
    () =>
      event.standbyMode === 'black'
        ? 'Loop Paused (Black Screen)'
        : 'Loop Paused (3D Logo)',
    [event.standbyMode]
  );

  return (
    <div className="w-full max-w-5xl flex flex-col gap-2.5 pb-4">
      {/* Top Operator Bar */}
      <div className="flex flex-col gap-2 bg-base-200/80 px-3 py-2.5 rounded-xl border border-base-300">
        {/* Row 1: Full-width Event Name, Status & Exit */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="m-0 text-base font-bold leading-snug">{event.name}</h2>
              {isLoopPaused && (
                <span className="badge badge-warning badge-sm font-semibold shrink-0">
                  {pausedBadgeLabel}
                </span>
              )}
            </div>
            <p className="m-0 text-xs opacity-75">
              {isLoopPaused ? pausedBadgeLabel : statusNote} • Camera:{' '}
              {cameraResolution || 'Connecting...'} ({event.videoBitrateMbps || 18} Mbps) •
              Captures: {captures.length}
            </p>
          </div>

          <button
            type="button"
            className="btn btn-xs btn-ghost shrink-0 whitespace-nowrap px-2"
            onClick={handleExitBooth}
          >
            ← Exit
          </button>
        </div>

        {/* Row 2: Operator Controls */}
        <div className="flex flex-wrap items-center gap-1.5">
          {/* Capture Mode Group */}
          <div className="flex items-center gap-1.5 bg-base-100 px-2 py-1 rounded-lg border border-base-300 shrink-0">
            <span className="text-[11px] font-semibold uppercase tracking-wide opacity-65 select-none">
              Capture
            </span>
            <div className="join border border-base-300 rounded-md overflow-hidden">
              <button
                type="button"
                disabled={stage !== 'idle'}
                className={cls(
                  'btn btn-xs join-item font-bold whitespace-nowrap px-2 border-0',
                  !isAutoCaptureMode ? 'btn-warning' : 'btn-ghost bg-base-200/60'
                )}
                onClick={() => isAutoCaptureMode && handleToggleCaptureMode()}
              >
                Manual (90s)
              </button>
              <button
                type="button"
                disabled={stage !== 'idle'}
                className={cls(
                  'btn btn-xs join-item font-bold whitespace-nowrap px-2 border-0',
                  isAutoCaptureMode ? 'btn-success' : 'btn-ghost bg-base-200/60'
                )}
                onClick={() => !isAutoCaptureMode && handleToggleCaptureMode()}
              >
                Auto
              </button>
            </div>
          </div>

          {/* Blocks Sync Group */}
          <div className="flex items-center gap-1.5 bg-base-100 px-2 py-1 rounded-lg border border-base-300 shrink-0">
            <span className="text-[11px] font-semibold uppercase tracking-wide opacity-65 select-none">
              Blocks
            </span>
            <div className="join border border-base-300 rounded-md overflow-hidden">
              <button
                type="button"
                disabled={stage !== 'idle'}
                className={cls(
                  'btn btn-xs join-item font-bold whitespace-nowrap px-2 border-0',
                  isAutoBlocksUpload ? 'btn-info' : 'btn-ghost bg-base-200/60'
                )}
                onClick={() => !isAutoBlocksUpload && handleToggleBlocksUploadMode()}
              >
                Auto
              </button>
              <button
                type="button"
                disabled={stage !== 'idle'}
                className={cls(
                  'btn btn-xs join-item font-bold whitespace-nowrap px-2 border-0',
                  !isAutoBlocksUpload ? 'btn-neutral' : 'btn-ghost bg-base-200/60'
                )}
                onClick={() => isAutoBlocksUpload && handleToggleBlocksUploadMode()}
              >
                Local Only
              </button>
            </div>
          </div>

          {/* Display Loop Group (Dwell + Pause/Resume) */}
          <div className="flex items-center gap-1.5 bg-base-100 px-2 py-1 rounded-lg border border-base-300 shrink-0">
            <span className="text-[11px] font-semibold uppercase tracking-wide opacity-65 select-none">
              Loop
            </span>
            <div className="flex items-center gap-1 text-xs whitespace-nowrap">
              <span className="opacity-75">Dwell:</span>
              <input
                type="number"
                min="2"
                max="120"
                className="input input-bordered input-xs w-11 font-mono text-center px-1"
                value={event.idleLoopIntervalSec}
                onChange={(e) => handleIdleIntervalChange(parseInt(e.target.value, 10) || 10)}
              />
              <span className="opacity-75">s</span>
            </div>
            <button
              type="button"
              className={cls(
                'btn btn-xs font-bold whitespace-nowrap px-2',
                isLoopPaused ? 'btn-warning' : 'btn-outline'
              )}
              onClick={handleTogglePauseLoop}
            >
              {isLoopPaused ? '▶ Resume Loop' : '⏸ Pause Loop'}
            </button>
          </div>

          {/* Phomemo M02X Thermal Printer Status Pill */}
          <PrinterConnectButton className="shrink-0" />
        </div>
      </div>

      {/* Active Recording / Countdown Banner */}
      {(stage === 'countdown' || stage === 'capturing') && (
        <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-error/15 border-2 border-error">
          <div className="flex items-center gap-3">
            <span className="loading loading-ring loading-md text-error" />
            <div>
              <p className="m-0 font-bold text-base">
                {stage === 'countdown'
                  ? `Starting in ${countdown}... (Start the rail pass now!)`
                  : `Recording pass: ${captureElapsedSec.toFixed(1)}s / ${maxCaptureSec}s max`}
              </p>
              <p className="m-0 text-xs opacity-80">
                Press <strong>Spacebar</strong> or click <strong>Stop &amp; Build</strong> as soon as the rail finishes.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {stage === 'capturing' && (
              <button
                type="button"
                className="btn btn-success btn-md font-bold"
                onClick={handleStopCapture}
              >
                ■ Stop &amp; Build Hologram (Space)
              </button>
            )}
            <button
              type="button"
              className="btn btn-outline btn-error btn-sm"
              onClick={handleAbortCapture}
            >
              Abort (Esc)
            </button>
          </div>
        </div>
      )}

      {/* Spotlight & Wiggle Preview Gate (Auto Mode & Manual Finalized Hold) */}
      {stage === 'spotlight' && spotlightCapture && (
        <div className="p-4 rounded-xl bg-primary/10 border-2 border-primary flex flex-col gap-3">
          <div className="flex flex-col sm:flex-row items-start justify-between gap-4">
            <div className="flex items-center gap-4">
              {spotlightWiggleUrls.length > 0 && (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={spotlightWiggleUrls[wiggleFrameIdx]}
                  alt="Hologram wiggle preview"
                  className="m-0 block w-36 aspect-video object-cover rounded-lg border border-base-300 shadow"
                />
              )}
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="m-0 text-base font-bold">
                    Spotlight: #{String(spotlightCapture.sequenceNumber).padStart(3, '0')}
                  </h3>
                  <span className="badge badge-primary font-mono">
                    {spotlightPaused ? 'PAUSED' : `${spotlightRemainingSec}s`}
                  </span>
                  <span
                    className={cls(
                      'badge badge-xs font-semibold',
                      spotlightFromManual
                        ? spotlightCapture.blocksSyncStatus === 'synced'
                          ? 'badge-success'
                          : 'badge-ghost'
                        : isAutoBlocksUpload
                        ? 'badge-info'
                        : 'badge-ghost'
                    )}
                  >
                    {spotlightFromManual
                      ? spotlightCapture.blocksSyncStatus === 'synced'
                        ? 'Synced to Blocks'
                        : 'Saved locally'
                      : isAutoBlocksUpload
                      ? 'Will publish to Blocks'
                      : 'Local only'}
                  </span>
                </div>
                <p className="m-0 text-xs opacity-80 mt-1">
                  Showing on 16&quot; display. Click <strong>Pause</strong> to hold longer, or type below to pause automatically.
                </p>

                {/* Instant Thermal Print / Reprint Controls */}
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <PrintSlipButton
                    getRenderOptions={getSpotlightRenderOptions}
                    printerConfig={event.printerConfig}
                    label="🖨️ Print Slip"
                    compact
                    showImageOnlyButton
                  />
                  {!spotlightCapture.blocksPermalink && (
                    <span className="text-[11px] opacity-70">
                      (QR uses event page until Blocks sync finishes)
                    </span>
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-start gap-2 shrink-0">
              <button
                type="button"
                className="btn btn-sm btn-outline border border-base-content/25"
                onClick={() => setSpotlightPaused((p) => !p)}
              >
                {spotlightPaused ? '▶ Resume Timer' : '⏸ Pause'}
              </button>

              <div className="flex flex-col gap-1.5">
                <button
                  type="button"
                  className="btn btn-sm btn-success w-full"
                  onClick={handleSpotlightKeepNow}
                >
                  {spotlightFromManual
                    ? '✓ Done (Resume Loop)'
                    : isAutoBlocksUpload
                    ? '✓ Keep & Publish'
                    : '✓ Keep Local'}
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-error btn-outline border border-error bg-error/10 w-full"
                  onClick={handleSpotlightDiscard}
                >
                  ✕ Discard &amp; Cancel
                </button>
              </div>

              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={handleSpotlightEdit}
              >
                ✎ Edit
              </button>
            </div>
          </div>

          {/* Guest Metadata & Local Follow-up Notes */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 pt-2 border-t border-primary/20">
            <label className="form-control w-full">
              <span className="label-text text-xs font-semibold mb-1">
                Blocks Title Append <span className="opacity-60">(Public)</span>
              </span>
              <input
                type="text"
                className="input input-bordered input-sm w-full bg-base-100"
                placeholder="e.g. Jeff and Sarah"
                value={spotlightTitleAppend}
                onFocus={() => setSpotlightPaused(true)}
                onChange={(e) => {
                  spotlightTitleAppendRef.current = e.target.value;
                  setSpotlightTitleAppend(e.target.value);
                  setSpotlightPaused(true);
                }}
              />
            </label>

            <label className="form-control w-full">
              <span className="label-text text-xs font-semibold mb-1">
                Blocks Description <span className="opacity-60">(Public)</span>
              </span>
              <input
                type="text"
                className="input input-bordered input-sm w-full bg-base-100"
                placeholder={`Captured at ${event.name}`}
                value={spotlightDescription}
                onFocus={() => setSpotlightPaused(true)}
                onChange={(e) => {
                  spotlightDescriptionRef.current = e.target.value;
                  setSpotlightDescription(e.target.value);
                  setSpotlightPaused(true);
                }}
              />
            </label>

            <label className="form-control w-full">
              <span className="label-text text-xs font-semibold mb-1">
                Private Notes <span className="text-warning">(Local Only)</span>
              </span>
              <input
                type="text"
                className="input input-bordered input-sm w-full bg-base-100"
                placeholder="e.g. jeff@gmail.com"
                value={spotlightPrivateNotes}
                onFocus={() => setSpotlightPaused(true)}
                onChange={(e) => {
                  spotlightPrivateNotesRef.current = e.target.value;
                  setSpotlightPrivateNotes(e.target.value);
                  setSpotlightPaused(true);
                }}
              />
            </label>
          </div>
        </div>
      )}

      {/* Live Camera Viewport */}
      <div className="relative w-full aspect-video max-h-[58vh] bg-black rounded-2xl overflow-hidden border border-base-300 shadow-lg">
        <video
          ref={videoRef}
          muted
          playsInline
          className="w-full h-full object-contain"
        />

        {/* Top-left clickable mode badge */}
        <div className="absolute top-3 left-3 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={stage !== 'idle'}
            onClick={handleToggleCaptureMode}
            title="Click to switch between Manual (90s) and Auto Capture Mode"
            className={cls(
              'badge font-mono text-xs font-bold px-3 py-2.5 shadow cursor-pointer',
              isAutoCaptureMode ? 'badge-success' : 'badge-warning'
            )}
          >
            {isAutoCaptureMode ? 'AUTO CAPTURE MODE' : 'MANUAL CAPTURE MODE (90s)'}
          </button>
          {!folderGranted && (
            <span className="badge badge-error text-xs">Folder permission needed</span>
          )}
        </div>

        {/* Framing Reticle Overlays */}
        {showSafeGuides && (
          <>
            {Math.abs(event.aspectRatio - 16 / 9) < 0.01 && (
              <div
                className="absolute inset-y-0 left-1/2 -translate-x-1/2 border-2 border-dashed border-amber-400/70 pointer-events-none flex items-end justify-center pb-2"
                style={{ width: '31.64%' }}
              >
                <span className="bg-black/70 text-amber-300 text-[10px] font-mono px-1.5 py-0.5 rounded">
                  9:16 Go Safe Zone
                </span>
              </div>
            )}
            <div className="absolute inset-y-4 inset-x-[10%] border border-sky-400/35 pointer-events-none" />
          </>
        )}

        {/* Center Countdown Overlay */}
        {stage === 'countdown' && (
          <div className="absolute inset-0 bg-black/50 flex flex-col items-center justify-center gap-2 pointer-events-none">
            <span className="text-8xl font-black text-white drop-shadow-lg">{countdown}</span>
            <span className="bg-black/70 text-amber-300 text-xs font-semibold px-3 py-1 rounded-full">
              Check floor mark &amp; Pocket 3 focus
            </span>
          </div>
        )}

        {/* Processing Overlay */}
        {stage === 'processing' && (
          <div className="absolute inset-0 bg-black/70 flex flex-col items-center justify-center gap-3 pointer-events-none">
            <span className="loading loading-spinner loading-lg text-primary" />
            <p className="m-0 text-white font-bold text-lg">
              {isAutoCaptureMode ? 'Stitching 48-View Hologram...' : 'Opening Trim Editor...'}
            </p>
          </div>
        )}
      </div>

      {/* Bottom Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="cursor-pointer flex items-center gap-2 text-xs font-medium">
          <input
            type="checkbox"
            className="checkbox checkbox-xs checkbox-primary"
            checked={showSafeGuides}
            onChange={(e) => setShowSafeGuides(e.target.checked)}
          />
          <span>Show Framing Guides</span>
        </label>

        <div className="flex flex-wrap items-center gap-2">
          {stage === 'idle' && latestCapture && (
            <button
              type="button"
              className="btn btn-outline btn-primary"
              onClick={() => {
                navigatingToEditorRef.current = true;
                onEditCapture(latestCapture);
              }}
            >
              ✏️ Edit Last Capture (#{String(latestCapture.sequenceNumber).padStart(3, '0')})
            </button>
          )}

          <button
            type="button"
            className="btn btn-primary btn-lg font-bold px-8"
            disabled={stage !== 'idle' || !cameraReady}
            onClick={triggerCaptureSequence}
          >
            📸 Start Capture (Spacebar)
          </button>
        </div>
      </div>
    </div>
  );
};