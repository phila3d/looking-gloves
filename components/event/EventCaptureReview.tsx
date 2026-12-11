import { PrivacyType } from '@lookingglass/blocks.js';
import cls from 'classnames';
import React, { FC, useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';

import useBlocksAPI from '@/components/blocks/useBlocksAPI';
import { useSequence } from '@/components/editor/useSequence';
import { LightFieldCropEditor } from '@/components/processors/LightFieldCropEditor';
import { LightFieldFocusEditor } from '@/components/processors/LightFieldFocusEditor';
import { canvasToBlob, drawBlobToCanvas } from '@/utils/canvas';
import { COLS } from '@/utils/constant';
import {
  EventCaptureRecord,
  EventConfig,
  listCapturesForEvent,
  patchCapture,
  readFileFromEventDir,
  verifyDirectoryPermission,
  writeBlobToEventDir,
} from '@/utils/eventDb';
import { holoplayClient } from '@/utils/holoplay';
import {
  buildQuiltCanvas,
  buildStatusSplashQuilt,
  canvasToPngBlob,
  extractFramesFromVideoBlob,
} from '@/utils/quiltBuilder';

export interface EventCaptureReviewProps {
  event: EventConfig;
  initialCapture?: EventCaptureRecord;
  onBack: () => void;
}

export const EventCaptureReview: FC<EventCaptureReviewProps> = ({
  event,
  initialCapture,
  onBack,
}) => {
  const { blocksClient, loggedIn } = useBlocksAPI();
  const {
    frames,
    setFrames,
    setSourceFrames,
    focus,
    setFocus,
    cropRegion,
    setCropRegion,
    setEnforceOrder,
    reset,
  } = useSequence();

  const [captures, setCaptures] = useState<EventCaptureRecord[]>([]);
  const [selectedCapture, setSelectedCapture] = useState<EventCaptureRecord | undefined>(
    initialCapture
  );
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});

  const [trimStartSec, setTrimStartSec] = useState<number>(initialCapture?.trimStartSec ?? event.trimStartSec);
  const [trimEndSec, setTrimEndSec] = useState<number>(initialCapture?.trimEndSec ?? event.trimEndSec);
  const [reverseOrder, setReverseOrder] = useState<boolean>(
    initialCapture?.reverseViewOrder ?? event.reverseViewOrder
  );
  const [editorStep, setEditorStep] = useState<'focus' | 'crop'>('focus');
  const [loadingVideo, setLoadingVideo] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  const loadCaptures = useCallback(async () => {
    const ok = await verifyDirectoryPermission(event.dirHandle, true);
    const items = await listCapturesForEvent(event.id);
    const active = items.filter((c) => c.status === 'active');
    setCaptures(active);

    if (ok && event.dirHandle) {
      const thumbs: Record<string, string> = {};
      for (const item of active) {
        try {
          const file = await readFileFromEventDir(event.dirHandle, item.quiltFileName);
          thumbs[item.id] = URL.createObjectURL(file);
        } catch {
          // Skip missing file
        }
      }
      setThumbnails(thumbs);
    }
  }, [event]);

  useEffect(() => {
    loadCaptures();
    return () => {
      reset();
    };
  }, [loadCaptures]);

  // Hydrate useSequence from the saved raw video file
  const openCaptureForEdit = useCallback(
    async (capture: EventCaptureRecord, customStart = capture.trimStartSec, customEnd = capture.trimEndSec) => {
      if (!event.dirHandle) {
        toast.error('Event folder handle missing.');
        return;
      }

      setLoadingVideo(true);
      setSelectedCapture(capture);
      setTrimStartSec(customStart);
      setTrimEndSec(customEnd);
      setReverseOrder(capture.reverseViewOrder);
      setEditorStep('focus');

      // Show "Processing hologram..." on the 16" display while re-editing
      const splash = buildStatusSplashQuilt('Processing hologram...', 'Adjusting timing & depth', {
        viewCount: capture.viewCount,
        aspectRatio: capture.aspectRatio,
        popPx: 26,
        accentColor: '#a855f7',
      });
      holoplayClient.showQuiltImage(splash, capture.viewCount, { silent: true });

      try {
        const videoFile = await readFileFromEventDir(event.dirHandle, capture.rawVideoFileName);
        const { frames: extracted } = await extractFramesFromVideoBlob(videoFile, {
          targetCount: capture.viewCount || event.targetFrameCount,
          trimStartSec: customStart,
          trimEndSec: customEnd,
        });

        const ordered = capture.reverseViewOrder ? [...extracted].reverse() : extracted;
        setEnforceOrder(true);
        setSourceFrames(ordered);
        setFrames(ordered);
        setFocus(capture.convergenceOffset || 0);
        setCropRegion(event.cropRegion);
      } catch (err) {
        console.error('Failed to hydrate video for re-edit:', err);
        toast.error('Could not load saved raw video file from folder.');
      } finally {
        setLoadingVideo(false);
      }
    },
    [event, setEnforceOrder, setSourceFrames, setFrames, setFocus, setCropRegion]
  );

  useEffect(() => {
    if (initialCapture) {
      openCaptureForEdit(initialCapture);
    }
  }, [initialCapture, openCaptureForEdit]);

  const handleSaveAndRepush = async () => {
    if (!selectedCapture || !frames?.length || !event.dirHandle) return;
    setSaving(true);

    try {
      const quiltCanvas = buildQuiltCanvas(frames, {
        focus,
        cropRegion,
        reverseOrder: false, // Already applied during hydration/toggle
        targetAspectRatio: selectedCapture.aspectRatio,
      });

      const pngBlob = await canvasToPngBlob(quiltCanvas);
      await writeBlobToEventDir(event.dirHandle, selectedCapture.quiltFileName, pngBlob);

      const updated = await patchCapture(selectedCapture.id, {
        trimStartSec,
        trimEndSec,
        convergenceOffset: focus,
        reverseViewOrder: reverseOrder,
        blocksSyncStatus: loggedIn ? 'syncing' : selectedCapture.blocksSyncStatus,
      });

      // Push immediately to 16" Looking Glass
      await holoplayClient.showQuiltImage(quiltCanvas, frames.length, { silent: true });

      // Refresh thumbnail
      setThumbnails((prev) => ({
        ...prev,
        [selectedCapture.id]: URL.createObjectURL(pngBlob),
      }));

      // Re-upload updated Quilt to Blocks if logged in
      if (loggedIn && blocksClient && updated) {
        const jpegBlob = await canvasToBlob(quiltCanvas, 0.92);
        const file = new File([jpegBlob], selectedCapture.quiltFileName.replace(/\.png$/, '.jpg'), {
          type: 'image/jpeg',
        });
        const rows = Math.ceil(frames.length / COLS);
        const seqLabel = String(selectedCapture.sequenceNumber).padStart(3, '0');
        const hologram = await blocksClient.uploadAndCreateQuiltHologram(file, {
          isPublished: true,
          privacy: PrivacyType.Unlisted,
          title: `${event.name} #${seqLabel} (Edited)`,
          description: `Edited hologram from ${event.name}`,
          aspectRatio: selectedCapture.aspectRatio,
          quiltCols: COLS,
          quiltRows: rows,
          quiltTileCount: frames.length,
        });
        await patchCapture(selectedCapture.id, {
          blocksSyncStatus: 'synced',
          blocksHologramId: hologram?.id,
          blocksPermalink: hologram?.permalink,
        });
      }

      toast.success(
        `Saved & pushed Capture #${String(selectedCapture.sequenceNumber).padStart(3, '0')} to 16" display`
      );
      await loadCaptures();
    } catch (err) {
      console.error('Re-edit save failed:', err);
      toast.error('Failed to save edited Quilt.');
    } finally {
      setSaving(false);
    }
  };

  const handleQuickPushSavedQuilt = async (capture: EventCaptureRecord) => {
    if (!event.dirHandle) return;
    try {
      const file = await readFileFromEventDir(event.dirHandle, capture.quiltFileName);
      const canvas = await drawBlobToCanvas(file);
      await holoplayClient.showQuiltImage(canvas, capture.viewCount, { silent: true });
      toast.success(`Showing #${String(capture.sequenceNumber).padStart(3, '0')} on 16" display`);
    } catch {
      toast.error('Could not read Quilt PNG from folder.');
    }
  };

  return (
    <div className="w-full max-w-5xl flex flex-col gap-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="m-0">Review &amp; Re-Edit — {event.name}</h2>
          <p className="m-0 text-xs opacity-75">
            Select any capture to adjust rail trim, zero-parallax focus, or crop and re-push to the 16&quot; display.
          </p>
        </div>
        <button type="button" className="btn btn-sm btn-ghost" onClick={onBack}>
          ← Back
        </button>
      </div>

      {/* Capture Filmstrip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
        {captures.map((cap) => {
          const isSelected = selectedCapture?.id === cap.id;
          return (
            <div
              key={cap.id}
              className={cls(
                'card bg-base-200 border p-2 flex flex-col gap-2',
                isSelected ? 'border-primary ring-2 ring-primary/40' : 'border-base-300'
              )}
            >
              <div className="aspect-video bg-black rounded overflow-hidden">
                {thumbnails[cap.id] && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={thumbnails[cap.id]}
                    alt={cap.quiltFileName}
                    className="w-full h-full object-cover"
                  />
                )}
              </div>
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>#{String(cap.sequenceNumber).padStart(3, '0')}</span>
                <span className="badge badge-xs">{cap.blocksSyncStatus}</span>
              </div>
              <div className="flex gap-1">
                <button
                  type="button"
                  className="btn btn-xs btn-primary flex-1"
                  onClick={() => openCaptureForEdit(cap)}
                >
                  Re-edit
                </button>
                <button
                  type="button"
                  className="btn btn-xs btn-info btn-outline"
                  onClick={() => handleQuickPushSavedQuilt(cap)}
                >
                  16&quot;
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Manual Trim + Existing Focus & Crop Editors */}
      {selectedCapture && (
        <div className="p-5 rounded-xl bg-base-200/80 border border-base-300 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0">
              Editing Capture #{String(selectedCapture.sequenceNumber).padStart(3, '0')}
            </h3>
            <div className="flex gap-2">
              <button
                type="button"
                className={cls('btn btn-xs', editorStep === 'focus' ? 'btn-primary' : 'btn-ghost')}
                onClick={() => setEditorStep('focus')}
              >
                1. Focus / Parallax
              </button>
              <button
                type="button"
                className={cls('btn btn-xs', editorStep === 'crop' ? 'btn-primary' : 'btn-ghost')}
                onClick={() => setEditorStep('crop')}
              >
                2. Crop Box
              </button>
            </div>
          </div>

          {/* Rail Trim & Direction Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-base-100 p-3 rounded-lg">
            <label className="form-control">
              <span className="label-text text-xs font-semibold">
                Trim Start ({trimStartSec.toFixed(2)}s)
              </span>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={trimStartSec}
                className="range range-xs"
                onChange={(e) => setTrimStartSec(parseFloat(e.target.value))}
                onMouseUp={() => openCaptureForEdit(selectedCapture, trimStartSec, trimEndSec)}
              />
            </label>

            <label className="form-control">
              <span className="label-text text-xs font-semibold">
                Trim End ({trimEndSec.toFixed(2)}s)
              </span>
              <input
                type="range"
                min={0}
                max={1.5}
                step={0.05}
                value={trimEndSec}
                className="range range-xs"
                onChange={(e) => setTrimEndSec(parseFloat(e.target.value))}
                onMouseUp={() => openCaptureForEdit(selectedCapture, trimStartSec, trimEndSec)}
              />
            </label>

            <div className="flex items-end">
              <button
                type="button"
                className="btn btn-xs btn-outline w-full"
                onClick={() => {
                  const nextRev = !reverseOrder;
                  setReverseOrder(nextRev);
                  if (frames?.length) setFrames([...frames].reverse());
                }}
              >
                Flip View Order ({reverseOrder ? 'Reversed' : 'Normal'})
              </button>
            </div>
          </div>

          {loadingVideo ? (
            <div className="py-10 flex justify-center">
              <span className="loading loading-spinner loading-lg" />
            </div>
          ) : (
            <>
              <LightFieldFocusEditor
                activated={editorStep === 'focus'}
                onDone={() => setEditorStep('crop')}
              />
              <LightFieldCropEditor
                activated={editorStep === 'crop'}
                onDone={handleSaveAndRepush}
              />

              <div className="flex justify-end gap-2 pt-2 border-t border-base-300">
                <button
                  type="button"
                  className={cls('btn btn-success', { loading: saving })}
                  disabled={saving || !frames?.length}
                  onClick={handleSaveAndRepush}
                >
                  Overwrite Quilt &amp; Push to 16&quot; Display
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};