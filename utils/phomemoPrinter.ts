export const PHOMEMO_PRINT_WIDTH = 384; // 48mm @ 203 DPI
const BYTES_PER_ROW = PHOMEMO_PRINT_WIDTH / 8; // 48 bytes per raster row
const MAX_BLOCK_ROWS = 200; // M02/M02X hardware limit is 255 rows per GS v 0 block

export type PhomemoProtocolMode = 'phomemo' | 'escpos';

export interface PhomemoPrintOptions {
  protocolMode?: PhomemoProtocolMode;
  chunkDelayMs?: number;
}

export interface PhomemoPrinterState {
  supported: boolean;
  connected: boolean;
  connecting: boolean;
  printing: boolean;
  deviceName: string | null;
  lastError: string | null;
}

interface BleCharacteristicProperties {
  write?: boolean;
  writeWithoutResponse?: boolean;
}

interface BleRemoteGATTCharacteristic {
  uuid: string;
  properties: BleCharacteristicProperties;
  writeValue: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
}

interface BleRemoteGATTService {
  uuid: string;
  getCharacteristics: () => Promise<BleRemoteGATTCharacteristic[]>;
}

interface BleRemoteGATTServer {
  connected: boolean;
  connect: () => Promise<BleRemoteGATTServer>;
  disconnect: () => void;
  getPrimaryServices: () => Promise<BleRemoteGATTService[]>;
}

interface BleDevice {
  name?: string;
  gatt?: BleRemoteGATTServer;
  addEventListener: (type: string, listener: () => void) => void;
}

interface NavigatorWithBluetooth extends Navigator {
  bluetooth?: {
    requestDevice: (options: {
      acceptAllDevices?: boolean;
      optionalServices?: Array<number | string>;
    }) => Promise<BleDevice>;
  };
}

type StateListener = (state: PhomemoPrinterState) => void;

let btDevice: BleDevice | null = null;
let btChar: BleRemoteGATTCharacteristic | null = null;

let state: PhomemoPrinterState = {
  supported: false,
  connected: false,
  connecting: false,
  printing: false,
  deviceName: null,
  lastError: null,
};

const listeners = new Set<StateListener>();

function checkBluetoothSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  return Boolean((navigator as NavigatorWithBluetooth).bluetooth);
}

function updateState(patch: Partial<PhomemoPrinterState>): void {
  state = {
    ...state,
    supported: checkBluetoothSupported(),
    ...patch,
  };
  listeners.forEach((listener) => listener(state));
}

export function getPhomemoPrinterState(): PhomemoPrinterState {
  return {
    ...state,
    supported: checkBluetoothSupported(),
  };
}

export function subscribePhomemoPrinter(listener: StateListener): () => void {
  listeners.add(listener);
  listener(getPhomemoPrinterState());
  return () => {
    listeners.delete(listener);
  };
}

export async function connectPhomemoPrinter(): Promise<string> {
  const nav = typeof navigator !== 'undefined' ? (navigator as NavigatorWithBluetooth) : undefined;
  if (!nav?.bluetooth) {
    const msg = 'Web Bluetooth is unavailable. Use Chrome or Edge on localhost/HTTPS.';
    updateState({ lastError: msg, connecting: false });
    throw new Error(msg);
  }

  updateState({ connecting: true, lastError: null });

  try {
    const device = await nav.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: [
        0xff00,
        0xae30,
        0xaf30,
        0x18f0,
        '49535343-fe7d-4ae5-8fa9-9fafd205e455',
      ],
    });

    device.addEventListener('gattserverdisconnected', () => {
      btChar = null;
      updateState({
        connected: false,
        connecting: false,
        printing: false,
        deviceName: null,
      });
    });

    if (!device.gatt) {
      throw new Error('Selected Bluetooth device does not expose a GATT server.');
    }

    const server = await device.gatt.connect();
    const services = await server.getPrimaryServices();

    let writableChar: BleRemoteGATTCharacteristic | null = null;
    for (const svc of services) {
      const chars = await svc.getCharacteristics();
      for (const ch of chars) {
        if (ch.uuid.startsWith('0000ff02')) {
          writableChar = ch;
          break;
        }
        if (!writableChar && (ch.properties.writeWithoutResponse || ch.properties.write)) {
          writableChar = ch;
        }
      }
      if (writableChar && writableChar.uuid.startsWith('0000ff02')) break;
    }

    if (!writableChar) {
      throw new Error('No writable GATT characteristic found on printer.');
    }

    btDevice = device;
    btChar = writableChar;

    const name = device.name || 'Phomemo M02X';
    updateState({
      connected: true,
      connecting: false,
      deviceName: name,
      lastError: null,
    });
    return name;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    updateState({
      connected: Boolean(btChar),
      connecting: false,
      lastError: msg,
    });
    throw err;
  }
}

export function disconnectPhomemoPrinter(): void {
  if (btDevice?.gatt?.connected) {
    btDevice.gatt.disconnect();
  }
  btDevice = null;
  btChar = null;
  updateState({
    connected: false,
    connecting: false,
    printing: false,
    deviceName: null,
  });
}

function canvasToMonoBytes(canvas: HTMLCanvasElement): { bytes: Uint8Array; height: number } {
  let source = canvas;

  if (canvas.width !== PHOMEMO_PRINT_WIDTH) {
    const resized = document.createElement('canvas');
    resized.width = PHOMEMO_PRINT_WIDTH;
    resized.height = Math.max(1, Math.round((canvas.height / canvas.width) * PHOMEMO_PRINT_WIDTH));
    const rctx = resized.getContext('2d', { willReadFrequently: true });
    if (rctx) {
      rctx.fillStyle = '#ffffff';
      rctx.fillRect(0, 0, resized.width, resized.height);
      rctx.drawImage(canvas, 0, 0, resized.width, resized.height);
    }
    source = resized;
  }

  const ctx = source.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for printing.');
  }

  const { width, height } = source;
  const data = ctx.getImageData(0, 0, width, height).data;
  const out = new Uint8Array(BYTES_PER_ROW * height);

  for (let y = 0; y < height; y++) {
    for (let bx = 0; bx < BYTES_PER_ROW; bx++) {
      let byte = 0;
      for (let bit = 0; bit < 8; bit++) {
        const x = bx * 8 + bit;
        const idx = (y * width + x) * 4;
        if (data[idx] < 128) {
          byte |= 0x80 >> bit;
        }
      }
      out[y * BYTES_PER_ROW + bx] = byte;
    }
  }

  return { bytes: out, height };
}

function buildPrintJob(
  monoBytes: Uint8Array,
  totalHeight: number,
  protocolMode: PhomemoProtocolMode
): Uint8Array {
  const chunks: Uint8Array[] = [];

  if (protocolMode === 'phomemo') {
    chunks.push(new Uint8Array([0x1b, 0x40, 0x1b, 0x61, 0x01, 0x1f, 0x11, 0x02, 0x04]));
  } else {
    chunks.push(new Uint8Array([0x1b, 0x40, 0x1b, 0x61, 0x01]));
  }

  for (let startRow = 0; startRow < totalHeight; startRow += MAX_BLOCK_ROWS) {
    const blockRows = Math.min(MAX_BLOCK_ROWS, totalHeight - startRow);
    const header = new Uint8Array([
      0x1d,
      0x76,
      0x30,
      0x00,
      BYTES_PER_ROW & 0xff,
      (BYTES_PER_ROW >> 8) & 0xff,
      blockRows & 0xff,
      (blockRows >> 8) & 0xff,
    ]);
    const slice = monoBytes.subarray(
      startRow * BYTES_PER_ROW,
      (startRow + blockRows) * BYTES_PER_ROW
    );
    chunks.push(header, slice);
  }

  if (protocolMode === 'phomemo') {
    chunks.push(
      new Uint8Array([
        0x1b, 0x64, 0x03,
        0x1b, 0x64, 0x03,
        0x1f, 0x11, 0x08,
        0x1f, 0x11, 0x0e,
        0x1f, 0x11, 0x07,
        0x1f, 0x11, 0x09,
      ])
    );
  } else {
    chunks.push(new Uint8Array([0x1b, 0x64, 0x05]));
  }

  const totalLen = chunks.reduce((sum, part) => sum + part.length, 0);
  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const part of chunks) {
    merged.set(part, offset);
    offset += part.length;
  }
  return merged;
}

export async function printCanvasToPhomemo(
  canvas: HTMLCanvasElement,
  options: PhomemoPrintOptions = {}
): Promise<void> {
  if (!btChar || !btDevice?.gatt?.connected) {
    throw new Error('Phomemo printer is not connected.');
  }
  if (state.printing) {
    throw new Error('A print job is already in progress.');
  }

  const protocolMode = options.protocolMode || 'phomemo';
  const delayMs = Math.max(5, options.chunkDelayMs ?? 20);

  updateState({ printing: true, lastError: null });

  try {
    const { bytes, height } = canvasToMonoBytes(canvas);
    const payload = buildPrintJob(bytes, height, protocolMode);
    const chunkSize = 128;
    const useNoResp = Boolean(
      btChar.properties.writeWithoutResponse && btChar.writeValueWithoutResponse
    );

    for (let i = 0; i < payload.length; i += chunkSize) {
      const chunk = payload.subarray(i, Math.min(i + chunkSize, payload.length));
      if (useNoResp && btChar.writeValueWithoutResponse) {
        await btChar.writeValueWithoutResponse(chunk);
      } else {
        await btChar.writeValue(chunk);
      }
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    updateState({ lastError: msg });
    throw err;
  } finally {
    updateState({ printing: false });
  }
}

export function downloadSlipPng(canvas: HTMLCanvasElement, fileName: string): void {
  const link = document.createElement('a');
  link.download = fileName.endsWith('.png') ? fileName : `${fileName}.png`;
  link.href = canvas.toDataURL('image/png');
  link.click();
}