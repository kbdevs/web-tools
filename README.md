# Web Tools

Client-side file converter and compressor running entirely in the browser. Files never leave your device.

Live at [tools.karstenpalmer.com](https://tools.karstenpalmer.com).

## Features

- **Convert mode** — batch convert images, video, audio, and archives with per-file or batch (`All to`) target selection and single-zip downloads.
- **Compress mode** — shrink images, PDFs, video, audio, SVGs, and arbitrary files with `Light`, `Balanced`, and `Max` presets.
- **Target file size (`Under X MB/KB`)** — compresses just enough to land below a target size (for Discord, email, or upload limits) without degrading files that are already under the limit.

### Supported formats

| Category | Input | Output |
|---|---|---|
| Image | PNG, JPG, WebP, AVIF, GIF, BMP, ICO, SVG, TIFF, HEIC | PNG, JPG, WebP, AVIF, GIF, BMP, ICO, TIFF, PDF, ZIP, GZ |
| Video | MP4, MOV, WebM, MKV, AVI, M4V, TS, and more | MP4, WebM, MOV, MKV, AVI, GIF, MP3, WAV, M4A, OGG, FLAC, Opus, AIFF, ZIP, GZ |
| Audio | MP3, WAV, M4A, AAC, OGG, FLAC, Opus, AIFF | MP3, WAV, M4A, OGG, FLAC, Opus, AIFF, ZIP, GZ |
| PDF | PDF | Compressed PDF (preserves vector text), ZIP, GZ |
| Other | Any file | ZIP, GZ |

## How it works

No backend, no build step, plain ES modules:

- **WebGPU WGSL compute (`gpu.js`)** — runs inside the Web Worker pool for 2-pass GPU GIF/PNG color quantization (`copyExternalImageToTexture` → histogram → exact 24-bit nearest-neighbor palette map) and GPU RGBA→BGRA swizzling for BMP. Falls back to CPU typed arrays if WebGPU is unavailable.
- **Hardware WebCodecs (`vendor/mediabunny.min.mjs`)** — uses browser `VideoDecoder` / `VideoEncoder` / `AudioDecoder` / `AudioEncoder` with `hardwareAcceleration: 'prefer-hardware'` (Apple VideoToolbox / NVENC / VAAPI) for `MP4`, `MOV`, `MKV`, `WebM`, `M4A`, `OGG`, `Opus`, and `WAV`, automatically stream-copying compatible containers without re-encoding and computing exact target bitrates for size-capped compression.
- **Parallel Web Worker pool (`worker.js`)** — runs `createImageBitmap` + `OffscreenCanvas.convertToBlob()` zero-readback image encoding, upright baseline `JPG → PDF` zero-reencode embedding, WebGPU indexed PNG compression (`PLTE`/`tRNS` + `CompressionStream('deflate')`), vector-preserving PDF image-stream compression (`vendor/pdf-lib.min.mjs`), SVG minification, and ZIP archiving across CPU cores.
- **Native browser audio** — `WAV` and `AIFF` outputs decode via `AudioContext.decodeAudioData()` without loading FFmpeg.
- **Multi-threaded FFmpeg WASM fallback** — loads `@ffmpeg/core-mt@0.12.10` (cached in the browser Cache API, zero-copy `WORKERFS` mount, automatic single-threaded fallback) only for formats WebCodecs doesn't cover (`AVI`, video-to-`GIF`, `MP3`/`FLAC` encoding, exotic containers).

## Local development

Static files only, no build required. Serve with `COOP` and `COEP` headers to enable `SharedArrayBuffer` (multi-threaded FFmpeg fallback):

```bash
python3 -c "
import http.server
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.css': 'text/css'}
    def end_headers(self):
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
        self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cross-Origin-Resource-Policy', 'same-origin')
        super().end_headers()
http.server.ThreadingHTTPServer(('127.0.0.1', 4173), H).serve_forever()
"
```

Then open [http://localhost:4173](http://localhost:4173).

## Deploy

Configured for Cloudflare Workers Static Assets (`wrangler.jsonc` + `_headers`):

```bash
CLOUDFLARE_ACCOUNT_ID=<your-account-id> npx wrangler deploy
```

For your own domain, update `routes` in `wrangler.jsonc` or remove `routes` to deploy to `*.workers.dev`. Any static host that serves `_headers` (e.g., Cloudflare Pages, Netlify) also works out of the box.

## Third-party libraries

- [Mediabunny](https://mediabunny.dev) (MPL-2.0) — WebCodecs demuxing, transmuxing, and muxing
- [pdf-lib](https://pdf-lib.js.org) (MIT) — PDF parsing and stream rewriting
- [@jsquash/avif](https://github.com/jamsinclair/jSquash) (Apache-2.0 / BSD-2-Clause) — AVIF WASM encoder
- [gifenc](https://github.com/mattdesl/gifenc), [UTIF](https://github.com/photopea/UTIF.js), [fflate](https://github.com/101arrowz/fflate) (MIT) — GIF, TIFF, and ZIP codecs
- [heic2any](https://github.com/alexcorvi/heic2any) (MIT) — HEIC decoding fallback
- [@ffmpeg/ffmpeg](https://github.com/ffmpegwasm/ffmpeg.wasm) (MIT) — FFmpeg WASM wrapper (loads `@ffmpeg/core` / `@ffmpeg/core-mt` from jsDelivr on demand)

## License

MIT
