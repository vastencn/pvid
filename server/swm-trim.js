import '../js/swm-player.js';

const clamp01 = (x) => Math.max(0, Math.min(1, x));
const mix = (a, b, fraction) => Math.round(a + (b - a) * fraction);
const quantize = (value) => Math.round((value * 4095) / 65535);

// Sample the original transition when a new terminal keyframe has no stored record.
function sample(instances, frame, blob, gray) {
  const k = blob * 4;
  let a = instances.data[k],
    b = instances.data[k + 1];
  const origin = instances.data[k + 2],
    target = instances.data[k + 3];
  let r0 = origin & 255,
    r1 = (origin >>> 8) & 255,
    c0 = origin >>> 16,
    c1 = target & 65535;
  const meta = target >>> 16,
    span = (meta >>> 10) & 31;
  if (!span) return [a, r0 | (c0 << 8)];
  let f = clamp01(((frame - (meta & 1023) + 1024) % 1024) / span);
  if (meta & 32768 && r0 && r1) {
    if (f < 1 / 3) {
      f *= 3;
      r1 = 0;
    } else if (f < 2 / 3) return [a, 0];
    else {
      f = (f - 2 / 3) * 3;
      r0 = 0;
    }
  } else if (r0 && !r1) f = clamp01(f * span);
  else if (!r0 && r1) f = clamp01(f * span - span + 1);
  if (!r0) {
    a = b;
    c0 = c1;
  }
  if (!r1) {
    b = a;
    c1 = c0;
  }
  const xy = (mix(a & 65535, b & 65535, f) | (mix(a >>> 16, b >>> 16, f) << 16)) >>> 0;
  const color = gray
    ? mix(c0, c1, f)
    : (mix(c0 >>> 11, c1 >>> 11, f) << 11) |
      (mix((c0 >>> 5) & 63, (c1 >>> 5) & 63, f) << 5) |
      mix(c0 & 31, c1 & 31, f);
  return [xy, mix(r0, r1, f) | (color << 8)];
}

export function trimSWM(bytes, asset, count) {
  const oldCount = asset.frames.length;
  if (!Number.isInteger(count) || count < 1 || count > oldCount) throw Error('Invalid end trim frame.');
  if (count === oldCount) return bytes;
  const {
    config: { count: blobs },
    gray,
  } = asset;
  const { scheduled, storedCount } = SWMPlayer.schedule;
  // SWM6 forces a full terminal keyframe and caps the cohort spans to the new length.
  const sameLayout = count > asset.bakedMaxGroups;
  const min = sameLayout ? asset.bakedGroups : 1;
  const max = sameLayout ? asset.bakedMaxGroups : 1;
  const stride = gray ? 6 : 7;
  const out = Buffer.alloc(100 + count + stride * storedCount(blobs, count, min, max));
  out.set(bytes.subarray(0, 100 + count));
  out.writeUInt32LE(count, 20);
  out.writeUInt16LE(max === min ? 0 : max, 76);
  out.writeUInt32LE(min, 92);
  let offset = 100 + count;
  const instances = SWMPlayer.createInstances();
  instances.loadAsset(asset);
  for (let frame = 0; frame < count; frame++) {
    const source = asset.frames[frame];
    if (!sameLayout || frame === count - 1) instances.seek(frame);
    for (let blob = 0; blob < blobs; blob++) {
      if (!scheduled(blob, frame, min, max, count, blobs)) continue;
      let xy = source[blob * 2],
        record = source[blob * 2 + 1];
      if (
        frame > 0 &&
        (!sameLayout || !scheduled(blob, frame, asset.bakedGroups, asset.bakedMaxGroups, oldCount, blobs))
      ) {
        [xy, record] = sample(instances, frame, blob, gray);
      }
      out.writeUInt16LE(quantize(xy & 65535) | ((record >>> 24) << 12), offset);
      out.writeUInt16LE(quantize(xy >>> 16), offset + 2);
      out[offset + 4] = record & 255;
      const color = (record >>> 8) & 65535;
      if (gray) out[offset + 5] = color;
      else out.writeUInt16LE(color, offset + 5);
      offset += stride;
    }
  }
  return out;
}
