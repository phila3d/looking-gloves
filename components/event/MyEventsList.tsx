import React, { FC, useEffect, useState } from 'react';
import { toast } from 'react-toastify';

import {
  deleteEvent,
  EventConfig,
  listCapturesForEvent,
  listEvents,
  verifyDirectoryPermission,
} from '@/utils/eventDb';

export interface MyEventsListProps {
  onCreateNew: () => void;
  onEditEvent: (event: EventConfig) => void;
  onLaunchBooth: (event: EventConfig) => void;
  onReviewCaptures: (event: EventConfig) => void;
}

interface EventCardSummary {
  config: EventConfig;
  captureCount: number;
  folderReady: boolean;
}

export const MyEventsList: FC<MyEventsListProps> = ({
  onCreateNew,
  onEditEvent,
  onLaunchBooth,
  onReviewCaptures,
}) => {
  const [items, setItems] = useState<EventCardSummary[]>([]);
  const [loading, setLoading] = useState(true);

  const loadAll = async () => {
    setLoading(true);
    try {
      const events = await listEvents();
      const summaries = await Promise.all(
        events.map(async (config) => {
          const captures = await listCapturesForEvent(config.id);
          const activeCount = captures.filter((c) => c.status === 'active').length;
          const folderReady = await verifyDirectoryPermission(config.dirHandle, false);
          return { config, captureCount: activeCount, folderReady };
        })
      );
      setItems(summaries);
    } catch (err) {
      console.error('Failed to load events:', err);
      toast.error('Could not read saved events from IndexedDB.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadAll();
  }, []);

  const handleLaunch = async (summary: EventCardSummary) => {
    const { config } = summary;
    if (config.dirHandle) {
      const granted = await verifyDirectoryPermission(config.dirHandle, true);
      if (!granted) {
        toast.warn('Folder write permission is required to archive videos and Quilts.');
        return;
      }
    } else {
      toast.warn('No local archive folder linked yet—edit event to select one.');
      return;
    }
    onLaunchBooth(config);
  };

  const handleReview = async (summary: EventCardSummary) => {
    const { config } = summary;
    if (config.dirHandle) {
      const granted = await verifyDirectoryPermission(config.dirHandle, true);
      if (!granted) {
        toast.warn('Folder read/write permission is required to load saved captures.');
        return;
      }
    }
    onReviewCaptures(config);
  };

  const handleDelete = async (event: EventConfig) => {
    if (!window.confirm(`Remove "${event.name}" from My Events? (Local files on disk will not be deleted.)`)) {
      return;
    }
    await deleteEvent(event.id);
    toast.info(`Removed "${event.name}"`);
    loadAll();
  };

  return (
    <div className="w-full max-w-4xl flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="m-0">My Booth Events</h2>
          <p className="text-xs opacity-75 m-0 mt-1">
            Launch a live 16&quot; Looking Glass photo booth or review and re-edit past captures.
          </p>
        </div>
        {items.length > 0 && (
          <button type="button" className="btn btn-primary btn-sm" onClick={onCreateNew}>
            + Create New Event
          </button>
        )}
      </div>

      {loading ? (
        <div className="flex items-center gap-2 py-8">
          <span className="loading loading-spinner loading-md text-primary" />
          <span className="text-sm">Loading saved events...</span>
        </div>
      ) : items.length === 0 ? (
        <div className="p-8 bg-base-200/70 rounded-xl border border-dashed border-base-300 flex flex-col items-center text-center gap-3">
          <p className="m-0 font-semibold">No events configured yet</p>
          <p className="m-0 text-xs opacity-75 max-w-md">
            Set up your first event (e.g., 26th Annual NonDenominational Party) to link a local save folder, lock your DJI Osmo Pocket 3 framing, and run the 16&quot; Looking Glass loop.
          </p>
          <button type="button" className="btn btn-primary btn-sm mt-1" onClick={onCreateNew}>
            + Configure First Event
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {items.map((summary) => {
            const { config, captureCount, folderReady } = summary;
            return (
              <div
                key={config.id}
                className="p-5 bg-base-200/70 rounded-xl border border-base-300 flex flex-col sm:flex-row sm:items-center justify-between gap-4"
              >
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="m-0 text-lg font-bold">{config.name}</h3>
                    <span className="badge badge-ghost font-mono text-xs">{config.slug}</span>
                    <span className="badge badge-primary badge-sm">
                      {captureCount} {captureCount === 1 ? 'Hologram' : 'Holograms'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs opacity-80">
                    <span>
                      Folder:{' '}
                      <strong className="font-mono">{config.dirName || 'Not set'}</strong>{' '}
                      {config.dirHandle && (
                        <span
                          className={`badge badge-xs ml-1 ${
                            folderReady ? 'badge-success' : 'badge-warning'
                          }`}
                        >
                          {folderReady ? 'Ready' : 'Re-authorize on Launch'}
                        </span>
                      )}
                    </span>
                    <span>•</span>
                    <span>
                      Loop: <strong>{config.idleLoopIntervalSec}s</strong> | Sweep:{' '}
                      <strong>{config.passDurationSec}s</strong> | Spotlight:{' '}
                      <strong>{config.spotlightDurationSec}s</strong>
                    </span>
                    <span>•</span>
                    <span>
                      Capture: <strong>{config.autoTrim ? 'Auto' : 'Manual'}</strong> | Focus:{' '}
                      <strong>{config.lockConvergence ? 'Locked' : 'Manual'}</strong>
                    </span>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    className="btn btn-success btn-sm"
                    onClick={() => handleLaunch(summary)}
                  >
                    ▶ Launch Booth
                  </button>
                  <button
                    type="button"
                    className="btn btn-outline btn-sm"
                    onClick={() => handleReview(summary)}
                  >
                    🎞️ Review / Re-edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    onClick={() => onEditEvent(config)}
                  >
                    ⚙️ Setup
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm text-error"
                    onClick={() => handleDelete(config)}
                    title="Remove event from list"
                  >
                    ✕
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};