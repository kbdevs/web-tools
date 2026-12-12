const MIME = {
  png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif',
  bmp: 'image/bmp', ico: 'image/x-icon', tiff: 'image/tiff', pdf: 'application/pdf', svg: 'image/svg+xml',
  wav: 'audio/wav', aiff: 'audio/aiff', zip: 'application/zip', gz: 'application/gzip',
};

const INCOMPRESSIBLE = /^(jpe?g|jfif|png|webp|avif|gif|heic|heif|mp4|m4v|webm|mov|mkv|avi|mp3|m4a|aac|ogg|oga|opus|flac|pdf|zip|gz|7z|rar|br|zst)$/;
const OPAQUE_EXT = /^(jpe?g|jfif|bmp)$/;
const extOf = (name) => (name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
const lazy = (fn) => { let p; return () => (p ??= fn().catch((e) => { p = null; throw e; })); };

const codecs = lazy(() => import('./vendor/codecs.js'));
const gpu = lazy(() => import('./gpu.js?v=17'));
const pdfLib = lazy(() => import('./vendor/pdf-lib.min.mjs'));
const avifMod = lazy(async () => {
  const m = await import('./vendor/avif/avif_enc-4QLT6X4C.js');
  return m.default({ noInitialRun: true });
});

let nativeAvifOk = null;
async function canNativeAvif() {
  if (nativeAvifOk !== null) return nativeAvifOk;
  if (typeof OffscreenCanvas === 'undefined') return (nativeAvifOk = false);
  try {
    const c = new OffscreenCanvas(2, 2);
    c.getContext('2d').fillRect(0, 0, 2, 2);
    const b = await c.convertToBlob({ type: 'image/avif', quality: 0.6 });
    return (nativeAvifOk = !!(b && b.type === 'image/avif' && b.size > 0));
  } catch {
    return (nativeAvifOk = false);
  }
}

/* ---------- CRC32 + native zlib helpers (for WebGPU indexed PNG & PDF streams) ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(typeBytes, data) {
  let c = 0xffffffff;
  for (let i = 0; i < 4; i++) c = CRC_TABLE[(c ^ typeBytes[i]) & 0xff] ^ (c >>> 8);
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = new Uint8Array([type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3)]);
  const out = new Uint8Array(12 + data.length);
  const v = new DataView(out.buffer);
  v.setUint32(0, data.length, false);
  out.set(typeBytes, 4);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(typeBytes, data), false);
  return out;
}

async function zlibDeflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function zlibInflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Build a spec-compliant 8-bit indexed PNG (color type 3) from quantized palette + indices
async function buildIndexedPng(width, height, palette, indices, transparent, transparentIndex) {
  const ihdr = new Uint8Array(13);
  const iv = new DataView(ihdr.buffer);
  iv.setUint32(0, width, false);
  iv.setUint32(4, height, false);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // indexed-color (PLTE)
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;

  const plte = new Uint8Array(palette.length * 3);
  for (let i = 0; i < palette.length; i++) {
    plte[i * 3] = palette[i][0];
    plte[i * 3 + 1] = palette[i][1];
    plte[i * 3 + 2] = palette[i][2];
  }

  // Raw scanlines with filter byte 0 (None) — fast & compresses very tightly on indexed pixels
  const stride = width + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0;
    raw.set(indices.subarray(y * width, (y + 1) * width), y * stride + 1);
  }
  const idatData = await zlibDeflate(raw);

  const chunks = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('PLTE', plte),
  ];
  if (transparent && transparentIndex >= 0) {
    const trns = new Uint8Array(transparentIndex + 1);
    trns.fill(255);
    trns[transparentIndex] = 0;
    chunks.push(pngChunk('tRNS', trns));
  }
  chunks.push(pngChunk('IDAT', idatData));
  chunks.push(pngChunk('IEND', new Uint8Array(0)));
  return new Blob(chunks, { type: MIME.png });
}

/* ---------- JPEG header parser for zero-reencode JPG → PDF ---------- */

function parseJpegForPdf(bytes) {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2, orientation = 1, w = 0, h = 0, comps = 0, baseline = false;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) return null;
    while (i < bytes.length && bytes[i] === 0xff) i++;
    if (i >= bytes.length) break;
    const marker = bytes[i++];
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (i + 2 > bytes.length) break;
    const len = (bytes[i] << 8) | bytes[i + 1];
    if (len < 2 || i + len > bytes.length) break;

    if (marker === 0xe1 && len > 14 &&
        bytes[i + 2] === 0x45 && bytes[i + 3] === 0x78 && bytes[i + 4] === 0x69 && bytes[i + 5] === 0x66) {
      const tiff = i + 8;
      const le = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
      const u16 = (o) => le ? (bytes[o] | (bytes[o + 1] << 8)) : ((bytes[o] << 8) | bytes[o + 1]);
      const u32 = (o) => le
        ? ((bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16) | (bytes[o + 3] << 24)) >>> 0)
        : (((bytes[o] << 24) | (bytes[o + 1] << 16) | (bytes[o + 2] << 8) | bytes[o + 3]) >>> 0);
      if (tiff + 8 <= i + len) {
        const ifd = tiff + u32(tiff + 4);
        if (ifd + 2 <= i + len) {
          const count = u16(ifd);
          for (let k = 0; k < count; k++) {
            const entry = ifd + 2 + k * 12;
            if (entry + 12 > i + len) break;
            if (u16(entry) === 0x0112) { orientation = u16(entry + 8); break; }
          }
        }
      }
    }
    if (marker === 0xc0 && len >= 9) {
      h = (bytes[i + 3] << 8) | bytes[i + 4];
      w = (bytes[i + 5] << 8) | bytes[i + 6];
      comps = bytes[i + 7];
      baseline = true;
    }
    i += len;
  }
  return baseline && comps === 3 && orientation === 1 && w > 0 && h > 0 ? { w, h } : null;
}

/* ---------- image encoders (zero-readback + WebGPU compute) ---------- */

function drawBitmap(bmp, { flatten = false, opaque = false, w = bmp.width, h = bmp.height } = {}) {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d', { alpha: !(flatten || opaque) });
  if (flatten) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); }
  if (w === bmp.width && h === bmp.height) {
    ctx.drawImage(bmp, 0, 0);
  } else {
    ctx.imageSmoothingQuality = 'high';
    const s = Math.min(w / bmp.width, h / bmp.height), dw = bmp.width * s, dh = bmp.height * s;
    ctx.drawImage(bmp, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
  return c;
}

function pixelsOf(bmp) {
  const c = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0);
  return ctx.getImageData(0, 0, bmp.width, bmp.height);
}

function hasTransparency(u8) {
  const u32 = new Uint32Array(u8.buffer, u8.byteOffset, u8.byteLength >>> 2);
  for (let i = 0, n = u32.length; i < n; i++) {
    if ((u32[i] >>> 24) !== 255) return true;
  }
  return false;
}

function encodeBmp({ data, width: w, height: h }) {
  const pixelBytes = w * h * 4;
  const buf = new ArrayBuffer(54 + pixelBytes);
  const head = new DataView(buf, 0, 54);
  head.setUint16(0, 0x424d);
  head.setUint32(2, 54 + pixelBytes, true);
  head.setUint32(10, 54, true);
  head.setUint32(14, 40, true);
  head.setInt32(18, w, true);
  head.setInt32(22, -h, true);
  head.setUint16(26, 1, true);
  head.setUint16(28, 32, true);
  head.setUint32(34, pixelBytes, true);

  const src = new Uint32Array(data.buffer, data.byteOffset, w * h);
  const dst = new Uint8Array(buf, 54);
  const tmp = new Uint32Array(w * h);
  for (let i = 0, n = src.length; i < n; i++) {
    const p = src[i];
    tmp[i] = (p & 0xff00ff00) | ((p & 0xff) << 16) | ((p >>> 16) & 0xff);
  }
  dst.set(new Uint8Array(tmp.buffer));
  return buf;
}

function wrapPdf(jpg, w, h) {
  const pw = (w * 0.75).toFixed(2), ph = (h * 0.75).toFixed(2);
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /I Do Q`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /I 4 0 R >> >> /Contents 5 0 R >>`,
    null,
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
  ];
  const enc = new TextEncoder(), parts = [], offsets = [];
  let pos = 0;
  const push = (p) => { const b = typeof p === 'string' ? enc.encode(p) : p; parts.push(b); pos += b.length; };
  push('%PDF-1.4\n');
  objs.forEach((o, i) => {
    offsets.push(pos);
    if (o) return push(`${i + 1} 0 obj\n${o}\nendobj\n`);
    push(`${i + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`);
    push(jpg);
    push('\nendstream\nendobj\n');
  });
  const xref = pos;
  push(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`);
  push(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: MIME.pdf });
}

async function toBlob(canvas, type, quality) {
  const b = await canvas.convertToBlob({ type, quality });
  if (!b || b.type !== type) throw new Error(`This browser can’t encode ${type.split('/')[1].toUpperCase()}`);
  return b;
}

async function decodeToBitmap(file, ext) {
  if (ext === 'tiff' || ext === 'tif' || file.type === 'image/tiff') {
    const { UTIF } = await codecs();
    const buf = await file.arrayBuffer();
    const ifds = UTIF.decode(buf);
    UTIF.decodeImage(buf, ifds[0]);
    const rgba = new Uint8ClampedArray(UTIF.toRGBA8(ifds[0]));
    return { imageData: new ImageData(rgba, ifds[0].width, ifds[0].height), bitmap: null };
  }
  const bitmap = await createImageBitmap(file);
  return { bitmap, imageData: null };
}

async function quantizeImage(bitmap, imageData, ensureBitmap, ensurePixels, maxColors = 256) {
  if (bitmap || !imageData) {
    try {
      const b = await ensureBitmap();
      const gq = await (await gpu()).gpuGifQuantize(b, maxColors);
      if (gq) return { ...gq, width: b.width, height: b.height };
    } catch { /* fall back to CPU */ }
  }
  const px = ensurePixels();
  const { quantize, applyPalette } = await codecs();
  const alpha = hasTransparency(px.data);
  const qFmt = alpha ? 'rgba4444' : 'rgb444';
  const palette = quantize(px.data, maxColors, alpha ? { format: qFmt, oneBitAlpha: true } : { format: qFmt });
  const index = applyPalette(px.data, palette, qFmt);
  const transparentIndex = alpha ? palette.findIndex((p) => p[3] === 0) : -1;
  return {
    palette,
    index,
    transparent: transparentIndex >= 0,
    transparentIndex,
    width: px.width,
    height: px.height,
  };
}

async function encodeAvifData(bitmap, imageData, ensureBitmap, ensurePixels, quality = 60) {
  if (await canNativeAvif()) {
    try {
      return await toBlob(drawBitmap(await ensureBitmap()), 'image/avif', quality / 100);
    } catch { /* fall through to WASM */ }
  }
  const px = ensurePixels();
  const mod = await avifMod();
  const encoded = mod.encode(
    new Uint8Array(px.data.buffer, px.data.byteOffset, px.data.byteLength),
    px.width, px.height,
    {
      quality, qualityAlpha: -1, denoiseLevel: 0,
      tileColsLog2: 1, tileRowsLog2: 1, speed: 10,
      subsample: 1, chromaDeltaQ: false, sharpness: 0,
      tune: 0, enableSharpYUV: false, bitDepth: 8, lossless: false,
    }
  );
  if (!encoded) throw new Error('AVIF encoding failed');
  return new Blob([encoded], { type: MIME.avif });
}

async function encodeAtScale(bitmap, imageData, ensureBitmap, fmt, scale, q, opaque) {
  const b = await ensureBitmap();
  const w = Math.max(1, Math.round(b.width * scale));
  const h = Math.max(1, Math.round(b.height * scale));
  if (fmt === 'jpg') return toBlob(drawBitmap(b, { flatten: true, w, h }), 'image/jpeg', q);
  if (fmt === 'webp') return toBlob(drawBitmap(b, { w, h }), 'image/webp', q);
  if (fmt === 'avif') {
    const c = drawBitmap(b, { w, h });
    if (await canNativeAvif()) {
      try { return await toBlob(c, 'image/avif', q / 100); } catch { /* fall back to WASM */ }
    }
    const px = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h);
    const mod = await avifMod();
    const encoded = mod.encode(
      new Uint8Array(px.data.buffer, px.data.byteOffset, px.data.byteLength),
      w, h,
      {
        quality: Math.round(q), qualityAlpha: -1, denoiseLevel: 0,
        tileColsLog2: 1, tileRowsLog2: 1, speed: 10,
        subsample: 1, chromaDeltaQ: false, sharpness: 0,
        tune: 0, enableSharpYUV: false, bitDepth: 8, lossless: false,
      }
    );
    if (!encoded) throw new Error('AVIF encoding failed');
    return new Blob([encoded], { type: MIME.avif });
  }
  if (fmt === 'png') {
    if (q === 'lossless') return toBlob(drawBitmap(b, { opaque, w, h }), 'image/png');
    let srcBmp = b, own = false;
    if (scale < 1) {
      const c = drawBitmap(b, { w, h });
      srcBmp = await createImageBitmap(c);
      own = true;
    }
    try {
      const quant = await quantizeImage(srcBmp, null, async () => srcBmp, () => pixelsOf(srcBmp), q);
      return await buildIndexedPng(quant.width, quant.height, quant.palette, quant.index, quant.transparent, quant.transparentIndex);
    } finally {
      if (own) srcBmp.close();
    }
  }
  if (fmt === 'gif') {
    const { GIFEncoder } = await codecs();
    let srcBmp = b, own = false;
    if (scale < 1) {
      const c = drawBitmap(b, { w, h });
      srcBmp = await createImageBitmap(c);
      own = true;
    }
    try {
      const quant = await quantizeImage(srcBmp, null, async () => srcBmp, () => pixelsOf(srcBmp), q);
      const gif = GIFEncoder();
      gif.writeFrame(quant.index, quant.width, quant.height, {
        palette: quant.palette, transparent: quant.transparent, transparentIndex: quant.transparentIndex,
      });
      gif.finish();
      return new Blob([gif.bytes()], { type: MIME.gif });
    } finally {
      if (own) srcBmp.close();
    }
  }
  return null;
}

// Compress just under targetBytes with the highest possible quality (no further!)
async function compressImageToTarget(bitmap, imageData, ensureBitmap, fmt, ext, targetBytes) {
  const opaque = OPAQUE_EXT.test(ext);
  const sweetSpot = targetBytes * 0.92;

  if (fmt === 'jpg' || fmt === 'webp' || fmt === 'avif') {
    const isAvif = fmt === 'avif';
    let lo = isAvif ? 18 : 0.16;
    let hi = isAvif ? 92 : 0.95;
    let bestUnder = null;
    let smallest = null;

    // 1. Binary search quality at full 100% resolution (6-7 iterations max)
    const maxIter = isAvif ? 5 : 7;
    for (let step = 0; step < maxIter; step++) {
      const mid = (lo + hi) * 0.5;
      const blob = await encodeAtScale(bitmap, imageData, ensureBitmap, fmt, 1, mid, opaque);
      if (!smallest || blob.size < smallest.size) smallest = blob;
      if (blob.size <= targetBytes) {
        bestUnder = blob;
        if (blob.size >= sweetSpot) return blob; // within 8% below target — ideal!
        lo = mid;
      } else {
        hi = mid;
      }
    }
    if (bestUnder) return bestUnder;

    // 2. Full resolution couldn't fit even at low quality -> binary search scale at crisp visual quality
    const crispQ = isAvif ? 50 : 0.74;
    let sLo = 0.08, sHi = 0.95;
    for (let step = 0; step < 6; step++) {
      const sMid = (sLo + sHi) * 0.5;
      const blob = await encodeAtScale(bitmap, imageData, ensureBitmap, fmt, sMid, crispQ, opaque);
      if (!smallest || blob.size < smallest.size) smallest = blob;
      if (blob.size <= targetBytes) {
        bestUnder = blob;
        if (blob.size >= sweetSpot) return blob;
        sLo = sMid;
      } else {
        sHi = sMid;
      }
    }
    if (bestUnder) return bestUnder;

    // 3. Extreme small target fallback: small scale + low quality
    const tiny = await encodeAtScale(bitmap, imageData, ensureBitmap, fmt, 0.08, isAvif ? 18 : 0.25, opaque);
    return tiny.size < smallest.size ? tiny : smallest;
  }

  if (fmt === 'png' || fmt === 'gif') {
    let smallest = null;
    if (fmt === 'png') {
      const lossless = await encodeAtScale(bitmap, imageData, ensureBitmap, 'png', 1, 'lossless', opaque);
      if (lossless.size <= targetBytes) return lossless;
      smallest = lossless;
    }
    // Try decreasing palette colors at full resolution (stop at first fit = max quality!)
    for (const colors of [256, 128, 64, 32, 16]) {
      const blob = await encodeAtScale(bitmap, imageData, ensureBitmap, fmt, 1, colors, opaque);
      if (!smallest || blob.size < smallest.size) smallest = blob;
      if (blob.size <= targetBytes) return blob;
    }
    // Still over target -> binary search resolution scale with 256-color palette
    let sLo = 0.1, sHi = 0.92, bestUnder = null;
    for (let step = 0; step < 5; step++) {
      const sMid = (sLo + sHi) * 0.5;
      const blob = await encodeAtScale(bitmap, imageData, ensureBitmap, fmt, sMid, 256, opaque);
      if (!smallest || blob.size < smallest.size) smallest = blob;
      if (blob.size <= targetBytes) {
        bestUnder = blob;
        if (blob.size >= sweetSpot) return blob;
        sLo = sMid;
      } else {
        sHi = sMid;
      }
    }
    if (bestUnder) return bestUnder;
    const tiny = await encodeAtScale(bitmap, imageData, ensureBitmap, fmt, 0.1, 32, opaque);
    return tiny.size < smallest.size ? tiny : smallest;
  }
  return null;
}

async function convertImage({ file, ext, fmt, bitmap: passedBitmap, imageData: passedData, compress = false, strength = 'balanced', targetBytes = 0 }) {
  // Zero-reencode fast path: upright baseline JPG → PDF (< 1 ms!)
  if (!compress && fmt === 'pdf' && file && (ext === 'jpg' || ext === 'jpeg' || file.type === 'image/jpeg')) {
    const raw = new Uint8Array(await file.arrayBuffer());
    const info = parseJpegForPdf(raw);
    if (info) return wrapPdf(raw, info.w, info.h);
  }

  let bitmap = passedBitmap || null;
  let imageData = passedData || null;
  let ownBitmap = false;

  if (!bitmap && !imageData) {
    const dec = await decodeToBitmap(file, ext);
    bitmap = dec.bitmap;
    imageData = dec.imageData;
    ownBitmap = !!bitmap;
  }

  try {
    const ensureBitmap = async () => {
      if (!bitmap) { bitmap = await createImageBitmap(imageData); ownBitmap = true; }
      return bitmap;
    };
    const ensurePixels = () => {
      if (!imageData) imageData = pixelsOf(bitmap);
      return imageData;
    };

    if (compress && targetBytes > 0) {
      const targeted = await compressImageToTarget(bitmap, imageData, ensureBitmap, fmt, ext, targetBytes);
      if (targeted) return targeted;
    }

    const jpgQ = compress ? { light: 0.84, balanced: 0.70, max: 0.50 }[strength] : 0.86;
    const webpQ = compress ? { light: 0.82, balanced: 0.68, max: 0.46 }[strength] : 0.84;
    const avifQ = compress ? { light: 68, balanced: 52, max: 36 }[strength] : 60;

    switch (fmt) {
      case 'png': {
        if (compress) {
          // TinyPNG-style WebGPU quantized 8-bit indexed PNG (with lossless check for Light mode)
          const colors = { light: 256, balanced: 256, max: 128 }[strength] || 256;
          if (strength === 'light') {
            const lossless = await toBlob(drawBitmap(await ensureBitmap(), { opaque: OPAQUE_EXT.test(ext) }), 'image/png');
            if (file && lossless.size < file.size * 0.88) return lossless;
          }
          const q = await quantizeImage(bitmap, imageData, ensureBitmap, ensurePixels, colors);
          return await buildIndexedPng(q.width, q.height, q.palette, q.index, q.transparent, q.transparentIndex);
        }
        return await toBlob(drawBitmap(await ensureBitmap(), { opaque: OPAQUE_EXT.test(ext) }), 'image/png');
      }
      case 'jpg': return await toBlob(drawBitmap(await ensureBitmap(), { flatten: true }), 'image/jpeg', jpgQ);
      case 'webp': return await toBlob(drawBitmap(await ensureBitmap()), 'image/webp', webpQ);
      case 'avif': return await encodeAvifData(bitmap, imageData, ensureBitmap, ensurePixels, avifQ);
      case 'gif': {
        const { GIFEncoder } = await codecs();
        const maxColors = compress ? ({ light: 256, balanced: 128, max: 64 }[strength] || 128) : 256;
        const q = await quantizeImage(bitmap, imageData, ensureBitmap, ensurePixels, maxColors);
        const gif = GIFEncoder();
        gif.writeFrame(q.index, q.width, q.height, {
          palette: q.palette,
          transparent: q.transparent,
          transparentIndex: q.transparentIndex,
        });
        gif.finish();
        return new Blob([gif.bytes()], { type: MIME.gif });
      }
      case 'bmp': {
        if (bitmap || !imageData) {
          try {
            const b = await ensureBitmap();
            const buf = await (await gpu()).gpuEncodeBmp(b);
            if (buf) return new Blob([buf], { type: MIME.bmp });
          } catch { /* fall back to CPU */ }
        }
        const px = ensurePixels();
        return new Blob([encodeBmp(px)], { type: MIME.bmp });
      }
      case 'ico': {
        const b = await ensureBitmap();
        const side = Math.min(256, Math.max(b.width, b.height));
        const png = new Uint8Array(await (await toBlob(drawBitmap(b, { w: side, h: side }), 'image/png')).arrayBuffer());
        const head = new DataView(new ArrayBuffer(22));
        head.setUint16(2, 1, true); head.setUint16(4, 1, true);
        head.setUint8(6, side % 256); head.setUint8(7, side % 256);
        head.setUint16(10, 1, true); head.setUint16(12, 32, true);
        head.setUint32(14, png.length, true); head.setUint32(18, 22, true);
        return new Blob([head, png], { type: MIME.ico });
      }
      case 'tiff': {
        const px = ensurePixels();
        const { UTIF } = await codecs();
        return new Blob([UTIF.encodeImage(px.data, px.width, px.height)], { type: MIME.tiff });
      }
      case 'pdf': {
        const b = await ensureBitmap();
        const jpg = new Uint8Array(await (await toBlob(drawBitmap(b, { flatten: true }), 'image/jpeg', 0.9)).arrayBuffer());
        return wrapPdf(jpg, b.width, b.height);
      }
    }
    throw new Error(`Can’t make ${fmt.toUpperCase()} from an image`);
  } finally {
    if (ownBitmap && bitmap) bitmap.close();
  }
}

/* ---------- PDF compressor (vector-preserving image stream recompression + object streams) ---------- */

async function compressPdfPass(origBytes, cfg) {
  const { PDFDocument, PDFName, PDFNumber, PDFRawStream } = await pdfLib();
  const doc = await PDFDocument.load(origBytes, { ignoreEncryption: true, updateMetadata: false });

  const N_SUBTYPE = PDFName.of('Subtype');
  const N_IMAGE = PDFName.of('Image');
  const N_FILTER = PDFName.of('Filter');
  const N_DCT = PDFName.of('DCTDecode');
  const N_FLATE = PDFName.of('FlateDecode');
  const N_WIDTH = PDFName.of('Width');
  const N_HEIGHT = PDFName.of('Height');
  const N_LENGTH = PDFName.of('Length');
  const N_CS = PDFName.of('ColorSpace');
  const N_RGB = PDFName.of('DeviceRGB');
  const N_BPC = PDFName.of('BitsPerComponent');
  const N_SMASK = PDFName.of('SMask');
  const N_MASK = PDFName.of('Mask');
  const N_DECODE_PARMS = PDFName.of('DecodeParms');

  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const dict = obj.dict;
    if (dict.get(N_SUBTYPE) !== N_IMAGE) continue;

    const filter = dict.get(N_FILTER);
    const curBytes = obj.contents;
    if (!curBytes || curBytes.length < 4096) continue;

    try {
      if (filter === N_DCT) {
        const bmp = await createImageBitmap(new Blob([curBytes], { type: 'image/jpeg' }));
        try {
          const scale = Math.min(1, cfg.maxDim / Math.max(bmp.width, bmp.height));
          const nw = Math.max(1, Math.round(bmp.width * scale));
          const nh = Math.max(1, Math.round(bmp.height * scale));
          const c = drawBitmap(bmp, { flatten: true, w: nw, h: nh });
          const outBlob = await toBlob(c, 'image/jpeg', cfg.quality);
          if (outBlob.size < curBytes.length * 0.96) {
            obj.contents = new Uint8Array(await outBlob.arrayBuffer());
            dict.set(N_WIDTH, PDFNumber.of(nw));
            dict.set(N_HEIGHT, PDFNumber.of(nh));
            dict.set(N_LENGTH, PDFNumber.of(obj.contents.length));
          }
        } finally {
          bmp.close();
        }
      } else if ((!filter || filter === N_FLATE) &&
                 dict.get(N_CS) === N_RGB &&
                 dict.get(N_BPC)?.asNumber?.() === 8 &&
                 !dict.get(N_SMASK) && !dict.get(N_MASK) && !dict.get(N_DECODE_PARMS)) {
        const w = dict.get(N_WIDTH)?.asNumber?.() || 0;
        const h = dict.get(N_HEIGHT)?.asNumber?.() || 0;
        if (w < 32 || h < 32 || w * h > 25_000_000) continue;
        const rgb = filter === N_FLATE ? await zlibInflate(curBytes) : curBytes;
        if (rgb.length !== w * h * 3) continue;
        const rgba = new Uint8ClampedArray(w * h * 4);
        for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
          rgba[j] = rgb[i]; rgba[j + 1] = rgb[i + 1]; rgba[j + 2] = rgb[i + 2]; rgba[j + 3] = 255;
        }
        const scale = Math.min(1, cfg.maxDim / Math.max(w, h));
        const nw = Math.max(1, Math.round(w * scale));
        const nh = Math.max(1, Math.round(h * scale));
        const srcC = new OffscreenCanvas(w, h);
        srcC.getContext('2d', { alpha: false }).putImageData(new ImageData(rgba, w, h), 0, 0);
        const dstC = new OffscreenCanvas(nw, nh);
        const ctx = dstC.getContext('2d', { alpha: false });
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(srcC, 0, 0, nw, nh);
        const outBlob = await toBlob(dstC, 'image/jpeg', cfg.quality);
        if (outBlob.size < curBytes.length * 0.92) {
          obj.contents = new Uint8Array(await outBlob.arrayBuffer());
          dict.set(N_FILTER, N_DCT);
          dict.set(N_WIDTH, PDFNumber.of(nw));
          dict.set(N_HEIGHT, PDFNumber.of(nh));
          dict.set(N_LENGTH, PDFNumber.of(obj.contents.length));
        }
      }
    } catch { /* skip any exotic image stream cleanly */ }
  }

  return doc.save({ useObjectStreams: true, addDefaultPage: false });
}

async function compressPdf({ file, strength = 'balanced', targetBytes = 0 }) {
  const origBytes = new Uint8Array(await file.arrayBuffer());

  if (targetBytes > 0) {
    // Progressive highest-quality-first ladder — stop as soon as we fit under targetBytes!
    const ladder = [
      { maxDim: 2600, quality: 0.88 },
      { maxDim: 2000, quality: 0.76 },
      { maxDim: 1600, quality: 0.62 },
      { maxDim: 1200, quality: 0.46 },
      { maxDim: 900, quality: 0.32 },
      { maxDim: 650, quality: 0.22 },
    ];
    let best = origBytes;
    for (const step of ladder) {
      const out = await compressPdfPass(origBytes, step);
      if (out.byteLength < best.byteLength) best = out;
      if (out.byteLength <= targetBytes) return new Blob([out], { type: MIME.pdf });
    }
    return new Blob([best], { type: MIME.pdf });
  }

  const cfg = {
    light: { maxDim: 2400, quality: 0.82 },
    balanced: { maxDim: 1600, quality: 0.68 },
    max: { maxDim: 1200, quality: 0.48 },
  }[strength] || { maxDim: 1600, quality: 0.68 };

  const outBytes = await compressPdfPass(origBytes, cfg);
  if (outBytes.byteLength >= origBytes.byteLength) {
    return new Blob([origBytes], { type: MIME.pdf });
  }
  return new Blob([outBytes], { type: MIME.pdf });
}

/* ---------- SVG compressor ---------- */

async function compressSvg({ file, strength = 'balanced' }) {
  const orig = await file.text();
  let s = orig
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<metadata[\s\S]*?<\/metadata>/gi, '')
    .replace(/\s+(?:xmlns:)?(?:inkscape|sodipodi|sketch|illustrator):[a-zA-Z0-9_-]+="[^"]*"/g, '')
    .replace(/>\s+</g, '><')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (strength !== 'light') {
    const digits = strength === 'max' ? 1 : 2;
    s = s.replace(/(\d+\.\d{3,})/g, (m) => Number(m).toFixed(digits).replace(/\.?0+$/, ''));
  }
  const blob = new Blob([s], { type: MIME.svg });
  return blob.size < file.size ? blob : file;
}

/* ---------- native PCM audio encoders (WAV / AIFF) ---------- */

function writeStr(v, off, s) {
  for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i));
}

function encodeWav({ channels, sampleRate, length }) {
  const numCh = channels.length;
  const dataLen = length * numCh * 2;
  const buf = new ArrayBuffer(44 + dataLen);
  const v = new DataView(buf);
  writeStr(v, 0, 'RIFF');
  v.setUint32(4, 36 + dataLen, true);
  writeStr(v, 8, 'WAVE');
  writeStr(v, 12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, numCh, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * numCh * 2, true);
  v.setUint16(32, numCh * 2, true);
  v.setUint16(34, 16, true);
  writeStr(v, 36, 'data');
  v.setUint32(40, dataLen, true);

  const out = new Int16Array(buf, 44);
  if (numCh === 1) {
    const ch = channels[0];
    for (let i = 0; i < length; i++) {
      const s = ch[i];
      out[i] = s <= -1 ? -32768 : s >= 1 ? 32767 : (s * 32767) | 0;
    }
  } else {
    for (let c = 0; c < numCh; c++) {
      const ch = channels[c];
      for (let i = 0, o = c; i < length; i++, o += numCh) {
        const s = ch[i];
        out[o] = s <= -1 ? -32768 : s >= 1 ? 32767 : (s * 32767) | 0;
      }
    }
  }
  return new Blob([buf], { type: MIME.wav });
}

function writeExtended80(v, off, rate) {
  let exp = 16383 + 31;
  let m = rate >>> 0;
  while (m && !(m & 0x80000000)) { m <<= 1; exp--; }
  v.setUint16(off, exp, false);
  v.setUint32(off + 2, m >>> 0, false);
  v.setUint32(off + 6, 0, false);
}

function encodeAiff({ channels, sampleRate, length }) {
  const numCh = channels.length;
  const soundBytes = length * numCh * 2;
  const formSize = 4 + 26 + 16 + soundBytes;
  const buf = new ArrayBuffer(8 + formSize);
  const v = new DataView(buf);
  writeStr(v, 0, 'FORM');
  v.setUint32(4, formSize, false);
  writeStr(v, 8, 'AIFF');
  writeStr(v, 12, 'COMM');
  v.setUint32(16, 18, false);
  v.setUint16(20, numCh, false);
  v.setUint32(22, length, false);
  v.setUint16(26, 16, false);
  writeExtended80(v, 28, Math.round(sampleRate));
  writeStr(v, 38, 'SSND');
  v.setUint32(42, 8 + soundBytes, false);
  v.setUint32(46, 0, false);
  v.setUint32(50, 0, false);

  const bytes = new Uint8Array(buf, 54);
  let o = 0;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = channels[c][i];
      const n = s <= -1 ? -32768 : s >= 1 ? 32767 : (s * 32767) | 0;
      bytes[o++] = (n >> 8) & 0xff;
      bytes[o++] = n & 0xff;
    }
  }
  return new Blob([buf], { type: MIME.aiff });
}

/* ---------- archive encoders ---------- */

async function encodeZip({ file, level: forcedLevel }) {
  const { zipSync } = await codecs();
  const data = new Uint8Array(await file.arrayBuffer());
  const level = forcedLevel ?? (INCOMPRESSIBLE.test(extOf(file.name)) ? 0 : 6);
  return new Blob([zipSync({ [file.name]: [data, { level }] })], { type: MIME.zip });
}

async function encodeZipBatch({ entries }) {
  const { zipSync } = await codecs();
  const files = {};
  for (const { name, blob } of entries) {
    files[name] = [new Uint8Array(await blob.arrayBuffer()), { level: 0 }];
  }
  return new Blob([zipSync(files)], { type: MIME.zip });
}

/* ---------- message dispatcher ---------- */

self.onmessage = async ({ data: { id, task, payload } }) => {
  try {
    let result;
    if (task === 'image') result = await convertImage(payload);
    else if (task === 'pdf') result = await compressPdf(payload);
    else if (task === 'svg') result = await compressSvg(payload);
    else if (task === 'zip') result = await encodeZip(payload);
    else if (task === 'zipBatch') result = await encodeZipBatch(payload);
    else if (task === 'wav') result = encodeWav(payload);
    else if (task === 'aiff') result = encodeAiff(payload);
    else throw new Error(`Unknown worker task: ${task}`);
    self.postMessage({ id, ok: true, result });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
