import { PrivacyType } from '@lookingglass/blocks.js';
import cls from 'classnames';
import React, { FC, useCallback, useEffect, useState } from 'react';
import { toast } from 'react-toastify';

import useBlocksAPI from '@/components/blocks/useBlocksAPI';
import { useSequence } from '@/components/editor/useSequence';
import { LightFieldCropEditor } from '@/components/processors/LightFieldCropEditor';
import { LightFieldFocusEditor } from '@/components/processors/LightFieldFocusEditor';
import { VideoFramesExtractor } from '@/components/processors/VideoFramesExtractor';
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
    focus,
    setFocus,
    cropRegion,
    setCropRegion,
    setEnforceOrder,
    reset,
  } = useSequence();

  const [allCaptures, setAllCaptures] = useState<EventCaptureRecord[]>([]);
  const [showDiscarded, setShowDiscarded] = useState<boolean>(false);
  const [selectedCapture, setSelectedCapture] = useState<EventCaptureRecord | undefined>(
    initialCapture
  );
  const [rawVideoFile, setRawVideoFile] = useState<File | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const [activeDisplayId, setActiveDisplayId] = useState<string | null>(null);

  const [reverseOrder, setReverseOrder] = useState<boolean>(
    initialCapture?.reverseViewOrder ?? event.reverseViewOrder
  );
  const [editorStep, setEditorStep] = useState<'trim' | 'focus' | 'crop'>('trim');
  const [loadingVideo, setLoadingVideo] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);

  const loadCaptures = useCallback(async () => {
    const ok = await verifyDirectoryPermission(event.dirHandle, true);
    const items = await listCapturesForEvent(event.id);
    setAllCaptures(items);

    if (ok && event.dirHandle) {
      const thumbs: Record<string, string> = {};
      for (const item of items) {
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
  }, [loadCaptures, reset]);

  // Load the saved raw video file so Step 1 opens the live VideoFramesExtractor trim preview
  const openCaptureForEdit = useCallback(
    async (capture: EventCaptureRecord) => {
      if (!event.dirHandle) {
        toast.error('Event folder handle missing.');
        return;
      }

      setLoadingVideo(true);
      setActiveDisplayId(null);
      setSelectedCapture(capture);
      setReverseOrder(capture.reverseViewOrder);
      setEditorStep('trim');
      setEnforceOrder(true);
      setFocus(capture.convergenceOffset || 0);
      setCropRegion(event.cropRegion);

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
        setRawVideoFile(videoFile);
      } catch (err) {
        console.error('Failed to load video for re-edit:', err);
        toast.error('Could not load saved raw video file from folder.');
      } finally {
        setLoadingVideo(false);
      }
    },
    [event, setEnforceOrder, setFocus, setCropRegion]
  );

  useEffect(() => {
    if (initialCapture) {
      openCaptureForEdit(initialCapture);
    }
  }, [initialCapture, openCaptureForEdit]);

  // Hide a bad take from the UI and 16" loop while keeping the raw video & Quilt files on disk
  const handleToggleDiscard = async (capture: EventCaptureRecord) => {
    const isCurrentlyDiscarded = capture.status === 'discarded';
    const nextStatus = isCurrentlyDiscarded ? 'active' : 'discarded';

    await patchCapture(capture.id, { status: nextStatus });

    if (!isCurrentlyDiscarded && selectedCapture?.id === capture.id) {
      setSelectedCapture(undefined);
      setRawVideoFile(null);
    }

    if (!isCurrentlyDiscarded && activeDisplayId === capture.id) {
      await holoplayClient.clearDisplay({ silent: true });
      setActiveDisplayId(null);
    }

    const seqLabel = String(capture.sequenceNumber).padStart(3, '0');
    if (isCurrentlyDiscarded) {
      toast.success(`Restored #${seqLabel} to event view`);
    } else {
      toast.info(`Hid #${seqLabel} from view (files kept on disk)`);
    }

    await loadCaptures();
  };

  // Called when VideoFramesExtractor finishes extracting trimmed frames
  const handleTrimDone = () => {
    if (reverseOrder && frames?.length) {
      setFrames([...frames].reverse());
    }
    setEditorStep('focus');
  };

  const handleSaveAndRepush = async () => {
    if (!selectedCapture || !frames?.length || !event.dirHandle) return;
    setSaving(true);

    try {
      const quiltCanvas = buildQuiltCanvas(frames, {
        focus,
        cropRegion,
        reverseOrder: false, // Already applied on trim / toggle
        targetAspectRatio: selectedCapture.aspectRatio,
      });

      const pngBlob = await canvasToPngBlob(quiltCanvas);
      await writeBlobToEventDir(event.dirHandle, selectedCapture.quiltFileName, pngBlob);

      const updated = await patchCapture(selectedCapture.id, {
        convergenceOffset: focus,
        reverseViewOrder: reverseOrder,
        blocksSyncStatus: loggedIn ? 'syncing' : selectedCapture.blocksSyncStatus,
        blocksError: loggedIn ? undefined : selectedCapture.blocksError,
      });

      // Push immediately to 16" Looking Glass
      await holoplayClient.showQuiltImage(quiltCanvas, frames.length, { silent: true });
      setActiveDisplayId(selectedCapture.id);

      // Refresh thumbnail
      setThumbnails((prev) => ({
        ...prev,
        [selectedCapture.id]: URL.createObjectURL(pngBlob),
      }));

      // Re-upload updated Quilt to Blocks if logged in
      if (loggedIn && blocksClient && updated) {
        try {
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
// Attach to selected event playlist if supported by the SDK instance
 if (event.blocksPlaylistId && hologram?.id) {
            const clientWithPlaylist = blocksClient as unknown as {
              addHologramToPlaylist?: (playlistId: string, hologramId: string) => Promise<unknown>;
            };
            await clientWithPlaylist.addHologramToPlaylist?.(event.blocksPlaylistId, String(hologram.id));
          }

          await patchCapture(selectedCapture.id, {
            blocksSyncStatus: 'synced',
            blocksHologramId: hologram?.id != null ? String(hologram.id) : undefined,
            blocksPermalink: hologram?.permalink,
            blocksError: undefined,
          });
        } catch (syncErr) {
          console.error('Blocks re-upload failed:', syncErr);
          await patchCapture(selectedCapture.id, {
            blocksSyncStatus: 'error',
            blocksError: syncErr instanceof Error ? syncErr.message : 'Blocks upload failed',
          });
        }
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

  // Toggle saved Quilt on/off on the 16-inch Looking Glass
  const handleTogglePushSavedQuilt = async (capture: EventCaptureRecord) => {
    if (!event.dirHandle) return;

    if (activeDisplayId === capture.id) {
      await holoplayClient.clearDisplay({ silent: true });
      setActiveDisplayId(null);
      toast.info('Cleared 16" display');
      return;
    }

    try {
      const file = await readFileFromEventDir(event.dirHandle, capture.quiltFileName);
      const canvas = await drawBlobToCanvas(file);
      await holoplayClient.showQuiltImage(canvas, capture.viewCount, { silent: true });
      setActiveDisplayId(capture.id);
      toast.success(`Showing #${String(capture.sequenceNumber).padStart(3, '0')} on 16" display`);
    } catch {
      toast.error('Could not read Quilt PNG from folder.');
    }
  };

  const discardedCount = allCaptures.filter((c) => c.status === 'discarded').length;
  const visibleCaptures = showDiscarded
    ? allCaptures
    : allCaptures.filter((c) => c.status !== 'discarded');

  return (
    <div className="w-full max-w-5xl flex flex-col gap-6 pb-10">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="m-0">Review &amp; Re-Edit — {event.name}</h2>
          <p className="m-0 text-xs opacity-75">
            Select any capture to adjust trim, zero-parallax focus, or crop and push to the 16&quot; display.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {discardedCount > 0 && (
            <button
              type="button"
              className={cls('btn btn-xs', showDiscarded ? 'btn-warning' : 'btn-outline')}
              onClick={() => setShowDiscarded((v) => !v)}
            >
              {showDiscarded ? 'Hide discarded' : `Show hidden (${discardedCount})`}
            </button>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onBack}>
            ← Back
          </button>
        </div>
      </div>

      {/* Capture Filmstrip */}
      {visibleCaptures.length === 0 ? (
        <div className="p-8 text-center rounded-xl bg-base-200/60 border border-base-300 text-sm opacity-75">
          No active captures found for this event yet.
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
          {visibleCaptures.map((cap) => {
            const isSelected = selectedCapture?.id === cap.id;
            const isDiscarded = cap.status === 'discarded';
            const isOnDisplay = activeDisplayId === cap.id;
            const syncErrorDetail =
              cap.blocksError ||
              (cap.blocksSyncStatus === 'error'
                ? 'Not logged in to Blocks when captured (or upload failed)'
                : undefined);

            return (
              <div
                key={cap.id}
                className={cls(
                  'card bg-base-200 border p-2 flex flex-col gap-2 relative',
                  isSelected ? 'border-primary ring-2 ring-primary/40' : 'border-base-300',
                  isDiscarded && 'opacity-60'
                )}
              >
                <div className="aspect-video bg-black rounded overflow-hidden relative">
                  {thumbnails[cap.id] && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={thumbnails[cap.id]}
                      alt={cap.quiltFileName}
                      className="w-full h-full object-cover"
                    />
                  )}
                  <button
                    type="button"
                    className={cls(
                      'btn btn-xs btn-circle absolute top-1 right-1',
                      isDiscarded ? 'btn-success' : 'btn-neutral bg-black/70 border-none text-white'
                    )}
                    title={isDiscarded ? 'Restore capture' : 'Hide capture (keep files on disk)'}
                    onClick={() => handleToggleDiscard(cap)}
                  >
                    {isDiscarded ? '↺' : '✕'}
                  </button>
                </div>

                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>
                    #{String(cap.sequenceNumber).padStart(3, '0')}
                    {isDiscarded ? ' (hidden)' : ''}
                  </span>
                  <span
                    title={syncErrorDetail}
                    className={cls('badge badge-xs', {
                      'badge-error': cap.blocksSyncStatus === 'error',
                      'badge-success': cap.blocksSyncStatus === 'synced',
                      'badge-warning': cap.blocksSyncStatus === 'syncing',
                    })}
                  >
                    {cap.blocksSyncStatus}
                  </span>
                </div>

                {syncErrorDetail && (
                  <p className="m-0 text-[11px] text-error leading-tight">{syncErrorDetail}</p>
                )}

                <div className="flex gap-1 mt-auto">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary flex-1"
                    onClick={() => openCaptureForEdit(cap)}
                  >
                    Re-edit
                  </button>
                  <button
                    type="button"
                    className={cls('btn btn-xs btn-info', { 'btn-outline': !isOnDisplay })}
                    title={isOnDisplay ? 'Clear 16" display' : 'Show on 16" display'}
                    onClick={() => handleTogglePushSavedQuilt(cap)}
                  >
                    {isOnDisplay ? '16" ×' : '16"'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Full /video-parity Trim -> Focus -> Crop Pipeline */}
      {selectedCapture && (
        <div className="p-5 rounded-xl bg-base-200/80 border border-base-300 flex flex-col gap-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="m-0">
              Editing Capture #{String(selectedCapture.sequenceNumber).padStart(3, '0')}
            </h3>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="btn btn-xs btn-outline"
                onClick={() => {
                  const nextRev = !reverseOrder;
                  setReverseOrder(nextRev);
                  if (frames?.length) {
                    setFrames([...frames].reverse());
                  }
                }}
              >
                View Order: {reverseOrder ? 'Reversed' : 'Normal'}
              </button>

              <button
                type="button"
                className={cls('btn btn-xs', editorStep === 'trim' ? 'btn-primary' : 'btn-ghost')}
                onClick={() => setEditorStep('trim')}
              >
                1. Trim
              </button>
              <button
                type="button"
                className={cls('btn btn-xs', editorStep === 'focus' ? 'btn-primary' : 'btn-ghost')}
                disabled={!frames?.length}
                onClick={() => setEditorStep('focus')}
              >
                2. Focus / Parallax
              </button>
              <button
                type="button"
                className={cls('btn btn-xs', editorStep === 'crop' ? 'btn-primary' : 'btn-ghost')}
                disabled={!frames?.length}
                onClick={() => setEditorStep('crop')}
              >
                3. Crop Box
              </button>
            </div>
          </div>

          {loadingVideo ? (
            <div className="py-10 flex justify-center">
              <span className="loading loading-spinner loading-lg" />
            </div>
          ) : (
            <>
              <VideoFramesExtractor
                activated={editorStep === 'trim'}
                initialFile={rawVideoFile}
                hideFileInput
                onDone={handleTrimDone}
              />
              <LightFieldFocusEditor
                activated={editorStep === 'focus'}
                onDone={() => setEditorStep('crop')}
              />
              <LightFieldCropEditor
                activated={editorStep === 'crop'}
                onDone={handleSaveAndRepush}
              />

              {editorStep !== 'trim' && (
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
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};