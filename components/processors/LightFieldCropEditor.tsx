import React, { useEffect, useRef, useState } from 'react';

import { Cropper } from '@/components/common/Cropper';
import { IconButton } from '@/components/common/IconButton';
import { LightFieldFocusViewer } from '@/components/common/LightFieldFocusViewer';
import { useSequence } from '@/components/editor/useSequence';
import { scrollToBottom } from '@/utils/dom';

export interface LightFieldCropEditorProps {
  activated?: boolean;
  onDone: () => void;
  hideConfirmButton?: boolean;
  captureKey?: string;
  initialAspectRatio?: number;
}

function approximateRatio(ratio: number): [string, string] {
  if (!Number.isFinite(ratio) || ratio <= 0) return ['16', '9'];
  let bestW = Math.max(1, Math.round(ratio * 10));
  let bestH = 10;
  let bestErr = Infinity;

  for (let h = 1; h <= 20; h++) {
    const w = Math.round(ratio * h);
    if (w < 1 || w > 32) continue;
    const err = Math.abs(w / h - ratio);
    if (err < bestErr) {
      bestErr = err;
      bestW = w;
      bestH = h;
      if (err < 0.005) break;
    }
  }

  return [String(bestW), String(bestH)];
}

function detectAspectPreset(
  savedAspect: number | undefined,
  videoRatio: number,
  hasSubFrameCrop: boolean
): { preset: string; customW?: string; customH?: string } {
  if (!savedAspect || !Number.isFinite(savedAspect) || savedAspect <= 0) {
    return { preset: 'native' };
  }

  const TOL = 0.02;
  if (Math.abs(savedAspect - 9 / 16) < TOL) return { preset: '9:16' };
  if (Math.abs(savedAspect - 3 / 4) < TOL) return { preset: '3:4' };
  if (Math.abs(savedAspect - 4 / 3) < TOL) return { preset: '4:3' };
  if (Math.abs(savedAspect - 1) < TOL) return { preset: '1:1' };
  if (Math.abs(savedAspect - 16 / 9) < TOL) {
    return { preset: hasSubFrameCrop ? '16:9' : 'native' };
  }
  if (Math.abs(savedAspect - videoRatio) < TOL && !hasSubFrameCrop) {
    return { preset: 'native' };
  }

  const [w, h] = approximateRatio(savedAspect);
  return { preset: 'custom', customW: w, customH: h };
}

const LightFieldCropEditorComponent = ({
  activated,
  onDone,
  hideConfirmButton = false,
  captureKey,
  initialAspectRatio,
}: LightFieldCropEditorProps): JSX.Element | null => {
  const { focus, frames, cropRegion, setCropRegion } = useSequence();

  // Dynamically calculate native video ratio
  const videoRatio = frames?.[0] ? frames[0].width / frames[0].height : 16 / 9;

  const [aspectPreset, setAspectPreset] = useState<string>('native');
  const [customW, setCustomW] = useState<string>('16');
  const [customH, setCustomH] = useState<string>('9');

  const lastSyncedKeyRef = useRef<string | undefined>(undefined);
  const userChangedPresetRef = useRef<boolean>(false);

  // Auto-select matching preset (e.g., 9:16 -> Looking Glass Go) when opening a capture, without wiping cropRegion
  useEffect(() => {
    if (!captureKey && initialAspectRatio == null) return;

    if (lastSyncedKeyRef.current !== captureKey) {
      lastSyncedKeyRef.current = captureKey;
      userChangedPresetRef.current = false;
    }

    if (userChangedPresetRef.current) return;

    let effectiveAspect = initialAspectRatio;
    let hasSubFrameCrop = false;

    if (cropRegion?.width && cropRegion?.height) {
      if (cropRegion.unit === '%') {
        hasSubFrameCrop = cropRegion.width < 99.5 || cropRegion.height < 99.5;
        effectiveAspect = (cropRegion.width * videoRatio) / cropRegion.height;
      } else {
        hasSubFrameCrop = true;
        effectiveAspect = cropRegion.width / cropRegion.height;
      }
    }

    const detected = detectAspectPreset(effectiveAspect, videoRatio, hasSubFrameCrop);
    setAspectPreset(detected.preset);
    if (detected.preset === 'custom' && detected.customW && detected.customH) {
      setCustomW(detected.customW);
      setCustomH(detected.customH);
    }
  }, [captureKey, initialAspectRatio, videoRatio, cropRegion]);

  const parsedW = parseFloat(customW);
  const parsedH = parseFloat(customH);

  // Determine active ratio number
  const currentRatio =
    aspectPreset === 'native'
      ? videoRatio
      : aspectPreset === '3:4'
      ? 3 / 4
      : aspectPreset === '4:3'
      ? 4 / 3
      : aspectPreset === '16:9'
      ? 16 / 9
      : aspectPreset === '9:16'
      ? 9 / 16
      : aspectPreset === '1:1'
      ? 1
      : parsedW > 0 && parsedH > 0
      ? parsedW / parsedH
      : videoRatio;

  const handlePresetChange = (nextPreset: string) => {
    userChangedPresetRef.current = true;
    setAspectPreset(nextPreset);
    setCropRegion(undefined);
  };

  const handleCustomWChange = (val: string) => {
    userChangedPresetRef.current = true;
    setCustomW(val);
    if (parseFloat(val) > 0 && parseFloat(customH) > 0) {
      setCropRegion(undefined);
    }
  };

  const handleCustomHChange = (val: string) => {
    userChangedPresetRef.current = true;
    setCustomH(val);
    if (parseFloat(customW) > 0 && parseFloat(val) > 0) {
      setCropRegion(undefined);
    }
  };

  const handleSwapCustom = () => {
    userChangedPresetRef.current = true;
    setCustomW(customH);
    setCustomH(customW);
    setCropRegion(undefined);
  };

  const onConfirm = () => {
    if (!cropRegion || !cropRegion.width || !cropRegion.height) {
      setCropRegion({ unit: '%', x: 0, y: 0, width: 100, height: 100 });
    }
    onDone();
  };

  useEffect(() => {
    if (!hideConfirmButton && frames?.length && activated) {
      scrollToBottom();
    }
  }, [hideConfirmButton, frames, activated]);

  if (!activated) return null;

  return (
    <div className="w-full max-w-3xl flex flex-col items-start gap-2">
      {!hideConfirmButton && <h2 className="m-0">Crop</h2>}

      {/* Aspect ratio selector + optional custom W:H inputs + hint */}
      <div className="w-full flex flex-wrap items-center justify-between gap-2 text-sm text-gray-800 dark:text-gray-200">
        <div className="flex flex-wrap items-center gap-2">
          <label className="font-medium">Aspect Ratio:</label>
          <select
            value={aspectPreset}
            onChange={(e) => handlePresetChange(e.target.value)}
            className="bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 border border-gray-300 dark:border-gray-600 rounded-md px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="native">Original (Video Aspect Ratio)</option>
            <option value="16:9">16:9 (Looking Glass 16&quot; / Widescreen)</option>
            <option value="3:4">3:4 (Looking Glass Portrait)</option>
            <option value="9:16">9:16 (Looking Glass Go)</option>
            <option value="4:3">4:3</option>
            <option value="1:1">1:1 (Square)</option>
            <option value="custom">Custom (W : H)</option>
          </select>

          {aspectPreset === 'custom' && (
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min="0.1"
                step="any"
                aria-label="Custom aspect width"
                value={customW}
                onChange={(e) => handleCustomWChange(e.target.value)}
                className="w-20 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 border border-gray-300 dark:border-gray-600 rounded-md px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span className="font-semibold">:</span>
              <input
                type="number"
                min="0.1"
                step="any"
                aria-label="Custom aspect height"
                value={customH}
                onChange={(e) => handleCustomHChange(e.target.value)}
                className="w-20 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 border border-gray-300 dark:border-gray-600 rounded-md px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="button"
                title="Swap width and height"
                onClick={handleSwapCustom}
                className="px-2 py-1.5 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 text-xs font-medium"
              >
                ⇄
              </button>
            </div>
          )}
        </div>

        <span className="text-xs opacity-70">Drag handles to crop</span>
      </div>

      <div className="w-full relative [&_.ReactCrop]:w-full [&_.ReactCrop]:block [&_canvas]:w-full [&_canvas]:h-full [&_canvas]:block">
        <Cropper
          targetRatio={currentRatio}
          sourceRatio={videoRatio}
          crop={cropRegion}
          onChange={setCropRegion}
        >
          <div
            className="w-full relative overflow-hidden bg-black/90"
            style={{ aspectRatio: `${videoRatio}` }}
          >
            <LightFieldFocusViewer focus={focus} frames={frames} />
          </div>
        </Cropper>
      </div>

      {!hideConfirmButton && (
        <div className="w-full flex justify-end mt-1">
          <IconButton
            tooltip="Confirm"
            iconType="tick"
            buttonClassName="btn-success"
            onClick={onConfirm}
          />
        </div>
      )}
    </div>
  );
};

export const LightFieldCropEditor = Object.assign(LightFieldCropEditorComponent, {
  title: 'Crop',
});