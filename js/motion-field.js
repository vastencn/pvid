// Coarse-to-fine dense optical flow, occlusion detection, and motion-layer visualization.

'use strict';

((app) => {
  const state = app.state;
  const { cfg } = state;
  const { clamp, TAU, yieldUI } = app.util;

  function blurScalar(src, w, h, r) {
    if (r <= 0) return src;
    const tmp = new Float32Array(w * h),
      out = new Float32Array(w * h),
      inv = 1 / (2 * r + 1);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = src[row] * (r + 1);
      for (let d = 1; d <= r; d++) acc += src[row + Math.min(w - 1, d)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc * inv;
        acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = tmp[x] * (r + 1);
      for (let d = 1; d <= r; d++) acc += tmp[Math.min(h - 1, d) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc * inv;
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }

  function weightedBlurFlow(vx, vy, confX, w, h, r, confY = confX) {
    const np = w * h,
      wx = new Float32Array(np),
      wy = new Float32Array(np);
    for (let i = 0; i < np; i++) {
      wx[i] = vx[i] * confX[i];
      wy[i] = vy[i] * confY[i];
    }
    const bx = blurScalar(wx, w, h, r),
      by = blurScalar(wy, w, h, r),
      cx = blurScalar(confX, w, h, r),
      cy = confY === confX ? cx : blurScalar(confY, w, h, r),
      ox = new Float32Array(np),
      oy = new Float32Array(np);
    for (let i = 0; i < np; i++) {
      if (cx[i] > 1e-5) ox[i] = bx[i] / cx[i];
      if (cy[i] > 1e-5) oy[i] = by[i] / cy[i];
    }
    return [ox, oy];
  }

  function downsample2x(mImg) {
    const w2 = Math.ceil(mImg.w / 2),
      h2 = Math.ceil(mImg.h / 2),
      raw = new Uint8ClampedArray(w2 * h2 * 4),
      rgb = new Uint8ClampedArray(w2 * h2 * 4);
    for (let y = 0; y < h2; y++) {
      const y0 = y * 2,
        y1 = Math.min(mImg.h - 1, y0 + 1);
      for (let x = 0; x < w2; x++) {
        const x0 = x * 2,
          x1 = Math.min(mImg.w - 1, x0 + 1),
          k00 = (y0 * mImg.w + x0) * 4,
          k10 = (y0 * mImg.w + x1) * 4,
          k01 = (y1 * mImg.w + x0) * 4,
          k11 = (y1 * mImg.w + x1) * 4,
          dst = (y * w2 + x) * 4;
        for (let c = 0; c < 3; c++) {
          raw[dst + c] = (mImg.raw[k00 + c] + mImg.raw[k10 + c] + mImg.raw[k01 + c] + mImg.raw[k11 + c]) >> 2;
          rgb[dst + c] = (mImg.rgb[k00 + c] + mImg.rgb[k10 + c] + mImg.rgb[k01 + c] + mImg.rgb[k11 + c]) >> 2;
        }
        raw[dst + 3] = rgb[dst + 3] = 255;
      }
    }
    return { w: w2, h: h2, raw, rgb };
  }

  function patchCost(a, b, x1, y1, x2, y2, rad, gray) {
    const w = a.w,
      h = a.h;
    if (x2 < 0 || x2 >= w || y2 < 0 || y2 >= h) return Infinity;
    if (Math.min(x1, x2, y1, y2) >= rad && Math.max(x1, x2) + rad < w && Math.max(y1, y2) + rad < h) {
      const size = rad * 2 + 1;
      let err = 0;
      for (let y = -rad; y <= rad; y++) {
        let k1 = ((y1 + y) * w + x1 - rad) * 4;
        let k2 = ((y2 + y) * w + x2 - rad) * 4;
        for (let x = 0; x < size; x++, k1 += 4, k2 += 4) {
          const dr = a.rgb[k1] - b.rgb[k2];
          if (gray) err += dr * dr * 3;
          else {
            const dg = a.rgb[k1 + 1] - b.rgb[k2 + 1];
            const db = a.rgb[k1 + 2] - b.rgb[k2 + 2];
            err += dr * dr + dg * dg + db * db;
          }
        }
      }
      return err / (size * size);
    }
    let err = 0,
      cnt = 0;
    if (gray) {
      for (let dy = -rad; dy <= rad; dy++) {
        const py1 = clamp(y1 + dy, 0, h - 1) * w,
          py2 = clamp(y2 + dy, 0, h - 1) * w;
        for (let dx = -rad; dx <= rad; dx++) {
          const d = a.rgb[(py1 + clamp(x1 + dx, 0, w - 1)) * 4] - b.rgb[(py2 + clamp(x2 + dx, 0, w - 1)) * 4];
          err += d * d * 3;
          cnt++;
        }
      }
    } else {
      for (let dy = -rad; dy <= rad; dy++) {
        const py1 = clamp(y1 + dy, 0, h - 1) * w,
          py2 = clamp(y2 + dy, 0, h - 1) * w;
        for (let dx = -rad; dx <= rad; dx++) {
          const k1 = (py1 + clamp(x1 + dx, 0, w - 1)) * 4,
            k2 = (py2 + clamp(x2 + dx, 0, w - 1)) * 4,
            dr = a.rgb[k1] - b.rgb[k2],
            dg = a.rgb[k1 + 1] - b.rgb[k2 + 1],
            db = a.rgb[k1 + 2] - b.rgb[k2 + 2];
          err += dr * dr + dg * dg + db * db;
          cnt++;
        }
      }
    }
    return err / cnt;
  }

  // Compute dense forward velocity (vx, vy in pixels) + occlusion [0..1] from mImgA to mImgB.
  function solveDirection(mImgA, mImgB, cutoff, maxShiftPx, gray) {
    const w = mImgA.w,
      h = mImgA.h,
      np = w * h,
      cA = downsample2x(mImgA),
      cB = downsample2x(mImgB),
      cw = cA.w,
      ch = cA.h,
      cnp = cw * ch,
      cVx = new Float32Array(cnp),
      cVy = new Float32Array(cnp),
      cConfX = new Float32Array(cnp),
      cConfY = new Float32Array(cnp),
      cSearch = Math.max(2, Math.min(14, Math.ceil(maxShiftPx * 0.5)));

    // Estimate coarse motion from textured patches and spread it into flat areas.
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const idx = y * cw + x,
          k = idx * 4,
          fg = gray ? cA.raw[k] : Math.max(cA.raw[k], cA.raw[k + 1], cA.raw[k + 2]);
        if (fg <= cutoff) continue;
        const kl = (y * cw + Math.max(0, x - 1)) * 4,
          kr = (y * cw + Math.min(cw - 1, x + 1)) * 4,
          ku = (Math.max(0, y - 1) * cw + x) * 4,
          kd = (Math.min(ch - 1, y + 1) * cw + x) * 4;
        let gradientX = 0,
          gradientY = 0;
        for (let channel = 0; channel < (gray ? 1 : 3); channel++) {
          gradientX += Math.abs(cA.rgb[kl + channel] - cA.rgb[kr + channel]);
          gradientY += Math.abs(cA.rgb[ku + channel] - cA.rgb[kd + channel]);
        }
        if (gradientX + gradientY < 8) continue;

        let bestDx = 0,
          bestDy = 0,
          bestCost = patchCost(cA, cB, x, y, x, y, 2, gray);
        const stride = cSearch > 6 ? 2 : 1;
        for (let dy = -cSearch; dy <= cSearch; dy += stride) {
          for (let dx = -cSearch; dx <= cSearch; dx += stride) {
            if (dx === 0 && dy === 0) continue;
            const cost = patchCost(cA, cB, x, y, x + dx, y + dy, 2, gray) + (dx * dx + dy * dy) * 1.1;
            if (cost < bestCost) {
              bestCost = cost;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
        if (stride > 1) {
          const bx = bestDx,
            by = bestDy;
          for (let dy = by - 1; dy <= by + 1; dy++) {
            for (let dx = bx - 1; dx <= bx + 1; dx++) {
              const cost = patchCost(cA, cB, x, y, x + dx, y + dy, 2, gray) + (dx * dx + dy * dy) * 1.1;
              if (cost < bestCost) {
                bestCost = cost;
                bestDx = dx;
                bestDy = dy;
              }
            }
          }
        }
        cVx[idx] = bestDx;
        cVy[idx] = bestDy;
        // Weight each component by gradients that constrain motion in its direction.
        const match = Math.max(0.05, 1 - bestCost / 28000);
        cConfX[idx] = Math.min(1, gradientX / 90) * match;
        cConfY[idx] = Math.min(1, gradientY / 90) * match;
      }
    }

    const radius = Math.max(4, Math.ceil(Math.min(cw, ch) / 4));
    const [sCx, sCy] = weightedBlurFlow(cVx, cVy, cConfX, cw, ch, radius, cConfY);

    // Level 0: Full-res refinement around upsampled coarse flow + photometric occlusion check
    const vx = new Float32Array(np),
      vy = new Float32Array(np),
      fConf = new Float32Array(np),
      occ = new Float32Array(np);

    for (let y = 0; y < h; y++) {
      const cy = Math.min(ch - 1, y >> 1);
      for (let x = 0; x < w; x++) {
        const idx = y * w + x,
          k = idx * 4,
          fgA = gray ? mImgA.raw[k] : Math.max(mImgA.raw[k], mImgA.raw[k + 1], mImgA.raw[k + 2]);
        if (fgA <= cutoff) continue;

        const cIdx = cy * cw + Math.min(cw - 1, x >> 1),
          initDx = Math.round(sCx[cIdx] * 2),
          initDy = Math.round(sCy[cIdx] * 2);

        let bestDx = initDx,
          bestDy = initDy,
          bestPhoto = Infinity,
          bestTotal = Infinity;
        for (let dy = initDy - 2; dy <= initDy + 2; dy++) {
          for (let dx = initDx - 2; dx <= initDx + 2; dx++) {
            const tx = x + dx,
              ty = y + dy;
            if (tx < 0 || tx >= w || ty < 0 || ty >= h) continue;
            const photo = patchCost(mImgA, mImgB, x, y, tx, ty, 2, gray),
              reg = ((dx - initDx) ** 2 + (dy - initDy) ** 2) * 2.5,
              tot = photo + reg;
            if (tot < bestTotal) {
              bestTotal = tot;
              bestPhoto = photo;
              bestDx = dx;
              bestDy = dy;
            }
          }
        }
        // Keep the propagated estimate when a flat patch cannot distinguish it from zero motion.
        const zeroPhoto = patchCost(mImgA, mImgB, x, y, x, y, 2, gray);
        if (zeroPhoto + 18 < bestPhoto) {
          bestPhoto = zeroPhoto;
          bestDx = 0;
          bestDy = 0;
        }

        const tx = clamp(x + bestDx, 0, w - 1),
          ty = clamp(y + bestDy, 0, h - 1),
          tk = (ty * w + tx) * 4,
          fgB = gray ? mImgB.raw[tk] : Math.max(mImgB.raw[tk], mImgB.raw[tk + 1], mImgB.raw[tk + 2]);

        // Occlusion occurs if target pixel vanished to black OR photometric patch residual spiked (e.g. door closed over orange)
        const photoNorm = Math.sqrt(bestPhoto / (3 * 65025));
        const occVal = fgB <= cutoff ? 1 : clamp((photoNorm - 0.16) / 0.24, 0, 1);
        occ[idx] = occVal;
        vx[idx] = bestDx;
        vy[idx] = bestDy;
        fConf[idx] = Math.max(0.05, 1 - occVal * 0.9);
      }
    }

    const [smoothVx, smoothVy] = weightedBlurFlow(vx, vy, fConf, w, h, 2);
    for (let i = 0; i < np; i++) {
      if (!fConf[i]) smoothVx[i] = smoothVy[i] = 0;
    }
    return { vx: smoothVx, vy: smoothVy, occ, confidence: fConf };
  }

  function computePairFlow(a, b, cutoff, maxShift, gray = state.grayMode) {
    const { w, h } = a;
    const forward = solveDirection(a, b, cutoff, maxShift, gray);
    const backward = solveDirection(b, a, cutoff, maxShift, gray);
    const occlusion = forward.occ;
    for (let i = 0; i < occlusion.length; i++) {
      if (!forward.confidence[i]) continue;
      const x = i % w,
        y = Math.floor(i / w);
      const dx = forward.vx[i],
        dy = forward.vy[i];
      const tx = Math.round(x + dx),
        ty = Math.round(y + dy);
      if (tx < 0 || tx >= w || ty < 0 || ty >= h) {
        occlusion[i] = 1;
        continue;
      }
      const target = ty * w + tx;
      if (!backward.confidence[target]) {
        occlusion[i] = 1;
        continue;
      }
      const consistencyError = Math.hypot(dx + backward.vx[target], dy + backward.vy[target]);
      const tolerance = 1.15 + 0.15 * Math.hypot(dx, dy);
      occlusion[i] = Math.max(occlusion[i], clamp((consistencyError - tolerance) / 2, 0, 1));
    }
    const smooth = blurScalar(occlusion, w, h, 1);
    for (let i = 0; i < occlusion.length; i++) {
      if (forward.confidence[i]) occlusion[i] = Math.max(occlusion[i], smooth[i]);
    }
    return { vx: forward.vx, vy: forward.vy, occ: occlusion };
  }

  function resizeMotionImage(image, w, h) {
    if (image.w === w && image.h === h) return image;
    const raw = new Uint8ClampedArray(w * h * 4);
    const rgb = new Uint8ClampedArray(raw.length);
    for (let y = 0; y < h; y++) {
      const sy = Math.min(image.h - 1, Math.floor(((y + 0.5) * image.h) / h));
      for (let x = 0; x < w; x++) {
        const sx = Math.min(image.w - 1, Math.floor(((x + 0.5) * image.w) / w));
        const i = (y * w + x) * 4;
        const j = (sy * image.w + sx) * 4;
        for (let channel = 0; channel < 4; channel++) {
          raw[i + channel] = image.raw[j + channel];
          rgb[i + channel] = image.rgb[j + channel];
        }
      }
    }
    return { w, h, raw, rgb };
  }

  const streamScratch = document.createElement('canvas');
  const velocityScale = 64;
  const maxNativeFlowBytes = 384 * 1024 * 1024;
  const maxSliceBytes = 128 * 1024 * 1024;

  function canvasFlowBuffer(source, w, h) {
    if (streamScratch.width !== w || streamScratch.height !== h) {
      streamScratch.width = w;
      streamScratch.height = h;
    }
    const context = streamScratch.getContext('2d', { willReadFrequently: true });
    context.drawImage(source, 0, 0, w, h);
    const raw = context.getImageData(0, 0, w, h).data;
    return { w, h, raw, rgb: raw };
  }

  async function frameFlowBuffer(frame, w, h) {
    const bitmap = await createImageBitmap(frame.image);
    try {
      return canvasFlowBuffer(bitmap, w, h);
    } finally {
      bitmap.close();
    }
  }

  async function buildStreamMotionField(stream, size, onProgress) {
    const resolution = cfg.flowRes;
    const step = clamp(Math.round(cfg.flowFrameStep), 1, 8);
    const scale = Math.min(1, resolution / Math.max(size.width, size.height));
    const w = Math.max(1, Math.round(size.width * scale));
    const h = Math.max(1, Math.round(size.height * scale));
    const total = Math.ceil((stream.length - 1) / step);
    if (total * w * h * 5 > maxNativeFlowBytes)
      throw Error(
        'The motion cache would exceed 384 MiB. Lower the motion field resolution or increase its frame step.',
      );
    const pairs = [];
    if (!total) return { w, h, resolution, step, pairs };

    const maxShift = clamp(Math.round(Math.hypot(w, h) * 0.055 * Math.sqrt(step)), 4, 30);
    let previous = await frameFlowBuffer(stream[0], w, h);
    for (let first = 0; first < stream.length - 1; first += step) {
      if (state.stop) throw Error('Cancelled');
      const end = Math.min(first + step, stream.length - 1);
      const next = await frameFlowBuffer(stream[end], w, h);
      if (state.stop) throw Error('Cancelled');
      // Solve once on source color. The active cutoff, gray mode, and masks gate the sliced field.
      const flow = computePairFlow(previous, next, 0, maxShift, false);
      pairs.push({
        t0: stream[first].at,
        t1: stream[end].at,
        vx: Int16Array.from(flow.vx, (v) => Math.round(v * velocityScale)),
        vy: Int16Array.from(flow.vy, (v) => Math.round(v * velocityScale)),
        occ: Uint8Array.from(flow.occ, (v) => Math.round(v * 255)),
      });
      previous = next;
      onProgress?.(pairs.length, total, w, h);
      await yieldUI();
    }
    if (state.stop) throw Error('Cancelled');
    return { w, h, resolution, step, pairs };
  }

  function isForeground(raw, index) {
    const k = index * 4;
    return (
      (state.grayMode
        ? app.images.luma(raw[k], raw[k + 1], raw[k + 2])
        : Math.max(raw[k], raw[k + 1], raw[k + 2])) > cfg.blackCutoff
    );
  }

  function integrateNativeFlow(frameIdx, field) {
    const { w, h, pairs } = field;
    const start = state.frames[frameIdx],
      end = state.frames[frameIdx + 1];
    const tStart = start.nativeAt,
      tEnd = end.nativeAt;
    const result = {
      w,
      h,
      vx: new Float32Array(w * h),
      vy: new Float32Array(w * h),
      occ: new Float32Array(w * h),
    };
    const overlaps = [];
    for (const pair of pairs) {
      if (pair.t0 >= tEnd) break;
      if (pair.t1 <= tStart) continue;
      const duration = pair.t1 - pair.t0;
      overlaps.push({
        pair,
        from: Math.max(0, (tStart - pair.t0) / duration),
        to: Math.min(1, (tEnd - pair.t0) / duration),
      });
    }
    if (!overlaps.length) return result;

    function maskedPixels(frame, index) {
      const source = app.images.activeFrameImg(frame);
      const masked = app.masks.compositeMaskedSource(source, index, w, h, true);
      return canvasFlowBuffer(masked, w, h).raw;
    }

    const source = maskedPixels(start, frameIdx);
    const target = maskedPixels(end, frameIdx + 1);
    const indexAt = (x, y) => clamp(Math.round(y), 0, h - 1) * w + clamp(Math.round(x), 0, w - 1);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!isForeground(source, i)) continue;
        let cx = x,
          cy = y,
          occlusion = 0;
        for (const { pair, from, to } of overlaps) {
          let index = indexAt(cx, cy);
          // For a start inside a stepped pair, estimate its position at that pair's first frame.
          if (from > 0) {
            for (let attempt = 0; attempt < 2; attempt++)
              index = indexAt(
                cx - (pair.vx[index] * from) / velocityScale,
                cy - (pair.vy[index] * from) / velocityScale,
              );
          }
          const weight = to - from;
          const occ = pair.occ[index] / 255;
          occlusion = Math.max(occlusion, to === 1 ? occ : occ * weight);
          if (occlusion > 0.75) break;
          cx = clamp(cx + (pair.vx[index] * weight) / velocityScale, 0, w - 1);
          cy = clamp(cy + (pair.vy[index] * weight) / velocityScale, 0, h - 1);
        }
        result.vx[i] = (cx - x) / Math.max(1, w - 1);
        result.vy[i] = (cy - y) / Math.max(1, h - 1);
        result.occ[i] = isForeground(target, indexAt(cx, cy)) ? occlusion : 1;
      }
    }
    return result;
  }

  let flowCacheRevision, cachedFrames, cachedNativeFlow;
  let sliceBytes = 0;
  const slicedFields = new Map();

  function clearSliceCache() {
    slicedFields.clear();
    sliceBytes = 0;
    cachedFrames = cachedNativeFlow = renderedFlow = null;
  }

  function cacheSlice(index, field) {
    const bytes = field.vx.byteLength + field.vy.byteLength + field.occ.byteLength;
    while (sliceBytes + bytes > maxSliceBytes && slicedFields.size) {
      const oldest = slicedFields.keys().next().value;
      const removed = slicedFields.get(oldest);
      sliceBytes -= removed.vx.byteLength + removed.vy.byteLength + removed.occ.byteLength;
      slicedFields.delete(oldest);
    }
    slicedFields.set(index, field);
    sliceBytes += bytes;
    return field;
  }

  function ensureFrameFlow(frameIdx) {
    const nf = state.frames.length;
    if (nf < 2 || frameIdx < 0 || frameIdx >= nf - 1) return null;
    const revKey = [
      state.editRevision,
      state.grayMode,
      cfg.flowRes,
      cfg.blackCutoff,
      ...(state.nativeFlow ? [] : [cfg.sourceBlur, cfg.saturation, cfg.contrast, cfg.maxTravel, state.refW]),
    ].join(':');
    if (
      cachedFrames !== state.frames ||
      cachedNativeFlow !== state.nativeFlow ||
      flowCacheRevision !== revKey
    ) {
      clearSliceCache();
      cachedFrames = state.frames;
      cachedNativeFlow = state.nativeFlow;
      flowCacheRevision = revKey;
    }
    const cached = slicedFields.get(frameIdx);
    if (cached) {
      slicedFields.delete(frameIdx);
      slicedFields.set(frameIdx, cached);
      return cached;
    }
    const frame = state.frames[frameIdx];
    if (
      state.nativeFlow &&
      Number.isFinite(frame.nativeAt) &&
      Number.isFinite(state.frames[frameIdx + 1].nativeAt)
    ) {
      return cacheSlice(frameIdx, integrateNativeFlow(frameIdx, state.nativeFlow));
    }

    const chain = [];
    const sImg = app.images.activeFrameImg(frame);
    if (!sImg) return null;
    const resolution = cfg.flowRes || 320;
    chain.push(app.motion.getMotionImg(sImg, frameIdx, true, resolution));
    const samples = state.frames[frameIdx + 1].motionSamples || [];
    const step = Math.max(1, Math.ceil(samples.length / 3));
    for (let s = 0; s < samples.length; s += step) {
      const smp = samples[s],
        im = (state.grayMode ? smp.imgGray : smp.imgColor) || smp.img;
      if (im) chain.push(app.motion.getMotionImg(im, frameIdx + 1, false, resolution));
    }
    const eImg = app.images.activeFrameImg(state.frames[frameIdx + 1]);
    if (!eImg) return null;
    chain.push(app.motion.getMotionImg(eImg, frameIdx + 1, true, resolution));

    const scale = Math.min(1, resolution / Math.max(chain[0].w, chain[0].h));
    const w = Math.max(1, Math.round(chain[0].w * scale)),
      h = Math.max(1, Math.round(chain[0].h * scale)),
      np = w * h,
      diag = Math.hypot(w, h),
      maxStepPx = Math.max(3, ((cfg.maxTravel / 100) * diag) / Math.max(1, chain.length - 1));

    const totalVx = new Float32Array(np),
      totalVy = new Float32Array(np),
      totalOcc = new Float32Array(np);

    const analysis = chain.map((image) => resizeMotionImage(image, w, h));
    const subFlows = [];
    for (let c = 0; c < analysis.length - 1; c++) {
      subFlows.push(computePairFlow(analysis[c], analysis[c + 1], cfg.blackCutoff, maxStepPx));
    }

    // Integrate sub-step flow trajectories from keyframe i to keyframe i + 1
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = y * w + x;
        const k = idx * 4;
        const raw = analysis[0].raw;
        if (Math.max(raw[k], raw[k + 1], raw[k + 2]) <= cfg.blackCutoff) continue;
        let cx = x,
          cy = y,
          maxOcc = 0;
        for (let s = 0; s < subFlows.length; s++) {
          const sf = subFlows[s],
            ix = clamp(Math.round(cx), 0, w - 1),
            iy = clamp(Math.round(cy), 0, h - 1),
            si = iy * w + ix;
          if (sf.occ[si] > maxOcc) maxOcc = sf.occ[si];
          if (maxOcc > 0.75) break;
          cx = clamp(cx + sf.vx[si], 0, w - 1);
          cy = clamp(cy + sf.vy[si], 0, h - 1);
        }
        totalVx[idx] = (cx - x) / Math.max(1, w - 1);
        totalVy[idx] = (cy - y) / Math.max(1, h - 1);
        totalOcc[idx] = maxOcc;
      }
    }

    return cacheSlice(frameIdx, { w, h, vx: totalVx, vy: totalVy, occ: totalOcc });
  }

  async function computeAllFrameFlows() {
    const nf = state.frames.length;
    if (nf < 2 || state.nativeFlow) return;
    const length = Math.min(cfg.flowRes || 320, Math.max(state.sourceW, state.sourceH));
    const estimatedBytes =
      ((nf - 1) * length * length * 12 * Math.min(state.sourceW, state.sourceH)) /
      Math.max(state.sourceW, state.sourceH);
    if (estimatedBytes > maxSliceBytes) return;
    for (let i = 0; i < nf - 1 && !state.stop; i++) {
      ensureFrameFlow(i);
      await yieldUI();
    }
  }

  // Sample normalized velocity & occlusion at normalized (x, y) in [0..1] (top-down image coords)
  function sampleFlow(frameIdx, nx, ny) {
    const nf = state.frames.length;
    if (nf < 2) return null;
    const ff = ensureFrameFlow(frameIdx);
    if (!ff) return null;
    const ix = clamp(Math.round(nx * (ff.w - 1)), 0, ff.w - 1),
      iy = clamp(Math.round(ny * (ff.h - 1)), 0, ff.h - 1),
      k = iy * ff.w + ix;
    return { vx: ff.vx[k], vy: ff.vy[k], occ: ff.occ[k] };
  }

  // Integrate a blob's trajectory across [startFrame .. endFrame] using the precomputed dense Motion Layer.
  function traceTrajectory(startFrame, endFrame, startXNorm, startYNorm) {
    if (startFrame >= endFrame) return null;
    let cx = startXNorm,
      cy = startYNorm,
      maxOcc = 0;
    for (let f = startFrame; f < endFrame; f++) {
      const s = sampleFlow(f, cx, cy);
      if (!s) return null;
      if (s.occ > maxOcc) maxOcc = s.occ;
      if (s.occ > 0.72) return { x: cx, y: cy, occluded: true, occludedAt: f, occ: maxOcc };
      cx = clamp(cx + s.vx, 0, 1);
      cy = clamp(cy + s.vy, 0, 1);
    }
    return { x: cx, y: cy, occluded: false, occludedAt: -1, occ: maxOcc };
  }

  const flowScratch = document.createElement('canvas');
  let renderedFlow;

  function hsvToRgb(h, s, v) {
    const i = Math.floor(h * 6),
      f = h * 6 - i,
      p = v * (1 - s),
      q = v * (1 - f * s),
      t = v * (1 - (1 - f) * s);
    switch (i % 6) {
      case 0:
        return [v * 255, t * 255, p * 255];
      case 1:
        return [q * 255, v * 255, p * 255];
      case 2:
        return [p * 255, v * 255, t * 255];
      case 3:
        return [p * 255, q * 255, v * 255];
      case 4:
        return [t * 255, p * 255, v * 255];
      default:
        return [v * 255, p * 255, q * 255];
    }
  }

  function renderMotionOverlay(frameIdx = state.selected) {
    const ff = ensureFrameFlow(frameIdx);
    if (!ff) return null;
    if (renderedFlow === ff) return flowScratch;
    renderedFlow = ff;
    const { w, h, vx, vy, occ } = ff;
    if (flowScratch.width !== w || flowScratch.height !== h) {
      flowScratch.width = w;
      flowScratch.height = h;
    }
    const ctx = flowScratch.getContext('2d'),
      im = ctx.createImageData(w, h),
      d = im.data;
    for (let i = 0; i < w * h; i++) {
      const dx = vx[i],
        dy = vy[i],
        mag = Math.hypot(dx, dy),
        oc = occ[i],
        k = i * 4;
      if (oc > 0.55) {
        // Magenta highlight marks disappearing / occluded regions (e.g. closing door covering orange)
        d[k] = 255;
        d[k + 1] = 36;
        d[k + 2] = 160;
        d[k + 3] = Math.round(clamp(oc * 235, 0, 235));
      } else if (mag > 0.004) {
        const angle = (Math.atan2(dy, dx) + Math.PI) / TAU,
          val = clamp(mag * 14, 0.25, 1),
          [r, g, b] = hsvToRgb(angle, 0.92, val);
        d[k] = r;
        d[k + 1] = g;
        d[k + 2] = b;
        d[k + 3] = Math.round(clamp(val * 220, 70, 225));
      }
    }
    ctx.putImageData(im, 0, 0);

    return flowScratch;
  }

  function drawMotionOverlay(context, width, height, frameIdx = state.selected) {
    const color = renderMotionOverlay(frameIdx);
    if (!color) return;
    const { w, h, vx, vy, occ } = ensureFrameFlow(frameIdx);
    const step = cfg.flowArrowStep;
    const head = Math.max(3.5, step * 0.24);
    context.save();
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = 'high';
    context.globalAlpha = 0.78;
    context.drawImage(color, 0, 0, width, height);
    context.globalAlpha = 1;
    context.strokeStyle = 'rgba(255, 255, 255, 0.94)';
    context.lineWidth = Math.max(1.2, width / 600);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    for (let y = step / 2; y < height; y += step) {
      for (let x = step / 2; x < width; x += step) {
        const ix = Math.round((x / width) * (w - 1)),
          iy = Math.round((y / height) * (h - 1));
        const i = iy * w + ix;
        if (occ[i] > 0.6) continue;
        const dx = vx[i] * width,
          dy = vy[i] * height;
        const length = Math.hypot(dx, dy);
        if (length < 1.2) continue;
        const scale = Math.min(1.15, (step * 1.65) / length);
        const ex = x + dx * scale,
          ey = y + dy * scale;
        const angle = Math.atan2(dy, dx);
        context.moveTo(x, y);
        context.lineTo(ex, ey);
        context.lineTo(ex - head * Math.cos(angle - 0.52), ey - head * Math.sin(angle - 0.52));
        context.moveTo(ex, ey);
        context.lineTo(ex - head * Math.cos(angle + 0.52), ey - head * Math.sin(angle + 0.52));
      }
    }
    context.stroke();
    context.restore();
  }

  app.motionField = {
    buildStreamMotionField,
    clearSliceCache,
    ensureFrameFlow,
    computeAllFrameFlows,
    sampleFlow,
    traceTrajectory,
    renderMotionOverlay,
    drawMotionOverlay,
  };
})(SwarmBaker);
