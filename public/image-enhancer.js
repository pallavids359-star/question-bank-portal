/*
 * Diagram Clarity Enhancer (browser port of qb-image-enhancer/app2.py).
 *
 * Same steps as enhance_diagram() in the Streamlit app, using the app's
 * default slider settings:
 *   upscale x2 -> dark mask (gray <= 220) + blue mask (HSV) -> close gaps (3x3)
 *   -> remove specks smaller than 33 px (8-connected) -> black strokes on white.
 *
 * Every question image (attach, paste, drag-drop, bulk import paste, bulk edit
 * attach) passes through window.QBImageEnhancer.enhanceDataUrl() before it is
 * uploaded/stored. If anything fails, the original image is used unchanged.
 */
(function (root) {
  'use strict';

  const DEFAULTS = Object.freeze({
    blackThreshold: 220,
    blueSaturation: 150,
    blueValue: 30,
    keepBlue: false,
    removeSpeckles: true,
    scale: 2,
    closeKernel: 3,
    minComponentArea: 33,
    maxOutputSide: 2400,
    // Vercel rejects request bodies over ~4.5 MB; stay well below it.
    maxDataUrlLength: 3_000_000,
  });

  // OpenCV COLOR_BGR2GRAY
  function grayOf(r, g, b) {
    return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }

  // OpenCV 8-bit COLOR_BGR2HSV: H 0..180, S 0..255, V 0..255
  function hsvOf(r, g, b) {
    const v = Math.max(r, g, b);
    const mn = Math.min(r, g, b);
    const diff = v - mn;
    const s = v === 0 ? 0 : Math.round((255 * diff) / v);
    let h = 0;
    if (diff !== 0) {
      if (v === r) h = (60 * (g - b)) / diff;
      else if (v === g) h = 120 + (60 * (b - r)) / diff;
      else h = 240 + (60 * (r - g)) / diff;
      if (h < 0) h += 360;
    }
    return [Math.round(h / 2), s, v];
  }

  // Rectangular dilate (max) / erode (min); pixels outside the image are ignored,
  // matching OpenCV's default border handling for morphology.
  function morph(mask, width, height, k, isDilate) {
    const r = Math.floor(k / 2);
    const tmp = new Uint8Array(mask.length);
    const out = new Uint8Array(mask.length);
    const pick = isDilate ? 255 : 0;
    for (let y = 0; y < height; y++) {
      const row = y * width;
      for (let x = 0; x < width; x++) {
        let val = isDilate ? 0 : 255;
        const x0 = Math.max(0, x - r);
        const x1 = Math.min(width - 1, x + (k - 1 - r));
        for (let xx = x0; xx <= x1; xx++) {
          if (mask[row + xx] === pick) { val = pick; break; }
        }
        tmp[row + x] = val;
      }
    }
    for (let y = 0; y < height; y++) {
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(height - 1, y + (k - 1 - r));
      for (let x = 0; x < width; x++) {
        let val = isDilate ? 0 : 255;
        for (let yy = y0; yy <= y1; yy++) {
          if (tmp[yy * width + x] === pick) { val = pick; break; }
        }
        out[y * width + x] = val;
      }
    }
    return out;
  }

  function closeMask(mask, width, height, k) {
    if (!k || k <= 1) return mask;
    return morph(morph(mask, width, height, k, true), width, height, k, false);
  }

  // Drop 8-connected blobs smaller than minArea (does not thin strokes).
  function removeSmallComponents(mask, width, height, minArea) {
    const out = new Uint8Array(mask.length);
    const seen = new Uint8Array(mask.length);
    const queue = new Int32Array(mask.length);
    for (let start = 0; start < mask.length; start++) {
      if (mask[start] === 0 || seen[start]) continue;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      seen[start] = 1;
      while (head < tail) {
        const p = queue[head++];
        const px = p % width;
        const py = (p - px) / width;
        for (let dy = -1; dy <= 1; dy++) {
          const ny = py + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const nx = px + dx;
            if ((dx === 0 && dy === 0) || nx < 0 || nx >= width) continue;
            const q = ny * width + nx;
            if (mask[q] !== 0 && !seen[q]) { seen[q] = 1; queue[tail++] = q; }
          }
        }
      }
      if (tail >= minArea) {
        for (let i = 0; i < tail; i++) out[queue[i]] = 255;
      }
    }
    return out;
  }

  /**
   * Core enhancement on already-upscaled RGBA pixels.
   * @param {Uint8ClampedArray|Uint8Array} rgba  width*height*4
   * @returns {Uint8ClampedArray} new RGBA pixels
   */
  function enhancePixels(rgba, width, height, options) {
    const o = Object.assign({}, DEFAULTS, options || {});
    const n = width * height;
    let black = new Uint8Array(n);
    let blue = new Uint8Array(n);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2];
      if (grayOf(r, g, b) <= o.blackThreshold) black[i] = 255;
      const [h, s, v] = hsvOf(r, g, b);
      if (h >= 85 && h <= 140 && s >= o.blueSaturation && v >= o.blueValue) blue[i] = 255;
    }

    black = closeMask(black, width, height, o.closeKernel);
    blue = closeMask(blue, width, height, o.closeKernel);

    if (o.removeSpeckles) {
      black = removeSmallComponents(black, width, height, o.minComponentArea);
      blue = removeSmallComponents(blue, width, height, o.minComponentArea);
    }

    const out = new Uint8ClampedArray(n * 4);
    for (let i = 0, j = 0; i < n; i++, j += 4) {
      let r = 255, g = 255, b = 255;
      if (o.keepBlue) {
        if (black[i]) { r = 0; g = 0; b = 0; }
        if (blue[i]) { r = 0; g = 90; b = 220; }
      } else if (black[i] || blue[i]) {
        r = 0; g = 0; b = 0;
      }
      out[j] = r; out[j + 1] = g; out[j + 2] = b; out[j + 3] = 255;
    }
    return out;
  }

  function loadImage(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image could not be read for enhancement.'));
      img.src = src;
    });
  }

  function renderEnhanced(img, w0, h0, scale, o) {
    const width = Math.max(1, Math.round(w0 * scale));
    const height = Math.max(1, Math.round(h0 * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    // Transparent areas count as white paper, not black.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, width, height);
    const source = ctx.getImageData(0, 0, width, height);
    source.data.set(enhancePixels(source.data, width, height, o));
    ctx.putImageData(source, 0, 0);
    return canvas.toDataURL('image/png');
  }

  /**
   * Enhance an image data URL in the browser. Resolves to a PNG data URL,
   * or to the original data URL if it is not an image data URL or anything fails.
   */
  async function enhanceDataUrl(dataUrl, options) {
    if (typeof dataUrl !== 'string' || !/^data:image\/(?:png|jpe?g|webp|bmp|gif);base64,/i.test(dataUrl)) {
      return dataUrl;
    }
    const o = Object.assign({}, DEFAULTS, options || {});
    try {
      const img = await loadImage(dataUrl);
      const w0 = img.naturalWidth || img.width;
      const h0 = img.naturalHeight || img.height;
      if (!w0 || !h0) return dataUrl;

      const longest = Math.max(w0, h0);
      let scale = Math.max(1, o.scale || 1);
      if (longest * scale > o.maxOutputSide) scale = Math.max(1, o.maxOutputSide / longest);
      // Try the upscaled version first; if it is too heavy to upload, retry without upscaling.
      const attempts = scale > 1 ? [scale, 1] : [1];
      for (const s of attempts) {
        const result = renderEnhanced(img, w0, h0, s, o);
        if (result && result.startsWith('data:image/png') && result.length <= o.maxDataUrlLength) return result;
      }
      return dataUrl;
    } catch (error) {
      if (root.console) console.warn('[image-enhancer] using original image:', error && error.message);
      return dataUrl;
    }
  }

  const api = {
    DEFAULTS,
    enabled: true,
    enhancePixels,
    enhanceDataUrl,
    _internal: { grayOf, hsvOf, closeMask, removeSmallComponents },
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (root) root.QBImageEnhancer = api;
})(typeof window !== 'undefined' ? window : globalThis);
