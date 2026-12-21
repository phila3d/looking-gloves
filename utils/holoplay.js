import * as HoloPlayCore from 'holoplay-core';
import { toast } from 'react-toastify';

import { COLS } from './constant';

const TAG = '[HoloPlay Service]';

/**
 * Encode a canvas directly to a JPEG Uint8Array without base64/atob/split heap spikes.
 * @param {HTMLCanvasElement} canvas
 * @param {number} [quality=0.92]
 * @returns {Promise<Uint8Array>}
 */
const canvasToJpegBytes = (canvas, quality = 0.92) =>
  new Promise((resolve, reject) => {
    canvas.toBlob(
      async (blob) => {
        if (!blob) {
          reject(new Error('Failed to encode quilt canvas to JPEG blob'));
          return;
        }
        try {
          const buffer = await blob.arrayBuffer();
          resolve(new Uint8Array(buffer));
        } catch (err) {
          reject(err);
        }
      },
      'image/jpeg',
      quality
    );
  });

/**
 * @typedef {object} HoloPlayClientOptions
 * @property {boolean} [silent] - if true, no toast will be shown in case of error
 */

class HoloPlayClient {
  #client = null;

  /**
   * connect to Looking Glass Bridge service
   * @param {HoloPlayClientOptions} [options]
   */
  #connect = async (options) => {
    if (this.#client) return this.#client;

    return new Promise((resolve, reject) => {
      // https://docs.lookingglassfactory.com/core/corejs/api/client
      this.#client = new HoloPlayCore.Client(
        // init callback
        (msg) => {
          console.log(TAG, 'Init callback', msg);
          resolve(this.#client);
        },
        // error callback
        (error) => {
          this.#client = null;
          !options?.silent && toast.error('Unable to connect to Looking Glass Bridge');
          console.error(TAG, 'Error callback', error);
          reject(error);
        },
        // close callback
        () => {
          this.#client = null;
          console.log(TAG, 'HoloPlay client closed');
        },
        false, // debug
        'com.spoon.lookinggloves' // app id
      );
    });
  };

  /**
   * show quilt image on Looking Glass
   * @param {HTMLCanvasElement} quiltInCanvas
   * @param {number} numberOfFrames
   * @param {HoloPlayClientOptions} [options]
   */
  showQuiltImage = async (quiltInCanvas, numberOfFrames, options) => {
    try {
      const client = await this.#connect(options);

      const rows = Math.ceil(numberOfFrames / COLS);
      const frameWidth = quiltInCanvas.width / COLS;
      const frameHeight = quiltInCanvas.height / rows;
      const aspect = frameWidth / frameHeight;

      const binaryData = await canvasToJpegBytes(quiltInCanvas, 0.92);

      const showCmd = new HoloPlayCore.ShowMessage(
        { vx: COLS, vy: rows, vtotal: numberOfFrames, aspect },
        binaryData,
        0
      );
      await client.sendMessage(showCmd);
    } catch (error) {
      console.error(TAG, 'error', error);
    }
  };

  /**
   * clear Looking Glass display to solid black
   * @param {HoloPlayClientOptions} [options]
   */
  clearDisplay = async (options) => {
    const blank = document.createElement('canvas');
    blank.width = COLS * 16;
    blank.height = 6 * 9;
    try {
      const ctx = blank.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, blank.width, blank.height);
      }
      await this.showQuiltImage(blank, COLS * 6, options);
    } finally {
      blank.width = 0;
      blank.height = 0;
    }
  };
}

export const holoplayClient = new HoloPlayClient();