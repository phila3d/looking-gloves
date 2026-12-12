import React, { useState, useEffect, useRef } from 'react';
import { Cropper } from '@/components/common/Cropper';
import { IconButton } from '@/components/common/IconButton';
import { LightFieldFocusViewer } from '@/components/common/LightFieldFocusViewer';
import { useSequence } from '@/components/editor/useSequence';
import { scrollToBottom } from '@/utils/dom';
import { SequenceProcessorInfo } from './types';

export type LightFieldCropEditorProps = Parameters<SequenceProcessorInfo>[0] & {
  hideConfirmButton?: boolean;
};

export const LightFieldCropEditor: ((
  props: LightFieldCropEditorProps
) => JSX.Element | null) & { title: string } = ({
  activated,
  onDone,
  hideConfirmButton = false,
}) => {
  const { focus, frames, cropRegion, setCropRegion } = useSequence();

  // Dynamically calculate native video ratio
  const videoRatio = frames?.[0] ? frames[0].width / frames[0].height : 16 / 9;

  const [aspectPreset, setAspectPreset] = useState<string>('native');
  const [customW, setCustomW] = useState<string>('16');
  const [customH, setCustomH] = useState<string>('9');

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

  const prevRatioRef = useRef<number>(currentRatio);

  const onConfirm = () => {
    if (!cropRegion || !cropRegion.width || !cropRegion.height) {
      setCropRegion({ unit: '%', x: 0, y: 0, width: 100, height: 100 });
    }
    onDone();
  };

  useEffect(() => {
    if (frames?.length && activated && !hideConfirmButton) {
      scrollToBottom();
    }
  }, [frames, activated, hideConfirmButton]);

  useEffect(() => {
    // Only reset cropRegion when the user changes the target ratio, not on initial mount
    if (prevRatioRef.current !== currentRatio) {
      prevRatioRef.current = currentRatio;
      setCropRegion(undefined);
    }
  }, [currentRatio, setCropRegion]);

  if (!activated) return null;

  return (
    <div className="w-full max-w-3xl flex flex-col items-start gap-2">
      {!hideConfirmButton && (
        <h2 className="!my-0 text-lg font-bold">Crop</h2>
      )}

      {/* Aspect ratio selector + optional custom W:H inputs + compact hint */}
      <div className="w-full flex flex-wrap items-center justify-between gap-2 text-sm text-gray-800 dark:text-gray-200">
        <div className="flex flex-wrap items-center gap-2">
          <label className="font-medium text-xs">Aspect Ratio:</label>
          <select
            value={aspectPreset}
            onChange={(e) => setAspectPreset(e.target.value)}
            className="bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 border border-gray-300 dark:border-gray-600 rounded-md px-2.5 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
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
                onChange={(e) => setCustomW(e.target.value)}
                className="w-16 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <span className="font-semibold">:</span>
              <input
                type="number"
                min="0.1"
                step="any"
                aria-label="Custom aspect height"
                value={customH}
                onChange={(e) => setCustomH(e.target.value)}
                className="w-16 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 border border-gray-300 dark:border-gray-600 rounded-md px-2 py-1 text-xs focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                type="button"
                title="Swap width and height"
                onClick={() => {
                  setCustomW(customH);
                  setCustomH(customW);
                }}
                className="px-2 py-1 rounded-md border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 hover:bg-gray-100 dark:hover:bg-gray-700 text-xs font-medium"
              >
                ⇄
              </button>
            </div>
          )}
        </div>

        <span className="text-xs opacity-60">Drag handles to crop</span>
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
        <div className="w-full flex justify-end mt-2">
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

LightFieldCropEditor.title = 'Crop';