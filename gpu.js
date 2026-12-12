// WebGPU WGSL Compute acceleration for pixel-heavy image operations (runs inside Web Worker)

let gpuPromise = null;

const HIST_WGSL = /* wgsl */ `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> bins: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read_write> flags: array<atomic<u32>>;

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(srcTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let c = textureLoad(srcTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0);
  let r = u32(clamp(round(c.r * 255.0), 0.0, 255.0));
  let g = u32(clamp(round(c.g * 255.0), 0.0, 255.0));
  let b = u32(clamp(round(c.b * 255.0), 0.0, 255.0));
  let a = u32(clamp(round(c.a * 255.0), 0.0, 255.0));
  if (a < 128u) {
    atomicStore(&flags[0], 1u);
    return;
  }
  let bin = (r >> 4u) | ((g >> 4u) << 4u) | ((b >> 4u) << 8u);
  let base = bin * 4u;
  atomicAdd(&bins[base + 0u], 1u);
  atomicAdd(&bins[base + 1u], r);
  atomicAdd(&bins[base + 2u], g);
  atomicAdd(&bins[base + 3u], b);
}
`;

// Exact 24-bit Euclidean nearest-neighbor palette mapping on GPU (4 pixels packed per u32)
const MAP_WGSL = /* wgsl */ `
struct Params {
  width: u32,
  height: u32,
  palStart: u32,
  palCount: u32,
};
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<uniform> params: Params;
@group(0) @binding(2) var<storage, read> palette: array<vec4<i32>>;
@group(0) @binding(3) var<storage, read_write> outPacked: array<u32>;

fn matchPixel(idx: u32, total: u32) -> u32 {
  if (idx >= total) { return 0u; }
  let x = i32(idx % params.width);
  let y = i32(idx / params.width);
  let c = textureLoad(srcTex, vec2<i32>(x, y), 0);
  let a = i32(round(c.a * 255.0));
  if (params.palStart == 1u && a < 128) { return 0u; }
  let r = i32(round(c.r * 255.0));
  let g = i32(round(c.g * 255.0));
  let b = i32(round(c.b * 255.0));
  var bestIdx = params.palStart;
  var bestDist = 2147483647;
  for (var i = params.palStart; i < params.palCount; i = i + 1u) {
    let p = palette[i];
    let dr = r - p.x;
    let dg = g - p.y;
    let db = b - p.z;
    let d = dr * dr + dg * dg + db * db;
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
      if (d == 0) { break; }
    }
  }
  return bestIdx;
}

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let total = params.width * params.height;
  let base = gid.x * 4u;
  if (base >= total) { return; }
  let p0 = matchPixel(base + 0u, total);
  let p1 = matchPixel(base + 1u, total);
  let p2 = matchPixel(base + 2u, total);
  let p3 = matchPixel(base + 3u, total);
  outPacked[gid.x] = (p0 & 255u) | ((p1 & 255u) << 8u) | ((p2 & 255u) << 16u) | ((p3 & 255u) << 24u);
}
`;

// GPU RGBA -> little-endian BGRA compute swizzle for BMP
const BMP_WGSL = /* wgsl */ `
@group(0) @binding(0) var srcTex: texture_2d<f32>;
@group(0) @binding(1) var<storage, read_write> outBgra: array<u32>;

@compute @workgroup_size(16, 16)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let dims = textureDimensions(srcTex);
  if (gid.x >= dims.x || gid.y >= dims.y) { return; }
  let c = textureLoad(srcTex, vec2<i32>(i32(gid.x), i32(gid.y)), 0);
  let r = u32(clamp(round(c.r * 255.0), 0.0, 255.0));
  let g = u32(clamp(round(c.g * 255.0), 0.0, 255.0));
  let b = u32(clamp(round(c.b * 255.0), 0.0, 255.0));
  let a = u32(clamp(round(c.a * 255.0), 0.0, 255.0));
  outBgra[gid.y * dims.x + gid.x] = b | (g << 8u) | (r << 16u) | (a << 24u);
}
`;

export function getGpu() {
  if (gpuPromise) return gpuPromise;
  gpuPromise = (async () => {
    if (typeof navigator === 'undefined' || !navigator.gpu) return null;
    try {
      const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
      if (!adapter) return null;
      const device = await adapter.requestDevice();
      device.lost.then(() => { gpuPromise = null; });
      const histPipe = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: HIST_WGSL }), entryPoint: 'main' },
      });
      const mapPipe = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: MAP_WGSL }), entryPoint: 'main' },
      });
      const bmpPipe = device.createComputePipeline({
        layout: 'auto',
        compute: { module: device.createShaderModule({ code: BMP_WGSL }), entryPoint: 'main' },
      });
      return { device, histPipe, mapPipe, bmpPipe };
    } catch {
      return null;
    }
  })();
  return gpuPromise;
}

function uploadBitmap(device, bitmap) {
  const tex = device.createTexture({
    size: [bitmap.width, bitmap.height, 1],
    format: 'rgba8unorm',
    usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
  });
  device.queue.copyExternalImageToTexture(
    { source: bitmap },
    { texture: tex },
    [bitmap.width, bitmap.height]
  );
  return tex;
}

async function readBuffer(device, src, size) {
  const staging = device.createBuffer({
    size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });
  const enc = device.createCommandEncoder();
  enc.copyBufferToBuffer(src, 0, staging, 0, size);
  device.queue.submit([enc.finish()]);
  await staging.mapAsync(GPUMapMode.READ);
  const copy = staging.getMappedRange().slice(0);
  staging.unmap();
  staging.destroy();
  return copy;
}

// Fast median-cut clustering on <= 4,096 non-empty GPU histogram bins (< 1 ms on CPU)
function buildPaletteFromBins(binsU32, maxColors) {
  const items = [];
  for (let i = 0; i < 4096; i++) {
    const cnt = binsU32[i * 4];
    if (!cnt) continue;
    items.push({
      cnt,
      r: binsU32[i * 4 + 1] / cnt,
      g: binsU32[i * 4 + 2] / cnt,
      b: binsU32[i * 4 + 3] / cnt,
    });
  }
  if (!items.length) return [[0, 0, 0]];
  if (items.length <= maxColors) {
    return items.map((c) => [Math.round(c.r), Math.round(c.g), Math.round(c.b)]);
  }

  function makeBox(arr) {
    let minR = 255, maxR = 0, minG = 255, maxG = 0, minB = 255, maxB = 0, weight = 0;
    for (let i = 0; i < arr.length; i++) {
      const c = arr[i];
      if (c.r < minR) minR = c.r; if (c.r > maxR) maxR = c.r;
      if (c.g < minG) minG = c.g; if (c.g > maxG) maxG = c.g;
      if (c.b < minB) minB = c.b; if (c.b > maxB) maxB = c.b;
      weight += c.cnt;
    }
    const dR = maxR - minR, dG = maxG - minG, dB = maxB - minB;
    const ch = dG >= dR && dG >= dB ? 'g' : dR >= dB ? 'r' : 'b';
    const span = Math.max(dR, dG, dB);
    return { arr, ch, score: span * Math.sqrt(weight) };
  }

  const boxes = [makeBox(items)];
  while (boxes.length < maxColors) {
    let best = -1, bestScore = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].arr.length > 1 && boxes[i].score > bestScore) {
        bestScore = boxes[i].score;
        best = i;
      }
    }
    if (best < 0) break;
    const box = boxes.splice(best, 1)[0];
    const ch = box.ch;
    box.arr.sort((a, b) => a[ch] - b[ch]);
    let total = 0;
    for (let i = 0; i < box.arr.length; i++) total += box.arr[i].cnt;
    let acc = 0, split = 1;
    for (let i = 0; i < box.arr.length - 1; i++) {
      acc += box.arr[i].cnt;
      if (acc >= total * 0.5) { split = i + 1; break; }
    }
    boxes.push(makeBox(box.arr.slice(0, split)), makeBox(box.arr.slice(split)));
  }

  return boxes.map(({ arr }) => {
    let w = 0, r = 0, g = 0, b = 0;
    for (let i = 0; i < arr.length; i++) {
      const c = arr[i];
      w += c.cnt; r += c.r * c.cnt; g += c.g * c.cnt; b += c.b * c.cnt;
    }
    return [Math.round(r / w), Math.round(g / w), Math.round(b / w)];
  });
}

export async function gpuGifQuantize(bitmap, maxColors = 256) {
  const gpu = await getGpu();
  if (!gpu) return null;
  const { device, histPipe, mapPipe } = gpu;
  const w = bitmap.width, h = bitmap.height;
  const maxDim = device.limits.maxTextureDimension2D;
  if (w > maxDim || h > maxDim) return null;

  const tex = uploadBitmap(device, bitmap);
  const texView = tex.createView();
  const binsSize = 4096 * 4 * 4;
  const binsBuf = device.createBuffer({
    size: binsSize,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });
  const flagsBuf = device.createBuffer({
    size: 16,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
  });

  try {
    // Pass 1: GPU 4096-bin RGB histogram + transparency detection
    const bg1 = device.createBindGroup({
      layout: histPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: texView },
        { binding: 1, resource: { buffer: binsBuf } },
        { binding: 2, resource: { buffer: flagsBuf } },
      ],
    });
    const enc1 = device.createCommandEncoder();
    const pass1 = enc1.beginComputePass();
    pass1.setPipeline(histPipe);
    pass1.setBindGroup(0, bg1);
    pass1.dispatchWorkgroups(Math.ceil(w / 16), Math.ceil(h / 16));
    pass1.end();
    const binsStaging = device.createBuffer({ size: binsSize, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const flagsStaging = device.createBuffer({ size: 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    enc1.copyBufferToBuffer(binsBuf, 0, binsStaging, 0, binsSize);
    enc1.copyBufferToBuffer(flagsBuf, 0, flagsStaging, 0, 16);
    device.queue.submit([enc1.finish()]);

    await Promise.all([binsStaging.mapAsync(GPUMapMode.READ), flagsStaging.mapAsync(GPUMapMode.READ)]);
    const binsU32 = new Uint32Array(binsStaging.getMappedRange().slice(0));
    const hasAlpha = new Uint32Array(flagsStaging.getMappedRange().slice(0))[0] === 1;
    binsStaging.unmap(); binsStaging.destroy();
    flagsStaging.unmap(); flagsStaging.destroy();

    const limit = Math.max(2, Math.min(256, maxColors));
    const colors = buildPaletteFromBins(binsU32, hasAlpha ? Math.max(1, limit - 1) : limit);
    const palette = hasAlpha ? [[0, 0, 0], ...colors] : colors;
    const palStart = hasAlpha ? 1 : 0;
    const palCount = palette.length;

    // Pass 2: GPU exact 24-bit nearest-neighbor palette mapping (4 pixels/thread)
    const palData = new Int32Array(256 * 4);
    for (let i = 0; i < palCount; i++) {
      palData[i * 4 + 0] = palette[i][0];
      palData[i * 4 + 1] = palette[i][1];
      palData[i * 4 + 2] = palette[i][2];
    }
    const palBuf = device.createBuffer({ size: palData.byteLength, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(palBuf, 0, palData);

    const paramsData = new Uint32Array([w, h, palStart, palCount]);
    const paramsBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(paramsBuf, 0, paramsData);

    const packedCount = Math.ceil((w * h) / 4);
    const outBytes = packedCount * 4;
    const outBuf = device.createBuffer({ size: outBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });

    try {
      const bg2 = device.createBindGroup({
        layout: mapPipe.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: texView },
          { binding: 1, resource: { buffer: paramsBuf } },
          { binding: 2, resource: { buffer: palBuf } },
          { binding: 3, resource: { buffer: outBuf } },
        ],
      });
      const enc2 = device.createCommandEncoder();
      const pass2 = enc2.beginComputePass();
      pass2.setPipeline(mapPipe);
      pass2.setBindGroup(0, bg2);
      const wgCount = Math.ceil(packedCount / 256);
      if (wgCount > device.limits.maxComputeWorkgroupsPerDimension) return null;
      pass2.dispatchWorkgroups(wgCount);
      pass2.end();
      const outStaging = device.createBuffer({ size: outBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      enc2.copyBufferToBuffer(outBuf, 0, outStaging, 0, outBytes);
      device.queue.submit([enc2.finish()]);

      await outStaging.mapAsync(GPUMapMode.READ);
      const raw = outStaging.getMappedRange().slice(0);
      outStaging.unmap();
      outStaging.destroy();
      return {
        palette,
        index: new Uint8Array(raw, 0, w * h),
        transparent: hasAlpha,
        transparentIndex: hasAlpha ? 0 : -1,
      };
    } finally {
      palBuf.destroy();
      paramsBuf.destroy();
      outBuf.destroy();
    }
  } finally {
    tex.destroy();
    binsBuf.destroy();
    flagsBuf.destroy();
  }
}

export async function gpuEncodeBmp(bitmap) {
  const gpu = await getGpu();
  if (!gpu) return null;
  const { device, bmpPipe } = gpu;
  const w = bitmap.width, h = bitmap.height;
  const pixelBytes = w * h * 4;
  if (w > device.limits.maxTextureDimension2D || h > device.limits.maxTextureDimension2D || pixelBytes > device.limits.maxStorageBufferBindingSize) {
    return null;
  }

  const tex = uploadBitmap(device, bitmap);
  const outBuf = device.createBuffer({ size: pixelBytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
  try {
    const bg = device.createBindGroup({
      layout: bmpPipe.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: tex.createView() },
        { binding: 1, resource: { buffer: outBuf } },
      ],
    });
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(bmpPipe);
    pass.setBindGroup(0, bg);
    pass.dispatchWorkgroups(Math.ceil(w / 16), Math.ceil(h / 16));
    pass.end();
    const outStaging = device.createBuffer({ size: pixelBytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    enc.copyBufferToBuffer(outBuf, 0, outStaging, 0, pixelBytes);
    device.queue.submit([enc.finish()]);

    await outStaging.mapAsync(GPUMapMode.READ);
    const bgra = outStaging.getMappedRange().slice(0);
    outStaging.unmap();
    outStaging.destroy();
    const out = new ArrayBuffer(54 + pixelBytes);
    const head = new DataView(out, 0, 54);
    head.setUint16(0, 0x424d);
    head.setUint32(2, 54 + pixelBytes, true);
    head.setUint32(10, 54, true);
    head.setUint32(14, 40, true);
    head.setInt32(18, w, true);
    head.setInt32(22, -h, true);
    head.setUint16(26, 1, true);
    head.setUint16(28, 32, true);
    head.setUint32(34, pixelBytes, true);
    new Uint8Array(out, 54).set(new Uint8Array(bgra));
    return out;
  } finally {
    tex.destroy();
    outBuf.destroy();
  }
}
