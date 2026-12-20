// Intermediate frame sampling, motion analysis, and tracking.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { clamp, yieldUI } = app.util;

  let motionCacheKey = '',
    motionImgCache = new WeakMap();

  function activeMotionSampleImg(o) {
    return o ? (state.grayMode ? o.imgGray : o.imgColor) || o.img : null;
  }

  function getMotionImg(img, frameIdx, includeFramePaint = false, maxSide = 256) {
    if (!img) return null;
    const key = `${cfg.sourceBlur}_${cfg.saturation}_${cfg.contrast}_${state.grayMode ? 1 : 0}_${state.refW}_${state.editRevision}`;
    if (key !== motionCacheKey) {
      motionCacheKey = key;
      motionImgCache = new WeakMap();
    }
    let sub = motionImgCache.get(img);
    if (!sub) {
      sub = new Map();
      motionImgCache.set(img, sub);
    }
    const subKey = `${frameIdx}:${includeFramePaint}:${maxSide}`;
    let m = sub.get(subKey);
    if (!m) {
      const masked = app.masks.compositeMaskedSource(img, frameIdx, img.width, img.height, includeFramePaint);
      m = motionImage(masked, maxSide);
      sub.set(subKey, m);
    }
    return m;
  }

  function spanSamples(start, end) {
    const out = [];
    for (let j = start + 1; j <= end; j++) {
      for (const o of state.frames[j].motionSamples || [])
        out.push({
          t: (j - 1 - start + o.t) / (end - start),
          ...getMotionImg(activeMotionSampleImg(o), j, false),
        });
      const fImg = app.images.activeFrameImg(state.frames[j]);
      if (j < end && fImg) out.push({ t: (j - start) / (end - start), ...getMotionImg(fImg, j, true) });
    }
    return out;
  }

  // Measure persistence and variance across the clip to guide stagger tier allocation.
  async function analyzeClipSpatiotemporal() {
    state.clipPersistMap = null;
    state.clipTempVarMap = null;
    if (state.frames.length < 2 || !cfg.multiPass) return;
    const d = app.renderer.dimensions(),
      w = cfg.blurMode ? d.bw : d.w,
      h = cfg.blurMode ? d.bh : d.h,
      np = w * h,
      nf = state.frames.length;
    const meanR = new Float32Array(np),
      meanG = new Float32Array(np),
      meanB = new Float32Array(np);
    const m2 = new Float32Array(np),
      fgCount = new Uint16Array(np);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    const sat = state.grayMode ? 0 : cfg.saturation;

    for (let fIdx = 0; fIdx < nf; fIdx++) {
      const srcImg = app.images.activeFrameImg(state.frames[fIdx]);
      if (!srcImg) continue;
      const masked = app.masks.compositeMaskedSource(srcImg, fIdx, state.sourceW, state.sourceH, true);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, w, h);
      ctx.filter = `blur(${cfg.sourceBlur}px) saturate(${sat}) contrast(${cfg.contrast})`;
      ctx.drawImage(masked, 0, 0, w, h);
      ctx.filter = 'none';
      const p = ctx.getImageData(0, 0, w, h).data;
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const si = (y * w + x) * 4,
            gi = (h - 1 - y) * w + x;
          const r = state.grayMode ? app.images.luma(p[si], p[si + 1], p[si + 2]) : p[si];
          const g = state.grayMode ? r : p[si + 1],
            b = state.grayMode ? r : p[si + 2];
          if (Math.max(r, g, b) > cfg.blackCutoff) fgCount[gi]++;
          const k = fIdx + 1;
          const dr = r - meanR[gi],
            dg = g - meanG[gi],
            db = b - meanB[gi];
          meanR[gi] += dr / k;
          meanG[gi] += dg / k;
          meanB[gi] += db / k;
          m2[gi] += dr * (r - meanR[gi]) + dg * (g - meanG[gi]) + db * (b - meanB[gi]);
        }
      if (fIdx % 12 === 11) await yieldUI();
    }
    state.clipPersistMap = new Float32Array(np);
    state.clipTempVarMap = new Float32Array(np);
    for (let i = 0; i < np; i++) {
      const std = Math.sqrt(m2[i] / Math.max(1, nf * 3)) / 255; // 0..1 temporal fluctuation
      const v = clamp(std * 3.4, 0, 1);
      const fgFrac = fgCount[i] / nf;
      state.clipTempVarMap[i] = v;
      state.clipPersistMap[i] = fgFrac > 0.55 ? clamp(fgFrac * (1 - v * 0.85), 0, 1) : 0;
    }
  }

  // Track translation and scale along the sampled motion path.
  function advectBlobAlongSamples(originRec, blobId, nBlobs, chainImgs, cutoff, maxTravelPct, traj = null) {
    if (!originRec[2] || !originRec[3] || !chainImgs.length) return null;
    const w0 = chainImgs[0].w,
      h0 = chainImgs[0].h,
      diag = Math.hypot(w0, h0);
    const maxTotalPx = (maxTravelPct / 100) * diag;
    if (maxTotalPx < 0.75) return null;

    const startX = (originRec[0] / 65535) * (w0 - 1),
      startY = (1 - originRec[1] / 65535) * (h0 - 1);
    let curX = startX,
      curY = startY;
    const baseRNorm = (originRec[2] / 255) * cfg.maxRadius;
    const patchR = clamp(Math.round(baseRNorm * Math.min(w0, h0) * 0.32), 2, 6);
    let resolvedByFlow = false;

    if (traj && !traj.occluded) {
      const predX = traj.x * (w0 - 1),
        predY = (1 - traj.y) * (h0 - 1);
      if (Math.hypot(predX - startX, predY - startY) <= maxTotalPx + 1) {
        const last = chainImgs[chainImgs.length - 1];
        let bestX = Math.round(predX),
          bestY = Math.round(predY),
          bestErr = Infinity;
        for (let dy = -2; dy <= 2; dy++) {
          for (let dx = -2; dx <= 2; dx++) {
            const tx = clamp(Math.round(predX) + dx, 0, w0 - 1),
              ty = clamp(Math.round(predY) + dy, 0, h0 - 1),
              ck = (ty * w0 + tx) * 4,
              fgVal = state.grayMode
                ? last.raw[ck]
                : Math.max(last.raw[ck], last.raw[ck + 1], last.raw[ck + 2]);
            if (fgVal <= cutoff || Math.hypot(tx - startX, ty - startY) > maxTotalPx + 0.5) continue;
            let err = (dx * dx + dy * dy) * 3;
            for (let py = -patchR; py <= patchR; py += 2) {
              const sy1 = clamp(Math.round(startY) + py, 0, h0 - 1) * w0,
                sy2 = clamp(ty + py, 0, h0 - 1) * w0;
              for (let px = -patchR; px <= patchR; px += 2) {
                const k1 = (sy1 + clamp(Math.round(startX) + px, 0, w0 - 1)) * 4,
                  k2 = (sy2 + clamp(tx + px, 0, w0 - 1)) * 4,
                  dr = chainImgs[0].rgb[k1] - last.rgb[k2],
                  dg = chainImgs[0].rgb[k1 + 1] - last.rgb[k2 + 1],
                  db = chainImgs[0].rgb[k1 + 2] - last.rgb[k2 + 2];
                err += dr * dr + dg * dg + db * db;
              }
            }
            if (err < bestErr) {
              bestErr = err;
              bestX = tx;
              bestY = ty;
            }
          }
        }
        if (Number.isFinite(bestErr)) {
          curX = bestX;
          curY = bestY;
          resolvedByFlow = true;
        }
      }
    }

    const stepCap = Math.max(2, Math.ceil((maxTotalPx / Math.max(1, chainImgs.length - 1)) * 1.35));

    for (let s = 0; !resolvedByFlow && s < chainImgs.length - 1; s++) {
      const prev = chainImgs[s],
        next = chainImgs[s + 1],
        w = prev.w,
        h = prev.h;
      const ix = clamp(Math.round(curX), 0, w - 1),
        iy = clamp(Math.round(curY), 0, h - 1);
      let bestDx = 0,
        bestDy = 0,
        bestCost = Infinity;
      const stride = stepCap > 6 ? 2 : 1;
      const evalOffset = (dx, dy) => {
        const tx = ix + dx,
          ty = iy + dy;
        if (tx < 0 || tx >= w || ty < 0 || ty >= h) return Infinity;
        if (Math.hypot(tx - startX, ty - startY) > maxTotalPx + 0.5) return Infinity;
        const ck = (ty * w + tx) * 4;
        const fgVal = state.grayMode
          ? next.raw[ck]
          : Math.max(next.raw[ck], next.raw[ck + 1], next.raw[ck + 2]);
        if (fgVal <= cutoff) return Infinity;
        let err = 0,
          cnt = 0;
        if (state.grayMode) {
          for (let py = -patchR; py <= patchR; py += 2) {
            const sy1 = clamp(iy + py, 0, h - 1),
              sy2 = clamp(ty + py, 0, h - 1);
            for (let px = -patchR; px <= patchR; px += 2) {
              const sx1 = clamp(ix + px, 0, w - 1),
                sx2 = clamp(tx + px, 0, w - 1);
              const dyVal = prev.rgb[(sy1 * w + sx1) * 4] - next.rgb[(sy2 * w + sx2) * 4];
              err += dyVal * dyVal * 3;
              cnt++;
            }
          }
        } else {
          for (let py = -patchR; py <= patchR; py += 2) {
            const sy1 = clamp(iy + py, 0, h - 1),
              sy2 = clamp(ty + py, 0, h - 1);
            for (let px = -patchR; px <= patchR; px += 2) {
              const sx1 = clamp(ix + px, 0, w - 1),
                sx2 = clamp(tx + px, 0, w - 1);
              const k1 = (sy1 * w + sx1) * 4,
                k2 = (sy2 * w + sx2) * 4;
              const dr = prev.rgb[k1] - next.rgb[k2],
                dg = prev.rgb[k1 + 1] - next.rgb[k2 + 1],
                db = prev.rgb[k1 + 2] - next.rgb[k2 + 2];
              err += dr * dr + dg * dg + db * db;
              cnt++;
            }
          }
        }
        return err / Math.max(1, cnt) + (dx * dx + dy * dy) * 0.35;
      };
      for (let dy = -stepCap; dy <= stepCap; dy += stride)
        for (let dx = -stepCap; dx <= stepCap; dx += stride) {
          const c = evalOffset(dx, dy);
          if (c < bestCost) {
            bestCost = c;
            bestDx = dx;
            bestDy = dy;
          }
        }
      if (stride > 1) {
        const cx = bestDx,
          cy = bestDy;
        for (let dy = cy - 1; dy <= cy + 1; dy++)
          for (let dx = cx - 1; dx <= cx + 1; dx++) {
            const c = evalOffset(dx, dy);
            if (c < bestCost) {
              bestCost = c;
              bestDx = dx;
              bestDy = dy;
            }
          }
      }
      if (!Number.isFinite(bestCost)) return null;
      curX = clamp(ix + bestDx, 0, w - 1);
      curY = clamp(iy + bestDy, 0, h - 1);
    }

    const nx = w0 > 1 ? curX / (w0 - 1) : 0.5,
      ny = h0 > 1 ? 1 - curY / (h0 - 1) : 0.5;
    if (!app.candidates.isForeground(nx, ny)) return null;

    // Estimate local scale expansion/contraction for growing/shrinking features
    let nextR = baseRNorm;
    if (cfg.radiusPolicy !== 'uniform') {
      const first = chainImgs[0],
        last = chainImgs[chainImgs.length - 1];
      let bestScale = 1,
        bestScaleErr = Infinity;
      for (const sc of [0.85, 1.0, 1.18]) {
        let err = 0,
          cnt = 0;
        for (let py = -patchR; py <= patchR; py += 2)
          for (let px = -patchR; px <= patchR; px += 2) {
            const x1 = clamp(Math.round(startX + px), 0, w0 - 1),
              y1 = clamp(Math.round(startY + py), 0, h0 - 1);
            const x2 = clamp(Math.round(curX + px * sc), 0, w0 - 1),
              y2 = clamp(Math.round(curY + py * sc), 0, h0 - 1);
            const k1 = (y1 * w0 + x1) * 4,
              k2 = (y2 * w0 + x2) * 4;
            const dr = first.rgb[k1] - last.rgb[k2],
              dg = first.rgb[k1 + 1] - last.rgb[k2 + 1],
              db = first.rgb[k1 + 2] - last.rgb[k2 + 2];
            err += dr * dr + dg * dg + db * db;
            cnt++;
          }
        const scoreSc = err / Math.max(1, cnt) + (sc !== 1 ? 18 : 0);
        if (scoreSc < bestScaleErr) {
          bestScaleErr = scoreSc;
          bestScale = sc;
        }
      }
      const [mn, mx] = app.stagger.tierRadiusRange(app.stagger.tierIndexOf(blobId, nBlobs));
      nextR = clamp(baseRNorm * bestScale, mn, mx);
    }
    const adv = app.candidates.record(nx, ny, nextR, app.candidates.pixel(nx, ny, nextR * 0.65));
    return adv[2] && adv[3] ? adv : null;
  }

  function motionImage(img, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(img.width, img.height)),
      w = Math.max(1, Math.round(img.width * scale)),
      h = Math.max(1, Math.round(img.height * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const raw = ctx.getImageData(0, 0, w, h).data;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    const sat = state.grayMode ? 0 : cfg.saturation;
    ctx.filter = `blur(${(cfg.sourceBlur * w) / Math.max(1, state.refW)}px) saturate(${sat}) contrast(${cfg.contrast})`;
    ctx.drawImage(img, 0, 0, w, h);
    const rgb = ctx.getImageData(0, 0, w, h).data;
    if (state.grayMode) {
      for (let i = 0; i < rgb.length; i += 4) {
        const ry = app.images.luma(raw[i], raw[i + 1], raw[i + 2]),
          py = app.images.luma(rgb[i], rgb[i + 1], rgb[i + 2]);
        raw[i] = raw[i + 1] = raw[i + 2] = ry;
        rgb[i] = rgb[i + 1] = rgb[i + 2] = py;
      }
    }
    return { w, h, raw, rgb };
  }

  function travelPercent(a, b, w, h) {
    return (100 * Math.hypot(((b[0] - a[0]) * w) / 65535, ((b[1] - a[1]) * h) / 65535)) / Math.hypot(w, h);
  }

  function motionEvidence(a, b, samples, sensitivity, cutoff, maxTravel = 100, width = 1, height = 1) {
    if (!a[2] || !b[2]) return { valid: true, cost: 0, reason: 'inactive' };
    const dx = b[0] - a[0],
      dy = b[1] - a[1],
      distance = travelPercent(a, b, width, height);
    if (distance > maxTravel + 1e-9) return { valid: false, cost: 1, reason: 'distance', distance };
    if ((dx === 0 && dy === 0) || sensitivity <= 0 || !samples.length)
      return { valid: true, cost: 0, distance };
    const ca = app.images.unpackRGB(a[3]),
      cb = app.images.unpackRGB(b[3]),
      ya = app.images.luma(...ca),
      yb = app.images.luma(...cb);
    let worst = 0;
    for (const { t, w, h, raw, rgb } of samples) {
      const x = ((a[0] + dx * t) / 65535) * (w - 1),
        y = (1 - (a[1] + dy * t) / 65535) * (h - 1);
      const radius = Math.max(1, Math.min(4, Math.round(Math.min(w, h) * 0.018)));
      let best = 1,
        fg = 0,
        total = 0;
      if (state.grayMode) {
        const expY = ya + (yb - ya) * t;
        for (let j = -radius; j <= radius; j++)
          for (let i = -radius; i <= radius; i++) {
            if (i * i + j * j > radius * radius) continue;
            const xx = clamp(Math.round(x) + i, 0, w - 1),
              yy = clamp(Math.round(y) + j, 0, h - 1),
              k = (yy * w + xx) * 4;
            total++;
            if (raw[k] <= cutoff) continue;
            fg++;
            best = Math.min(best, Math.abs(rgb[k] - expY) / 255);
          }
      } else {
        const expected = ca.map((v, j) => v + (cb[j] - v) * t);
        for (let j = -radius; j <= radius; j++)
          for (let i = -radius; i <= radius; i++) {
            if (i * i + j * j > radius * radius) continue;
            const xx = clamp(Math.round(x) + i, 0, w - 1),
              yy = clamp(Math.round(y) + j, 0, h - 1),
              k = (yy * w + xx) * 4;
            total++;
            if (Math.max(raw[k], raw[k + 1], raw[k + 2]) <= cutoff) continue;
            fg++;
            let e = 0;
            for (let ch = 0; ch < 3; ch++) e += (rgb[k + ch] - expected[ch]) ** 2;
            best = Math.min(best, Math.sqrt(e / (3 * 65025)));
          }
      }
      const cost = fg ? Math.min(1, 0.85 * best + 0.15 * (1 - fg / total)) : 1;
      worst = Math.max(worst, cost);
    }
    return {
      valid: worst <= 1 - 0.8 * sensitivity,
      cost: worst,
      reason: worst <= 1 - 0.8 * sensitivity ? 'accepted' : 'evidence',
      distance,
    };
  }

  function validateTransitions(
    anchor,
    data,
    samples,
    sensitivity,
    cutoff,
    foregroundTest,
    maxTravel = 100,
    width = 1,
    height = 1,
    relocated = null,
    preserveBirths = null,
  ) {
    let rejected = 0,
      checked = 0,
      distanceRejected = 0,
      evidenceRejected = 0,
      endpointRejected = 0;
    const n = data.length / 4,
      nf = state.frames.length,
      flags = (state.frames[state.selected].flags = new Uint8Array(n)),
      cache = new Map();
    for (let k = 0; k < data.length; k += 4) {
      const id = k / 4;
      if (!app.stagger.scheduled(id, state.selected, state.bakedGroups, state.bakedMaxGroups, nf, n)) {
        data.set(anchor.subarray(k, k + 4), k);
        continue;
      }
      const start = app.stagger.startOfTarget(
        id,
        state.selected,
        state.bakedGroups,
        state.bakedMaxGroups,
        nf,
        n,
      );
      const span = Math.max(1, state.selected - start);
      const originData = state.frames[start]?.data || anchor;
      const a = originData.subarray(k, k + 4),
        b = data.subarray(k, k + 4);
      if (!b[2] || (!a[2] && !preserveBirths?.[id])) {
        data.fill(0, k, k + 4);
        continue;
      }
      if (!foregroundTest(b[0] / 65535, b[1] / 65535)) {
        endpointRejected++;
        rejected++;
        data.fill(0, k, k + 4);
        continue;
      }
      if (!a[2]) continue;
      if (a[0] !== b[0] || a[1] !== b[1]) {
        checked++;
        if (relocated?.[id]) flags[id] = 1;
      }
      if (!samples && !cache.has(start)) cache.set(start, spanSamples(start, state.selected));
      const allowedTravel = maxTravel === cfg.maxTravel ? app.stagger.spanMaxTravel(span) : maxTravel;
      const evidence = motionEvidence(
        a,
        b,
        samples || cache.get(start),
        sensitivity,
        cutoff,
        allowedTravel,
        width,
        height,
      );
      if (!evidence.valid) {
        if (evidence.reason === 'distance') distanceRejected++;
        else evidenceRejected++;
        flags[id] = 1;
        rejected++;
      }
    }
    return { rejected, checked, distanceRejected, evidenceRejected, endpointRejected };
  }

  app.motion = {
    getMotionImg,
    spanSamples,
    analyzeClipSpatiotemporal,
    advectBlobAlongSamples,
    travelPercent,
    motionEvidence,
    validateTransitions,
  };
})(SwarmBaker);
