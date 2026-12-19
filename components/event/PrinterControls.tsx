import cls from 'classnames';
import React, { FC, useEffect, useState } from 'react';
import { toast } from 'react-toastify';

import {
  connectPhomemoPrinter,
  disconnectPhomemoPrinter,
  downloadSlipPng,
  getPhomemoPrinterState,
  PhomemoPrinterState,
  printCanvasToPhomemo,
  subscribePhomemoPrinter,
} from '@/utils/phomemoPrinter';
import {
  EventPrinterConfig,
  renderReceiptCanvas,
  RenderReceiptOptions,
} from '@/utils/receiptCanvas';

export function usePhomemoPrinter(): PhomemoPrinterState & {
  connect: () => Promise<void>;
  disconnect: () => void;
} {
  const [printerState, setPrinterState] = useState<PhomemoPrinterState>(() =>
    getPhomemoPrinterState()
  );

  useEffect(() => {
    return subscribePhomemoPrinter(setPrinterState);
  }, []);

  const connect = async () => {
    try {
      const name = await connectPhomemoPrinter();
      toast.success(`Connected to ${name}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!/cancel/i.test(msg)) {
        toast.error(`Printer connection failed: ${msg}`);
      }
    }
  };

  const disconnect = () => {
    disconnectPhomemoPrinter();
    toast.info('Phomemo printer disconnected.');
  };

  return {
    ...printerState,
    connect,
    disconnect,
  };
}

export interface PrinterConnectButtonProps {
  className?: string;
}

export const PrinterConnectButton: FC<PrinterConnectButtonProps> = ({ className }) => {
  const { supported, connected, connecting, printing, deviceName, connect, disconnect } =
    usePhomemoPrinter();

  if (!supported) {
    return (
      <span
        className={cls('badge badge-ghost badge-sm text-xs opacity-70', className)}
        title="Web Bluetooth requires Chrome or Edge on desktop/Android"
      >
        🖨️ BLE N/A
      </span>
    );
  }

  if (connected) {
    return (
      <button
        type="button"
        className={cls('btn btn-xs btn-success gap-1 whitespace-nowrap', className)}
        onClick={disconnect}
        disabled={printing}
        title={`Connected to ${deviceName || 'M02X'} — click to disconnect`}
      >
        <span>{printing ? '🖨️ Printing...' : `🖨️ ${deviceName || 'M02X'}`}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      className={cls('btn btn-xs btn-outline gap-1 whitespace-nowrap', className)}
      onClick={connect}
      disabled={connecting}
      title="Pair Phomemo M02X thermal printer over Bluetooth"
    >
      <span>{connecting ? 'Connecting...' : '🖨️ Connect M02X'}</span>
    </button>
  );
};

export interface PrintSlipButtonProps {
  getRenderOptions: () => Promise<RenderReceiptOptions | null> | RenderReceiptOptions | null;
  printerConfig?: Partial<EventPrinterConfig>;
  label?: string;
  compact?: boolean;
  showImageOnlyButton?: boolean;
  className?: string;
}

export const PrintSlipButton: FC<PrintSlipButtonProps> = ({
  getRenderOptions,
  printerConfig,
  label = '🖨️ Print Slip',
  compact = false,
  showImageOnlyButton = true,
  className,
}) => {
  const { connected, printing, connect } = usePhomemoPrinter();
  const [busy, setBusy] = useState(false);

  const runPrint = async (imageOnly: boolean, downloadOnly = false) => {
    if (!downloadOnly && !connected) {
      await connect();
      if (!getPhomemoPrinterState().connected) return;
    }

    setBusy(true);
    try {
      const opts = await getRenderOptions();
      if (!opts) {
        toast.warn('Quilt image not ready to print yet.');
        return;
      }

      const slipCanvas = renderReceiptCanvas({
        ...opts,
        printerConfig: {
          ...(opts.printerConfig || {}),
          ...(printerConfig || {}),
        },
        imageOnly,
      });

      if (downloadOnly) {
        const suffix = imageOnly ? '3d_card' : 'slip';
        downloadSlipPng(slipCanvas, `capture_${opts.sequenceNumber}_${suffix}.png`);
        toast.success('Saved 384px thermal PNG.');
        return;
      }

      await printCanvasToPhomemo(slipCanvas, {
        chunkDelayMs: printerConfig?.bleChunkDelayMs ?? opts.printerConfig?.bleChunkDelayMs ?? 20,
      });

      toast.success(
        imageOnly
          ? `Printed 3D Image-Only card (#${opts.sequenceNumber})!`
          : `Printed slip for #${opts.sequenceNumber}!`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`Print failed: ${msg}`);
    } finally {
      setBusy(false);
    }
  };

  const btnSize = compact ? 'btn-xs' : 'btn-sm';

  return (
    <div className={cls('inline-flex items-center gap-1 flex-wrap', className)}>
      <button
        type="button"
        className={cls('btn btn-primary whitespace-nowrap', btnSize)}
        onClick={() => runPrint(false, false)}
        disabled={busy || printing}
        title={connected ? 'Print event slip to Phomemo M02X' : 'Connect M02X and print slip'}
      >
        {busy || printing ? 'Printing...' : label}
      </button>

      {showImageOnlyButton && (
        <button
          type="button"
          className={cls('btn btn-outline whitespace-nowrap', btnSize)}
          onClick={() => runPrint(true, false)}
          disabled={busy || printing}
          title="Print just the 3D stereo image (no header, caption, or QR code)"
        >
          3D Only
        </button>
      )}
    </div>
  );
};