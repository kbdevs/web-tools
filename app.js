const $ = (id) => document.getElementById(id);
const stage = $('stage'), work = $('work'), list = $('list'), input = $('file');
const menu = $('menu'), go = $('go'), all = $('all'), clear = $('clear'), stats = $('stats');
const compressOpts = $('compress-opts'), strengthEl = $('strength');
const limitBox = $('limit'), maxSizeInput = $('max-size'), maxUnitBtn = $('max-unit');

/* ---------- formats ---------- */

const GROUPS = {
  Image: ['png', 'jpg', 'webp', 'avif', 'gif', 'bmp', 'ico', 'tiff', 'pdf'],
  Video: ['mp4', 'webm', 'mov', 'mkv', 'avi', 'gif'],
  Audio: ['mp3', 'wav', 'm4a', 'ogg', 'flac', 'opus', 'aiff'],
  Archive: ['zip', 'gz'],
};
const MIME = {
  png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', avif: 'image/avif', gif: 'image/gif',
  bmp: 'image/bmp', ico: 'image/x-icon', tiff: 'image/tiff', pdf: 'application/pdf', svg: 'image/svg+xml',
  mp4: 'video/mp4', webm: 'video/webm', mov: 'video/quicktime', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac', opus: 'audio/opus', aiff: 'audio/aiff',
  zip: 'application/zip', gz: 'application/gzip',
};
const IMAGE_EXT = /^(png|jpe?g|jfif|webp|avif|gif|bmp|ico|svg|tiff?|heic|heif)$/;
const VIDEO_EXT = /^(mp4|m4v|webm|mov|mkv|avi|wmv|flv|mpe?g|3gp|ts|mts|ogv)$/;
const AUDIO_EXT = /^(mp3|wav|m4a|aac|ogg|oga|flac|opus|aiff?|wma|amr)$/;
const FAST_SPEC_TARGETS = new Set(['png', 'jpg', 'webp', 'bmp', 'ico', 'pdf', 'gif', 'tiff', 'svg', 'gz', 'zip']);
const MAX_SPEC_BYTES = 30 * 1024 * 1024;
const MAX_NATIVE_AUDIO_BYTES = 150 * 1024 * 1024;

const extOf = (name) => (name.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
const baseOf = (name) => name.replace(/\.[^.]+$/, '');
const label = (f) => f.toUpperCase();
const norm = (e) => ({ jpeg: 'jpg', jfif: 'jpg', tif: 'tiff', aif: 'aiff', oga: 'ogg', m4v: 'mp4' }[e] || e);

function kindOf(file) {
  const e = extOf(file.name), t = file.type;
  if (t === 'application/pdf' || e === 'pdf') return 'pdf';
  if (t.startsWith('image/') || IMAGE_EXT.test(e)) return 'image';
  if (t.startsWith('video/') || VIDEO_EXT.test(e)) return 'video';
  if (t.startsWith('audio/') || AUDIO_EXT.test(e)) return 'audio';
  return 'other';
}

function groupsFor(kind) {
  if (kind === 'image') return { Image: GROUPS.Image, Archive: GROUPS.Archive };
  if (kind === 'video') return { Video: GROUPS.Video, Audio: GROUPS.Audio, Archive: GROUPS.Archive };
  if (kind === 'audio') return { Audio: GROUPS.Audio, Archive: GROUPS.Archive };
  return { Archive: GROUPS.Archive };
}
const optionsFor = (kind) => [...new Set(Object.values(groupsFor(kind)).flat())];

function defaultFor(kind, ext) {
  if (kind === 'image') return { heic: 'jpg', heif: 'jpg', webp: 'png', svg: 'png' }[ext] || 'webp';
  if (kind === 'video') return ext === 'mp4' ? 'webm' : 'mp4';
  if (kind === 'audio') return ext === 'mp3' ? 'wav' : 'mp3';
  return 'zip';
}

function compressTargetFor(item) {
  const e = item.ext;
  if (item.kind === 'pdf') return 'pdf';
  if (item.kind === 'image') {
    if (e === 'svg') return 'svg';
    if (e === 'jpg' || e === 'png' || e === 'webp' || e === 'avif' || e === 'gif') return e;
    if (e === 'heic' || e === 'heif') return 'jpg';
    return 'webp';
  }
  if (item.kind === 'video') {
    if (['mp4', 'mov', 'mkv', 'webm', 'avi'].includes(e)) return e;
    return 'mp4';
  }
  if (item.kind === 'audio') {
    if (['mp3', 'm4a', 'ogg', 'opus', 'flac'].includes(e)) return e;
    return 'm4a';
  }
  return 'zip';
}

/* ---------- mode, strength & target max size state ---------- */

let mode = location.hash === '#compress' || new URLSearchParams(location.search).get('mode') === 'compress' ? 'compress' : 'convert';
let strength = 'balanced';
let maxUnit = 'MB';
let targetBytes = 0;
const effectiveTarget = (item) => mode === 'compress' ? compressTargetFor(item) : item.target;

function parseTargetBytes() {
  const raw = maxSizeInput.value.trim().replace(/,/g, '.');
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(1024, Math.round(n * (maxUnit === 'MB' ? 1048576 : 1024)));
}

function targetLabel() {
  if (!targetBytes) return '';
  const val = maxSizeInput.value.trim();
  return `${val} ${maxUnit}`;
}

/* ---------- helpers ---------- */

const size = (b) => b < 1024 ? `${b} B` : b < 1048576 ? `${(b / 1024).toFixed(1)} KB` : b < 1073741824 ? `${(b / 1048576).toFixed(1)} MB` : `${(b / 1073741824).toFixed(2)} GB`;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
const lazy = (fn) => { let p; return () => (p ??= fn().catch((e) => { p = null; throw e; })); };

function save(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

function probeMediaDuration(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const el = document.createElement(file.type.startsWith('audio/') ? 'audio' : 'video');
    el.preload = 'metadata';
    const done = (d) => { URL.revokeObjectURL(url); resolve(Number.isFinite(d) && d > 0 ? d : 0); };
    el.onloadedmetadata = () => done(el.duration);
    el.onerror = () => done(0);
    el.src = url;
  });
}

/* ---------- priority Web Worker pool (parallel across cores) ---------- */

const POOL_SIZE = Math.max(2, Math.min(navigator.hardwareConcurrency || 4, 6));
const WORKER_URL = new URL('./worker.js?v=18', import.meta.url);
const pool = [];
const jobQueue = [];
let nextJobId = 1;

function spawnWorker() {
  const w = new Worker(WORKER_URL, { type: 'module' });
  const slot = { w, busy: false, pending: new Map() };
  w.onmessage = ({ data: { id, ok, result, error } }) => {
    const p = slot.pending.get(id);
    slot.pending.delete(id);
    slot.busy = false;
    drainPool();
    if (p) ok ? p.resolve(result) : p.reject(new Error(error || 'Worker failed'));
  };
  w.onerror = (e) => {
    for (const p of slot.pending.values()) p.reject(new Error(e.message || 'Worker error'));
    slot.pending.clear();
    const idx = pool.indexOf(slot);
    if (idx >= 0) pool.splice(idx, 1);
    drainPool();
  };
  pool.push(slot);
  return slot;
}

function drainPool() {
  if (!jobQueue.length) return;
  let slot = pool.find((s) => !s.busy);
  if (!slot && pool.length < POOL_SIZE) slot = spawnWorker();
  if (!slot) return;
  const job = jobQueue.shift();
  slot.busy = true;
  slot.pending.set(job.id, job);
  slot.w.postMessage({ id: job.id, task: job.task, payload: job.payload }, job.transfer);
}

function runWorker(task, payload, transfer = [], priority = 0) {
  return new Promise((resolve, reject) => {
    const job = { id: nextJobId++, task, payload, transfer, priority, resolve, reject };
    if (priority === 0) {
      const idx = jobQueue.findIndex((j) => j.priority > 0);
      if (idx >= 0) jobQueue.splice(idx, 0, job);
      else jobQueue.push(job);
    } else {
      jobQueue.push(job);
    }
    drainPool();
  });
}

/* ---------- image pipeline (zero-readback + WebGPU compute worker) ---------- */

const heic = lazy(() => import('./vendor/heic.js').then((m) => m.default));

async function decodeSvgBitmap(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || 1024, h = img.naturalHeight || 1024;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return await createImageBitmap(c);
  } catch {
    throw new Error('This browser can’t read this SVG');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function convertImageFast(item, fmt, isCompress, str, maxBytes, priority = 0) {
  const ext = item.ext;
  if (isCompress && fmt === 'svg' && (ext === 'svg' || item.file.type === 'image/svg+xml')) {
    return runWorker('svg', { file: item.file, strength: maxBytes ? 'max' : str }, [], priority);
  }
  if (ext === 'svg' || item.file.type === 'image/svg+xml') {
    const bitmap = await decodeSvgBitmap(item.file);
    return runWorker('image', { ext, fmt, bitmap, compress: isCompress, strength: str, targetBytes: maxBytes }, [bitmap], priority);
  }
  if (ext === 'heic' || ext === 'heif' || /hei[cf]/.test(item.file.type)) {
    if (item._heicPng) {
      return runWorker('image', { file: item._heicPng, ext: 'png', fmt, compress: isCompress, strength: str, targetBytes: maxBytes }, [], priority);
    }
    try {
      return await runWorker('image', { file: item.file, ext, fmt, compress: isCompress, strength: str, targetBytes: maxBytes }, [], priority);
    } catch {
      const out = await (await heic())({ blob: item.file, toType: 'image/png' });
      item._heicPng = Array.isArray(out) ? out[0] : out;
      return runWorker('image', { file: item._heicPng, ext: 'png', fmt, compress: isCompress, strength: str, targetBytes: maxBytes }, [], priority);
    }
  }
  return runWorker('image', { file: item.file, ext, fmt, compress: isCompress, strength: str, targetBytes: maxBytes }, [], priority);
}

/* ---------- native browser AudioContext fast path (WAV / AIFF, 0 MB download) ---------- */

let sharedAudioCtx = null;
function getAudioCtx() {
  if (!sharedAudioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    sharedAudioCtx = new Ctx();
  }
  return sharedAudioCtx;
}

async function tryNativeAudio(item, fmt, priority = 0) {
  if (fmt !== 'wav' && fmt !== 'aiff') return null;
  if (item.file.size > MAX_NATIVE_AUDIO_BYTES) return null;
  const ctx = getAudioCtx();
  if (!ctx) return null;
  try {
    const buf = await item.file.arrayBuffer();
    const audio = await ctx.decodeAudioData(buf);
    const channels = [];
    const transfer = [];
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const ch = new Float32Array(audio.getChannelData(c));
      channels.push(ch);
      transfer.push(ch.buffer);
    }
    return await runWorker(fmt, { channels, sampleRate: audio.sampleRate, length: audio.length }, transfer, priority);
  } catch {
    return null;
  }
}

/* ---------- hardware GPU WebCodecs pipeline (Mediabunny — VideoToolbox / NVENC / VAAPI) ---------- */

const mediabunny = lazy(() => import('./vendor/mediabunny.min.mjs'));
const WEBCODECS_OUT = new Set(['mp4', 'mov', 'mkv', 'webm', 'm4a', 'ogg', 'opus', 'wav', 'flac']);
const WEBCODECS_IN = new Set(['mp4', 'm4v', 'mov', 'mkv', 'webm', 'mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac', 'm4a', 'ts', 'mts']);
const VIDEO_OUT = new Set(['mp4', 'mov', 'mkv', 'webm']);

function mediabunnyFormat(mb, fmt) {
  switch (fmt) {
    case 'mp4': return new mb.Mp4OutputFormat({ fastStart: 'in-memory' });
    case 'mov': return new mb.MovOutputFormat({ fastStart: 'in-memory' });
    case 'mkv': return new mb.MkvOutputFormat();
    case 'webm': return new mb.WebMOutputFormat();
    case 'm4a': return new mb.Mp4OutputFormat({ fastStart: 'in-memory' });
    case 'ogg':
    case 'opus': return new mb.OggOutputFormat();
    case 'wav': return new mb.WavOutputFormat();
    case 'flac': return new mb.FlacOutputFormat();
    default: return null;
  }
}

async function tryWebCodecs(item, fmt, isCompress, str, maxBytes, onProgress) {
  if (!WEBCODECS_OUT.has(fmt) || !WEBCODECS_IN.has(extOf(item.file.name))) return null;
  if (typeof VideoEncoder === 'undefined' && typeof AudioEncoder === 'undefined') return null;

  const mb = await mediabunny();
  const input = new mb.Input({
    source: new mb.BlobSource(item.file),
    formats: mb.ALL_FORMATS,
  });

  try {
    const [vTracks, aTracks] = await Promise.all([input.getVideoTracks(), input.getAudioTracks()]);
    const isVideoOut = VIDEO_OUT.has(fmt);
    if (isVideoOut && !vTracks.length && !aTracks.length) return null;
    if (!isVideoOut && !aTracks.length) return null;

    const compress = isCompress || item.ext === fmt;
    const vCodec = vTracks[0]?.codec || null;
    const aCodec = aTracks[0]?.codec || null;

    const mp4Like = fmt === 'mp4' || fmt === 'mov';
    const vCompat = !vTracks.length || (
      mp4Like ? (vCodec === 'avc' || vCodec === 'hevc') :
      fmt === 'webm' ? (vCodec === 'vp9' || vCodec === 'vp8' || vCodec === 'av1') :
      true
    );
    const aCompat = !aTracks.length || (
      (mp4Like || fmt === 'm4a') ? (aCodec === 'aac' || aCodec === 'mp3') :
      fmt === 'webm' ? (aCodec === 'opus' || aCodec === 'vorbis') :
      (fmt === 'opus' || fmt === 'ogg') ? (aCodec === 'opus' || (fmt === 'ogg' && aCodec === 'vorbis')) :
      fmt === 'mkv' ? true :
      false
    );
    const canCopyVideo = !compress && isVideoOut && vCompat;
    const canCopyAudio = !compress && aCompat;

    const qualityMap = { light: mb.QUALITY_HIGH, balanced: mb.QUALITY_MEDIUM, max: mb.QUALITY_LOW };
    const srcHeight = vTracks[0] ? (vTracks[0].displayHeight || vTracks[0].codedHeight || 0) : 0;

    // Exact bitrate targeting when user sets an "Under X MB/KB" limit
    let targetVideoBps = 0;
    let targetAudioBps = 0;
    const useTarget = compress && maxBytes > 0;
    if (useTarget) {
      const dur = await input.computeDuration().catch(() => 0);
      if (dur > 0) {
        const totalBps = Math.floor((maxBytes * 0.93 * 8) / dur);
        if (isVideoOut) {
          targetAudioBps = aTracks.length ? Math.max(32000, Math.min(128000, Math.floor(totalBps * 0.18))) : 0;
          targetVideoBps = Math.max(80000, totalBps - targetAudioBps);
        } else {
          targetAudioBps = Math.max(24000, Math.min(256000, totalBps));
        }
      }
    }

    const hwModes = (isVideoOut && !canCopyVideo) ? ['prefer-hardware', 'no-preference'] : ['no-preference'];

    const executePass = async (vBps, aBps, progOffset, progSpan) => {
      let maxHeightOpt = {};
      if (isVideoOut && vTracks.length) {
        if (vBps > 0) {
          if (vBps < 450_000 && srcHeight > 480) maxHeightOpt = { height: 480 };
          else if (vBps < 1_200_000 && srcHeight > 720) maxHeightOpt = { height: 720 };
        } else if (compress && str === 'max' && srcHeight > 720) {
          maxHeightOpt = { height: 720 };
        }
      }

      for (const hw of hwModes) {
        try {
          const target = new mb.BufferTarget();
          const format = mediabunnyFormat(mb, fmt);
          if (!format) return null;
          const output = new mb.Output({ format, target });

          const opts = { input, output };
          if (compress) opts.copy = false;

          if (isVideoOut) {
            if (!canCopyVideo && vTracks.length) {
              opts.video = {
                ...(vBps > 0 ? { bitrate: vBps } : { quality: compress ? (qualityMap[str] || mb.QUALITY_MEDIUM) : mb.QUALITY_MEDIUM }),
                hardwareAcceleration: hw,
                ...maxHeightOpt,
                ...(mp4Like ? { codec: 'avc' } : {}),
                ...(compress ? { forceTranscode: true } : {}),
              };
            }
            if (!canCopyAudio && aTracks.length) {
              opts.audio = {
                bitrate: aBps || (compress ? ({ light: 192000, balanced: 128000, max: 64000 }[str] || 128000) : 160000),
                ...(mp4Like ? { codec: 'aac' } : fmt === 'webm' ? { codec: 'opus' } : {}),
                ...(compress ? { forceTranscode: true } : {}),
              };
            }
          } else {
            opts.video = { discard: true };
            if (!canCopyAudio) {
              const rate = aBps || (compress ? ({ light: 192000, balanced: 128000, max: 64000 }[str] || 128000) : 160000);
              if (fmt === 'opus') opts.audio = { codec: 'opus', bitrate: rate, ...(compress ? { forceTranscode: true } : {}) };
              else if (fmt === 'm4a') opts.audio = { codec: 'aac', bitrate: rate, ...(compress ? { forceTranscode: true } : {}) };
              else if (fmt === 'ogg') opts.audio = { codec: 'opus', bitrate: rate, ...(compress ? { forceTranscode: true } : {}) };
              else if (compress) opts.audio = { forceTranscode: true };
            }
          }

          const conv = await mb.Conversion.init(opts);
          const gotVideo = !isVideoOut || !vTracks.length || conv.utilizedTracks.some((t) => t.type === 'video');
          const gotAudio = !aTracks.length || conv.utilizedTracks.some((t) => t.type === 'audio');
          if (!conv.isValid || !gotVideo || !gotAudio) continue;

          onProgress?.(progOffset);
          conv.onProgress = (p) => { if (Number.isFinite(p)) onProgress?.(progOffset + p * progSpan); };
          await conv.execute();
          if (target.buffer && target.buffer.byteLength > 0) {
            return new Blob([target.buffer], { type: MIME[fmt] });
          }
        } catch {
          continue;
        }
      }
      return null;
    };

    const first = await executePass(targetVideoBps, targetAudioBps, 0, useTarget ? 0.65 : 1);
    if (!first) return null;

    // If hardware VBR overshot targetBytes, run one scaled correction pass to tuck cleanly underneath
    if (useTarget && first.size > maxBytes && (targetVideoBps > 0 || targetAudioBps > 0)) {
      const ratio = (maxBytes / first.size) * 0.88;
      const nextV = targetVideoBps > 0 ? Math.max(60000, Math.floor(targetVideoBps * ratio)) : 0;
      const nextA = targetAudioBps > 0 ? Math.max(24000, Math.floor(targetAudioBps * (isVideoOut ? Math.min(1, ratio + 0.1) : ratio))) : 0;
      const second = await executePass(nextV, nextA, 0.65, 0.35);
      if (second && second.size < first.size) return second;
    }
    return first;
  } catch {
    return null;
  } finally {
    input.dispose();
  }
}

/* ---------- media pipeline (ffmpeg.wasm MT + Cache API + WORKERFS + remux) ---------- */

const CORE_ST = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';
const CORE_MT = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core-mt@0.12.10/dist/esm';
const CACHE_NAME = 'convert-ffmpeg-v1';
let ffLog = '';
let ffMt = false;

async function cachedBlobUrl(url, type) {
  let buf;
  try {
    if ('caches' in window) {
      const cache = await caches.open(CACHE_NAME);
      let res = await cache.match(url);
      if (!res) {
        res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await cache.put(url, res.clone());
      }
      buf = await res.arrayBuffer();
    }
  } catch { /* fall through to direct fetch */ }
  if (!buf) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    buf = await res.arrayBuffer();
  }
  return URL.createObjectURL(new Blob([buf], { type }));
}

const ffmpeg = lazy(async () => {
  const { FFmpeg } = await import('./vendor/ffmpeg/index.js');
  const canMt = typeof SharedArrayBuffer !== 'undefined' && self.crossOriginIsolated;

  async function boot(mt) {
    const base = mt ? CORE_MT : CORE_ST;
    const ff = new FFmpeg();
    ff.on('log', ({ message }) => { ffLog = message; });
    const urls = await Promise.all([
      cachedBlobUrl(`${base}/ffmpeg-core.js`, 'text/javascript'),
      cachedBlobUrl(`${base}/ffmpeg-core.wasm`, 'application/wasm'),
      mt ? cachedBlobUrl(`${base}/ffmpeg-core.worker.js`, 'text/javascript') : Promise.resolve(null),
    ]);
    const cfg = { coreURL: urls[0], wasmURL: urls[1] };
    if (urls[2]) cfg.workerURL = urls[2];
    await ff.load(cfg);
    ffMt = mt;
    return ff;
  }

  if (canMt) {
    try { return await boot(true); } catch { /* fall back to single-threaded core */ }
  }
  return boot(false);
});

let ffPrewarmed = false;
function prewarmFfmpeg() {
  if (ffPrewarmed) return;
  ffPrewarmed = true;
  ffmpeg().catch(() => { ffPrewarmed = false; });
}

const VIDEO_REMUX = {
  mp4: new Set(['mov', 'mkv', 'm4v', 'ts', 'mts']),
  mov: new Set(['mp4', 'mkv', 'm4v', 'ts', 'mts']),
  mkv: new Set(['mp4', 'mov', 'webm', 'm4v', 'ts', 'mts', 'avi']),
};
const AUDIO_REMUX = {
  m4a: new Set(['mp4', 'mov', 'm4v', 'aac']),
  opus: new Set(['webm']),
  ogg: new Set(['webm']),
};

function ffmpegArgsFor(fmt, isCompress, str, vBps = 0, aBps = 0) {
  const crf = isCompress ? ({ light: '23', balanced: '28', max: '33' }[str] || '28') : '25';
  const aRate = aBps > 0 ? `${Math.round(aBps / 1000)}k` : (isCompress ? ({ light: '192k', balanced: '128k', max: '64k' }[str] || '128k') : '160k');
  const mp3Q = isCompress ? ({ light: '2', balanced: '5', max: '8' }[str] || '5') : '4';
  const scaleVf = vBps > 0
    ? (vBps < 450_000 ? ['-vf', "scale=-2:'min(480,ih)'"] : vBps < 1_200_000 ? ['-vf', "scale=-2:'min(720,ih)'"] : [])
    : (isCompress && str === 'max' ? ['-vf', "scale=-2:'min(720,ih)'"] : []);
  const vRateArgs = vBps > 0 ? ['-b:v', `${Math.round(vBps / 1000)}k`, '-maxrate', `${Math.round(vBps * 1.15 / 1000)}k`, '-bufsize', `${Math.round(vBps * 2 / 1000)}k`] : null;

  switch (fmt) {
    case 'mp4': return [...scaleVf, '-c:v', 'libx264', '-preset', 'ultrafast', ...(vRateArgs || ['-crf', crf]), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', aRate, '-movflags', '+faststart'];
    case 'mov':
    case 'mkv': return [...scaleVf, '-c:v', 'libx264', '-preset', 'ultrafast', ...(vRateArgs || ['-crf', crf]), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', aRate];
    case 'webm': return [...scaleVf, '-c:v', 'libvpx', ...(vRateArgs || ['-b:v', '0', '-crf', isCompress ? ({ light: '24', balanced: '32', max: '38' }[str] || '32') : '30']), '-deadline', 'realtime', '-cpu-used', '12', '-row-mt', '1', '-c:a', 'libvorbis', '-q:a', '4'];
    case 'avi': return [...scaleVf, '-c:v', 'mpeg4', ...(vRateArgs || ['-q:v', isCompress ? ({ light: '4', balanced: '7', max: '11' }[str] || '7') : '5']), '-c:a', 'libmp3lame', ...(aBps > 0 ? ['-b:a', aRate] : ['-q:a', mp3Q]), '-compression_level', '7'];
    case 'gif': return ['-vf', "fps=12,scale='min(480,iw)':-2:flags=fast_bilinear,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3", '-an'];
    case 'mp3': return ['-vn', '-c:a', 'libmp3lame', ...(aBps > 0 ? ['-b:a', aRate] : ['-q:a', mp3Q]), '-compression_level', '7'];
    case 'wav': return ['-vn', '-c:a', 'pcm_s16le'];
    case 'm4a': return ['-vn', '-c:a', 'aac', '-b:a', aRate];
    case 'ogg': return ['-vn', '-c:a', 'libvorbis', ...(aBps > 0 ? ['-b:a', aRate] : ['-q:a', isCompress ? ({ light: '6', balanced: '4', max: '1' }[str] || '4') : '4'])];
    case 'flac': return ['-vn', '-c:a', 'flac', '-compression_level', isCompress ? ({ light: '3', balanced: '6', max: '8' }[str] || '6') : '1'];
    case 'opus': return ['-vn', '-c:a', 'libopus', '-b:a', aRate, '-compression_level', '3'];
    case 'aiff': return ['-vn', '-c:a', 'pcm_s16be'];
  }
  return [];
}

let mountDirReady = false;
let ffChain = Promise.resolve();

function encodeMedia(item, fmt, isCompress, str, maxBytes, onProgress) {
  const job = ffChain.then(() => encodeMediaInner(item, fmt, isCompress, str, maxBytes, onProgress));
  ffChain = job.catch(() => {});
  return job;
}

async function encodeMediaInner(item, fmt, isCompress, str, maxBytes, onProgress) {
  onProgress(null, ffPrewarmed ? 'Starting…' : 'Loading engine…');
  const ff = await ffmpeg();
  const srcExt = extOf(item.file.name) || 'bin';
  const srcName = `in.${srcExt}`;
  const out = `out.${fmt}`;
  let srcPath = srcName;
  let mounted = false;

  const tick = ({ progress }) => {
    if (Number.isFinite(progress) && progress >= 0 && progress <= 1) onProgress(progress);
  };
  ff.on('progress', tick);

  try {
    try {
      if (!mountDirReady) {
        await ff.createDir('/in').catch(() => {});
        mountDirReady = true;
      }
      const alias = new File([item.file], srcName, { type: item.file.type });
      mounted = await ff.mount('WORKERFS', { files: [alias] }, '/in');
      if (mounted) srcPath = `/in/${srcName}`;
    } catch { mounted = false; }

    if (!mounted) {
      onProgress(null, 'Reading…');
      await ff.writeFile(srcPath, new Uint8Array(await item.file.arrayBuffer()));
    }

    const rawExt = norm(srcExt);
    if (!isCompress && rawExt !== fmt) {
      let remuxArgs = null;
      if (VIDEO_REMUX[fmt]?.has(srcExt) || VIDEO_REMUX[fmt]?.has(rawExt)) {
        remuxArgs = ['-c', 'copy', ...(fmt === 'mp4' ? ['-movflags', '+faststart'] : [])];
      } else if (AUDIO_REMUX[fmt]?.has(srcExt) || AUDIO_REMUX[fmt]?.has(rawExt)) {
        remuxArgs = ['-vn', '-c:a', 'copy'];
      }
      if (remuxArgs) {
        onProgress(null, 'Remuxing…');
        const rc = await ff.exec(['-i', srcPath, ...remuxArgs, '-y', out]);
        if (rc === 0) {
          const data = await ff.readFile(out).catch(() => null);
          if (data && data.byteLength > 0) return new Blob([data], { type: MIME[fmt] });
        }
        await ff.deleteFile(out).catch(() => {});
      }
    }

    let vBps = 0, aBps = 0;
    if (isCompress && maxBytes > 0) {
      const dur = await probeMediaDuration(item.file);
      if (dur > 0) {
        const totalBps = Math.floor((maxBytes * 0.92 * 8) / dur);
        if (VIDEO_OUT.has(fmt) || fmt === 'avi') {
          aBps = Math.max(32000, Math.min(128000, Math.floor(totalBps * 0.18)));
          vBps = Math.max(80000, totalBps - aBps);
        } else {
          aBps = Math.max(24000, Math.min(256000, totalBps));
        }
      }
    }

    onProgress(0);
    const args = ffmpegArgsFor(fmt, isCompress, str, vBps, aBps);
    const mtThreads = ffMt ? Math.max(2, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 3))) : 1;
    const threadArgs = ffMt ? ['-threads', String(mtThreads), '-filter_threads', '2', '-filter_complex_threads', '2'] : [];
    const decArgs = ffMt ? ['-threads', String(mtThreads)] : [];
    const code = await ff.exec([...decArgs, '-i', srcPath, ...threadArgs, ...args, '-y', out]);
    if (code !== 0) throw new Error(ffLog || 'Conversion failed');
    const data = await ff.readFile(out);
    return new Blob([data], { type: MIME[fmt] });
  } finally {
    ff.off('progress', tick);
    if (mounted) await ff.unmount('/in').catch(() => {});
    else await ff.deleteFile(srcPath).catch(() => {});
    await ff.deleteFile(out).catch(() => {});
  }
}

/* ---------- conversion / compression router ---------- */

function needsFfmpeg(item) {
  const fmt = effectiveTarget(item);
  if (fmt === 'gz' || fmt === 'zip') return false;
  if (item.kind === 'image' || item.kind === 'pdf') return false;
  if ((fmt === 'wav' || fmt === 'aiff') && item.file.size <= MAX_NATIVE_AUDIO_BYTES && (window.AudioContext || window.webkitAudioContext)) {
    return false;
  }
  if (WEBCODECS_OUT.has(fmt) && WEBCODECS_IN.has(extOf(item.file.name)) && typeof VideoEncoder !== 'undefined') {
    return false;
  }
  return true;
}

async function convertCore(item, fmt, isCompress, str, maxBytes, onProgress, priority = 0) {
  // Already under requested target size -> zero work, zero quality loss!
  if (isCompress && maxBytes > 0 && fmt === item.ext && item.file.size <= maxBytes) {
    return { blob: item.file, note: `Already under ${targetLabel()}` };
  }

  let blob;
  if (fmt === 'gz') {
    if (!('CompressionStream' in window)) throw new Error('This browser can’t compress');
    blob = await new Response(item.file.stream().pipeThrough(new CompressionStream('gzip'))).blob();
  } else if (fmt === 'zip') {
    const level = isCompress ? (maxBytes || str === 'max' ? 9 : 6) : undefined;
    blob = await runWorker('zip', { file: item.file, level }, [], priority);
  } else if (item.kind === 'pdf' && fmt === 'pdf') {
    onProgress?.(null);
    blob = await runWorker('pdf', { file: item.file, strength: str, targetBytes: maxBytes }, [], priority);
  } else if (item.kind === 'image') {
    onProgress?.(null);
    blob = await convertImageFast(item, fmt, isCompress, str, maxBytes, priority);
  } else if (fmt === 'wav' || fmt === 'aiff') {
    onProgress?.(null);
    blob = (await tryNativeAudio(item, fmt, priority)) || await encodeMedia(item, fmt, isCompress, str, maxBytes, onProgress || (() => {}));
  } else {
    blob = (await tryWebCodecs(item, fmt, isCompress, str, maxBytes, onProgress)) || await encodeMedia(item, fmt, isCompress, str, maxBytes, onProgress || (() => {}));
  }

  if (isCompress && fmt === item.ext && blob.size >= item.file.size) {
    return { blob: item.file, note: 'Already optimal' };
  }
  const over = isCompress && maxBytes > 0 && blob.size > maxBytes;
  return { blob, note: over ? 'Smallest possible' : '' };
}

async function convertItem(item, onProgress) {
  const maxBytes = mode === 'compress' ? targetBytes : 0;
  const key = `${mode}:${strength}:${maxBytes}:${effectiveTarget(item)}`;
  if (item.specPromise && item.specGen === item.gen && item.specKey === key) {
    try {
      return await item.specPromise;
    } catch { /* fall through to explicit run */ }
  }
  return convertCore(item, effectiveTarget(item), mode === 'compress', strength, maxBytes, onProgress, 0);
}

/* ---------- speculative background pre-conversion ---------- */

let activeSpec = 0;
const specQueue = [];

function canSpeculate(item) {
  if (item.file.size > MAX_SPEC_BYTES) return false;
  const fmt = effectiveTarget(item);
  if (fmt === 'gz' || fmt === 'zip') return true;
  if (item.kind === 'pdf' && fmt === 'pdf') return true;
  if (item.kind === 'image' && FAST_SPEC_TARGETS.has(fmt)) return true;
  if (item.kind === 'audio' && (fmt === 'wav' || fmt === 'aiff')) return true;
  return false;
}

function scheduleSpeculate(item) {
  item.specPromise = null;
  item.specKey = null;
  item.specGen = -1;
  if (needsFfmpeg(item)) {
    prewarmFfmpeg();
    return;
  }
  if (!canSpeculate(item) || busy) return;
  const fmt = effectiveTarget(item);
  const maxBytes = mode === 'compress' ? targetBytes : 0;
  const key = `${mode}:${strength}:${maxBytes}:${fmt}`;
  specQueue.push({ item, gen: item.gen, fmt, key, isCompress: mode === 'compress', str: strength, maxBytes });
  drainSpec();
}

function drainSpec() {
  if (busy || activeSpec >= 2 || !specQueue.length) return;
  const entry = specQueue.shift();
  const { item, gen, fmt, key, isCompress, str, maxBytes } = entry;
  const curKey = `${mode}:${strength}:${mode === 'compress' ? targetBytes : 0}:${effectiveTarget(item)}`;
  if (!items.includes(item) || item.gen !== gen || curKey !== key || item.state !== 'idle') {
    return drainSpec();
  }
  activeSpec++;
  const p = convertCore(item, fmt, isCompress, str, maxBytes, null, 1);
  item.specPromise = p;
  item.specKey = key;
  item.specGen = gen;
  p.catch(() => {}).finally(() => {
    activeSpec--;
    if (item.gen !== gen && item.specPromise === p) item.specPromise = null;
    drainSpec();
  });
  drainSpec();
}

function outName(item) {
  const fmt = effectiveTarget(item);
  if (fmt === 'gz') return `${item.file.name}.gz`;
  if (mode === 'compress' && fmt === item.ext) return `${baseOf(item.file.name)}-compressed.${fmt}`;
  return `${baseOf(item.file.name)}.${fmt}`;
}

/* ---------- state + rendering ---------- */

const items = [];
let busy = false;

function resetItems() {
  specQueue.length = 0;
  for (const item of items) {
    item.gen++;
    item.state = 'idle';
    item.result = null;
    item.note = '';
    item.error = '';
    render(item);
    scheduleSpeculate(item);
  }
  sync();
}

function setMode(next) {
  if (busy || next === mode) return;
  if (menuClose) menuClose();
  mode = next;
  stage.dataset.mode = mode;
  document.querySelectorAll('input[name="empty-mode"], input[name="work-mode"]').forEach((r) => {
    r.checked = r.value === mode;
  });
  compressOpts.hidden = mode !== 'compress';
  resetItems();
}

function setStrength(next) {
  if (busy) return;
  const clearedTarget = targetBytes > 0;
  if (clearedTarget) {
    maxSizeInput.value = '';
    targetBytes = 0;
  }
  if (next === strength && !clearedTarget) return;
  strength = next;
  resetItems();
}

let limitTimer = null;
function applyTargetSize(immediate = false) {
  if (busy) return;
  const next = parseTargetBytes();
  if (next === targetBytes) return;
  targetBytes = next;
  sync();
  clearTimeout(limitTimer);
  if (immediate) resetItems();
  else limitTimer = setTimeout(() => resetItems(), 220);
}

function addFiles(files) {
  for (const file of files) {
    const kind = kindOf(file), ext = norm(extOf(file.name));
    const item = {
      id: crypto.randomUUID(), file, kind, ext,
      target: defaultFor(kind, ext), state: 'idle',
      result: null, note: '', error: '', gen: 0,
      specPromise: null, specKey: null, specGen: -1, _heicPng: null,
    };
    buildRow(item);
    items.push(item);
    list.append(item.el);
    scheduleSpeculate(item);
  }
  sync();
}

function buildRow(item) {
  const el = item.el = $('row').content.firstElementChild.cloneNode(true);
  const thumb = el.querySelector('.thumb'), fallback = () => { thumb.textContent = label(item.ext || 'file').slice(0, 4); };
  if (item.kind === 'image' || item.kind === 'video') {
    const url = URL.createObjectURL(item.file);
    const media = item.kind === 'image' ? new Image() : Object.assign(document.createElement('video'), { muted: true, preload: 'metadata' });
    media.src = item.kind === 'video' ? `${url}#t=0.5` : url;
    media.alt = '';
    media.onerror = fallback;
    item.kind === 'image' ? media.onload = () => URL.revokeObjectURL(url) : media.onloadeddata = () => URL.revokeObjectURL(url);
    thumb.append(media);
  } else fallback();

  const nameEl = el.querySelector('.name');
  nameEl.textContent = item.file.name;
  nameEl.title = item.file.name;
  el.querySelector('.from').textContent = item.ext ? label(item.ext).slice(0, 4) : '';

  el.querySelector('.format').addEventListener('click', (e) => openMenu(e.currentTarget, groupsFor(item.kind), item.target, (fmt) => {
    if (item.target === fmt) return;
    item.target = fmt;
    item.gen++;
    if (item.state !== 'working') { item.state = 'idle'; item.result = null; item.note = ''; item.error = ''; }
    render(item);
    sync();
    scheduleSpeculate(item);
  }, e.detail === 0));

  el.querySelector('.remove').addEventListener('click', () => {
    if (menuClose && menu.anchor && el.contains(menu.anchor)) menuClose();
    item.gen++;
    item.specPromise = null;
    item.result = null;
    item._heicPng = null;
    items.splice(items.indexOf(item), 1);
    el.remove();
    sync();
  });
  render(item);
  return el;
}

function render(item, progress, note) {
  const el = item.el;
  el.dataset.state = item.state;
  el.querySelector('.format b').textContent = label(item.target);
  el.querySelector('.format').setAttribute('aria-label', `Convert ${item.file.name} to ${label(item.target)}`);

  const cTarget = compressTargetFor(item);
  const ctag = el.querySelector('.ctag');
  ctag.textContent = item.ext && cTarget !== item.ext ? `${label(item.ext).slice(0, 4)} → ${label(cTarget)}` : label(cTarget);

  const meta = el.querySelector('.meta'), slot = el.querySelector('.slot');
  const from = size(item.file.size);
  const actionWord = mode === 'compress' ? 'Compress' : 'Convert';
  const workingWord = mode === 'compress' ? 'Compressing…' : 'Converting…';

  if (item.state === 'done') {
    if (item.result === item.file && item.note) {
      meta.textContent = `${from} · ${item.note}`;
    } else {
      const d = Math.max(-99, Math.round((item.result.size / item.file.size - 1) * 100));
      const pct = d < 0 ? `<em>−${-d}%</em>` : `<em class="up">${d > 0 ? `+${d}%` : '0%'}</em>`;
      const suffix = item.note ? ` · ${esc(item.note)}` : '';
      meta.innerHTML = `${from} → ${size(item.result.size)}${pct}${suffix}`;
    }
    meta.title = '';
    slot.innerHTML = '<button type="button" class="button">Download</button>';
    slot.firstChild.onclick = () => save(item.result, outName(item));
  } else if (item.state === 'error') {
    meta.innerHTML = `<span class="err">${esc(item.error)}</span>`;
    meta.title = item.error;
    slot.innerHTML = '<button type="button" class="button">Retry</button>';
    slot.firstChild.onclick = () => runOne(item);
  } else if (item.state === 'working') {
    const status = note || (progress != null ? `${Math.round(progress * 100)}%` : workingWord);
    meta.textContent = `${from} · ${status}`;
    meta.title = '';
    slot.innerHTML = `<span>${esc(status)}</span>`;
  } else {
    meta.textContent = from;
    meta.title = '';
    slot.innerHTML = `<button type="button" class="button">${actionWord}</button>`;
    slot.firstChild.onclick = () => runOne(item);
  }

  if (progress == null) el.setAttribute('data-indeterminate', '');
  else el.removeAttribute('data-indeterminate');
  el.style.setProperty('--p', progress ?? 0);
}

function sync() {
  stage.dataset.state = items.length ? 'list' : 'empty';
  stage.dataset.mode = mode;
  compressOpts.hidden = mode !== 'compress';
  if (targetBytes > 0) {
    strengthEl.setAttribute('data-overridden', '');
    limitBox.setAttribute('data-active', '');
  } else {
    strengthEl.removeAttribute('data-overridden');
    limitBox.removeAttribute('data-active');
  }
  if (busy) limitBox.setAttribute('data-disabled', '');
  else limitBox.removeAttribute('data-disabled');
  document.querySelectorAll('#top input, #max-unit').forEach((r) => { r.disabled = busy; });
  if (!items.length) return;

  const total = items.reduce((s, i) => s + i.file.size, 0);
  const done = items.filter((i) => i.state === 'done');
  if (items.length > 1) {
    if (done.length === items.length) {
      const outTotal = done.reduce((s, i) => s + i.result.size, 0);
      const d = Math.max(-99, Math.round((outTotal / total - 1) * 100));
      stats.innerHTML = `${size(total)} → ${size(outTotal)}${d < 0 ? `<em>−${-d}%</em>` : ''}`;
    } else {
      stats.textContent = `${items.length} files · ${size(total)}`;
    }
  } else {
    stats.textContent = '';
  }

  const showMultiSlot = items.length > 1 && done.length > 0;
  if (showMultiSlot) work.setAttribute('data-multi-slot', '');
  else work.removeAttribute('data-multi-slot');

  clear.hidden = items.length < 2 || busy;

  const common = optionsFor(items[0].kind).filter((f) => items.every((i) => optionsFor(i.kind).includes(f)));
  all.hidden = mode === 'compress' || items.length < 2 || common.length < 2 || busy;
  const targets = new Set(items.map((i) => i.target));
  all.querySelector('b').textContent = targets.size === 1 ? label([...targets][0]) : '';

  const pending = items.some((i) => i.state === 'idle' || i.state === 'error');
  const onlyErrors = !items.some((i) => i.state === 'idle') && items.some((i) => i.state === 'error') && !done.length;
  const primaryLabel = mode === 'compress' ? 'Compress' : 'Convert';
  const busyLabel = mode === 'compress' ? 'Compressing…' : 'Converting…';
  go.disabled = busy;
  go.textContent = busy ? busyLabel : onlyErrors ? 'Retry' : pending ? primaryLabel : done.length > 1 ? 'Download all' : 'Download';
}

async function processOne(item) {
  if (!items.includes(item)) return;
  const gen = item.gen;
  item.state = 'working';
  render(item);
  try {
    const { blob, note } = await convertItem(item, (p, status) => {
      if (item.gen === gen && item.state === 'working') render(item, p, status);
    });
    if (item.gen !== gen || !items.includes(item)) return;
    item.result = blob;
    item.note = note || '';
    item.state = 'done';
  } catch (err) {
    if (item.gen !== gen || !items.includes(item)) return;
    item.state = 'error';
    item.error = err?.message || (mode === 'compress' ? 'Couldn’t compress this file' : 'Couldn’t convert this file');
  }
  render(item);
  sync();
}

async function runItems(queue) {
  if (!queue.length || busy) return;
  clearTimeout(limitTimer);
  targetBytes = parseTargetBytes();
  busy = true;
  specQueue.length = 0;
  sync();

  const parallel = queue.filter((i) => !needsFfmpeg(i));
  const serialMedia = queue.filter((i) => needsFfmpeg(i));

  const runParallel = async () => {
    let idx = 0;
    const workers = Array.from({ length: Math.min(POOL_SIZE, parallel.length) }, async () => {
      while (idx < parallel.length) {
        const item = parallel[idx++];
        await processOne(item);
      }
    });
    await Promise.all(workers);
  };

  const runSerialMedia = async () => {
    for (const item of serialMedia) await processOne(item);
  };

  await Promise.all([runParallel(), runSerialMedia()]);
  busy = false;
  sync();
}

function runOne(item) {
  return runItems([item]);
}

function run() {
  const pending = items.filter((i) => i.state === 'idle' || i.state === 'error');
  if (!pending.length) return downloadAll();
  return runItems(pending);
}

async function downloadAll() {
  const done = items.filter((i) => i.state === 'done');
  if (done.length === 1) return save(done[0].result, outName(done[0]));
  const entries = [], seen = new Map();
  for (const i of done) {
    let name = outName(i);
    const n = seen.get(name) || 0;
    seen.set(name, n + 1);
    if (n) name = `${baseOf(name)} (${n}).${extOf(name)}`;
    entries.push({ name, blob: i.result });
  }
  const zipBlob = await runWorker('zipBatch', { entries }, [], 0);
  save(zipBlob, mode === 'compress' ? 'compressed.zip' : 'converted.zip');
}

/* ---------- format menu ---------- */

let menuClose = null;

function openMenu(anchor, groups, current, pick, viaKeyboard = false) {
  if (menuClose) { const same = menu.anchor === anchor; menuClose(); if (same) return; }
  menu.innerHTML = Object.entries(groups).map(([name, fmts]) => `
    <section class="menu-group">
      <h2>${name}</h2>
      <div class="grid">${fmts.map((f) => `<button type="button" data-f="${f}"${f === current ? ' aria-current="true"' : ''}>${label(f)}</button>`).join('')}</div>
    </section>`).join('');
  menu.hidden = false;
  menu.anchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');

  const r = anchor.getBoundingClientRect(), m = menu.getBoundingClientRect();
  const below = r.bottom + 6 + m.height <= innerHeight - 12;
  menu.style.left = `${Math.max(12, Math.min(r.right - m.width, innerWidth - m.width - 12))}px`;
  menu.style.top = `${below ? r.bottom + 6 : Math.max(12, r.top - 6 - m.height)}px`;
  menu.style.setProperty('--origin', `${below ? 'top' : 'bottom'} right`);

  const onClick = (e) => {
    const b = e.target.closest('button[data-f]');
    if (b) { pick(b.dataset.f); close(true); }
  };
  const onOutside = (e) => { if (!menu.contains(e.target) && !anchor.contains(e.target)) close(); };
  const onKey = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); return close(true); }
    const btns = [...menu.querySelectorAll('button')];
    if (!btns.length) return;
    const i = btns.indexOf(document.activeElement);
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: 3, ArrowUp: -3 }[e.key];
    if (!step) return;
    e.preventDefault();
    if (i < 0) return (menu.querySelector('[aria-current]') || btns[0]).focus();
    btns[Math.max(0, Math.min(btns.length - 1, i + step))].focus();
  };
  function close(refocus) {
    menu.hidden = true;
    menu.anchor = null;
    anchor.setAttribute('aria-expanded', 'false');
    menu.removeEventListener('click', onClick);
    removeEventListener('pointerdown', onOutside, true);
    removeEventListener('keydown', onKey, true);
    removeEventListener('resize', close);
    list.removeEventListener('scroll', close);
    menuClose = null;
    if (refocus) anchor.focus();
  }
  menu.addEventListener('click', onClick);
  addEventListener('pointerdown', onOutside, true);
  addEventListener('keydown', onKey, true);
  addEventListener('resize', close);
  list.addEventListener('scroll', close, { passive: true });
  menuClose = close;
  if (viaKeyboard) (menu.querySelector('[aria-current]') || menu.querySelector('button'))?.focus();
  else menu.focus({ preventScroll: true });
}

all.addEventListener('click', (e) => {
  const kinds = [...new Set(items.map((i) => i.kind))];
  const groups = {};
  for (const [name, fmts] of Object.entries(groupsFor(kinds[0]))) {
    const ok = fmts.filter((f) => kinds.every((k) => optionsFor(k).includes(f)));
    if (ok.length) groups[name] = ok;
  }
  const targets = new Set(items.map((i) => i.target));
  openMenu(all, groups, targets.size === 1 ? [...targets][0] : null, (fmt) => {
    for (const i of items) {
      if (i.state === 'working') continue;
      if (i.target !== fmt) {
        i.target = fmt;
        i.gen++;
        i.state = 'idle';
        i.result = null;
        i.note = '';
        i.error = '';
        scheduleSpeculate(i);
      }
      render(i);
    }
    sync();
  }, e.detail === 0);
});

clear.addEventListener('click', () => {
  if (busy) return;
  if (menuClose) menuClose();
  for (const i of items) { i.gen++; i.specPromise = null; i.result = null; i._heicPng = null; }
  items.length = 0;
  list.innerHTML = '';
  sync();
});

/* ---------- mode, strength, target size & input events ---------- */

document.querySelectorAll('input[name="empty-mode"], input[name="work-mode"]').forEach((r) => {
  r.addEventListener('change', () => { if (r.checked) setMode(r.value); });
});
document.querySelectorAll('input[name="strength"]').forEach((r) => {
  // Handle both change AND click (clicking already-checked preset clears target-size override!)
  r.addEventListener('click', () => setStrength(r.value));
  r.addEventListener('change', () => { if (r.checked) setStrength(r.value); });
});
maxSizeInput.addEventListener('input', () => {
  // Allow only digits and one decimal point
  const cleaned = maxSizeInput.value.replace(/[^0-9.,]/g, '');
  if (cleaned !== maxSizeInput.value) maxSizeInput.value = cleaned;
  applyTargetSize(false);
});
maxSizeInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); applyTargetSize(true); run(); }
  if (e.key === 'Escape' && maxSizeInput.value) { e.preventDefault(); maxSizeInput.value = ''; applyTargetSize(true); }
});
maxUnitBtn.addEventListener('click', () => {
  if (busy) return;
  maxUnit = maxUnit === 'MB' ? 'KB' : 'MB';
  maxUnitBtn.textContent = maxUnit;
  if (maxSizeInput.value.trim()) applyTargetSize(true);
});

if (mode === 'compress') {
  document.querySelectorAll('input[name="empty-mode"], input[name="work-mode"]').forEach((r) => {
    r.checked = r.value === mode;
  });
  stage.dataset.mode = mode;
  compressOpts.hidden = false;
}

go.addEventListener('click', run);
$('add').addEventListener('click', () => input.click());
input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });

let depth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth++; document.body.classList.add('dragging'); });
addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; document.body.classList.remove('dragging'); } });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  e.preventDefault();
  depth = 0;
  document.body.classList.remove('dragging');
  if (e.dataTransfer?.files.length) addFiles([...e.dataTransfer.files]);
});
addEventListener('paste', (e) => { const f = [...(e.clipboardData?.files || [])]; if (f.length) addFiles(f); });
addEventListener('beforeunload', (e) => { if (busy) e.preventDefault(); });
