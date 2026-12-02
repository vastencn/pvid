// Modular spatial priority evaluation, coverage subtraction, and modifier scaffolding.

'use strict';

((app) => {
  const state = app.state;
  const { cfg } = state;
  const { clamp } = app.util;

  function boxBlurField(src, w, h, radiusPx) {
    const r = Math.round(radiusPx);
    if (r <= 0) return src;
    const tmp = new Float32Array(w * h),
      out = new Float32Array(w * h),
      inv = 1 / (2 * r + 1);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let acc = src[row] * (r + 1);
      for (let dx = 1; dx <= r; dx++) acc += src[row + Math.min(w - 1, dx)];
      for (let x = 0; x < w; x++) {
        tmp[row + x] = acc * inv;
        acc += src[row + Math.min(w - 1, x + r + 1)] - src[row + Math.max(0, x - r)];
      }
    }
    for (let x = 0; x < w; x++) {
      let acc = tmp[x] * (r + 1);
      for (let dy = 1; dy <= r; dy++) acc += tmp[Math.min(h - 1, dy) * w + x];
      for (let y = 0; y < h; y++) {
        out[y * w + x] = acc * inv;
        acc += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x];
      }
    }
    return out;
  }

  function buildFrameMaps(w, h, reference, foreground) {
    const np = w * h;
    const weights = new Float32Array(np),
      rawEdge = new Float32Array(np),
      detail = new Float32Array(np),
      activeMask = new Uint8Array(np),
      thresh = cfg.priorityThreshold;

    for (let i = 0; i < np; i++) {
      if (!foreground[i]) continue;
      const k = i * 4,
        level = state.grayMode ? reference[k] : Math.max(reference[k], reference[k + 1], reference[k + 2]);
      if (level > thresh) activeMask[i] = 1;
    }

    const channels = state.grayMode ? 1 : 3;
    const useLocalContrast = cfg.lumaWeight === 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!activeMask[i]) continue;
        const left = y * w + Math.max(0, x - 1);
        const right = y * w + Math.min(w - 1, x + 1);
        const bottom = Math.max(0, y - 1) * w + x;
        const top = Math.min(h - 1, y + 1) * w + x;
        // Reduce the contrast contribution of boundaries against the background.
        let edge = 0,
          curvature = 0,
          peak = 28;
        for (let ch = 0; ch < channels; ch++) {
          const center = reference[i * 4 + ch];
          const l = activeMask[left] ? reference[left * 4 + ch] : center * 0.78;
          const r = activeMask[right] ? reference[right * 4 + ch] : center * 0.78;
          const b = activeMask[bottom] ? reference[bottom * 4 + ch] : center * 0.78;
          const t = activeMask[top] ? reference[top * 4 + ch] : center * 0.78;
          peak = Math.max(peak, center, l, r, b, t);
          edge += Math.abs(l - r) + Math.abs(b - t);
          curvature += Math.abs(2 * center - l - r) + Math.abs(2 * center - b - t);
        }
        const scale = 2 * channels * (useLocalContrast ? peak : 255);
        rawEdge[i] = edge / scale;
        detail[i] = (0.4 * edge + 0.3 * curvature) / scale;
      }
    }

    const sourceEdge = boxBlurField(rawEdge, w, h, cfg.edgeBlur);
    const local = boxBlurField(detail, w, h, cfg.edgeBlur);

    const edgeValues = [],
      compValues = [];
    for (let i = 0; i < np; i++) {
      if (activeMask[i]) {
        edgeValues.push(sourceEdge[i]);
        compValues.push(local[i]);
      }
    }
    edgeValues.sort((a, b) => a - b);
    compValues.sort((a, b) => a - b);
    const scaleEdge = Math.max(0.01, edgeValues[Math.floor(edgeValues.length * 0.92)] || 0),
      scaleDetail = Math.max(0.008, compValues[Math.floor(compValues.length * 0.9)] || 0);

    const complexityMap = new Float32Array(np),
      priorityMap = new Float32Array(np),
      lumaW = cfg.lumaWeight,
      chromaW = state.grayMode ? 0 : cfg.chromaWeight,
      edgeW = cfg.edgeWeight,
      compBias = cfg.complexityBias;

    let maxP = 1e-6;
    for (let i = 0; i < np; i++) {
      if (!activeMask[i]) {
        sourceEdge[i] = 0;
        continue;
      }
      const eNorm = Math.min(1, sourceEdge[i] / scaleEdge),
        cNorm = Math.min(1, local[i] / scaleDetail);
      sourceEdge[i] = eNorm;
      complexityMap[i] = cNorm;

      const k = i * 4,
        pr = reference[k],
        pg = reference[k + 1],
        pb = reference[k + 2],
        lum = state.grayMode ? pr / 255 : (0.2126 * pr + 0.7152 * pg + 0.0722 * pb) / 255,
        chr = state.grayMode ? 0 : (Math.max(pr, pg, pb) - Math.min(pr, pg, pb)) / 255;

      // Flat 1.0 snap-on base for ALL above-threshold pixels regardless of darkness; sliders add regional boosts!
      const p = 1 + edgeW * eNorm + compBias * cNorm * 2 + lumaW * lum * 2 + chromaW * chr * 2.5;
      priorityMap[i] = p;
      if (p > maxP) maxP = p;
    }

    const lossWeights = new Float32Array(np);
    let sum = 0,
      lossSum = 0;
    const invMax = 1 / maxP,
      useAmpNorm = cfg.lumaWeight === 0;
    for (let i = 0; i < np; i++) {
      if (activeMask[i]) {
        const normP = priorityMap[i] * invMax;
        priorityMap[i] = normP;
        const wVal = 0.35 + 3.65 * normP * normP;
        weights[i] = wVal;
        const k = i * 4,
          amp = state.grayMode ? reference[k] : Math.max(reference[k], reference[k + 1], reference[k + 2]),
          ampNorm = useAmpNorm ? Math.pow(180 / Math.max(44, amp), 1.35) : 1;
        lossWeights[i] = wVal * ampNorm;
      } else {
        priorityMap[i] = 0;
        weights[i] = foreground[i] ? 0.05 : 1;
        lossWeights[i] = weights[i];
      }
      sum += weights[i];
      lossSum += lossWeights[i];
    }
    weights.sum = sum;
    lossWeights.sum = lossSum;
    return { weights, lossWeights, importance: priorityMap, sourceEdge, complexityMap, priorityMap };
  }

  function evaluateBasePriority(w = state.refW, h = state.refH) {
    if (state.priorityMap && state.priorityMap.length === w * h) return state.priorityMap;
    return new Float32Array(w * h);
  }

  const heatScratch = document.createElement('canvas');
  let heatSource;

  function renderHeatmap(w = state.refW, h = state.refH) {
    if (!w || !h || !state.priorityMap) return null;
    if (heatSource === state.priorityMap && heatScratch.width === w && heatScratch.height === h)
      return heatScratch;
    if (heatScratch.width !== w || heatScratch.height !== h) {
      heatScratch.width = w;
      heatScratch.height = h;
    }
    const base = evaluateBasePriority(w, h),
      ctx = heatScratch.getContext('2d'),
      im = ctx.createImageData(w, h),
      d = im.data;
    for (let y = 0; y < h; y++) {
      const srcRow = (h - 1 - y) * w,
        dstRow = y * w;
      for (let x = 0; x < w; x++) {
        const gi = srcRow + x,
          k = (dstRow + x) * 4;
        if (base[gi] <= 0) continue;
        const v = clamp(base[gi], 0, 1);
        let r, g, b;
        if (v < 0.25) {
          const t = v * 4;
          r = 0;
          g = Math.round(t * 200);
          b = Math.round(140 + t * 115);
        } else if (v < 0.5) {
          const t = (v - 0.25) * 4;
          r = 0;
          g = Math.round(200 + t * 55);
          b = Math.round(255 * (1 - t));
        } else if (v < 0.75) {
          const t = (v - 0.5) * 4;
          r = Math.round(t * 255);
          g = 255;
          b = 0;
        } else {
          const t = (v - 0.75) * 4;
          r = 255;
          g = Math.round(255 * (1 - t * 0.82));
          b = Math.round(t * 90);
        }
        d[k] = r;
        d[k + 1] = g;
        d[k + 2] = b;
        d[k + 3] = 255;
      }
    }
    ctx.putImageData(im, 0, 0);
    heatSource = state.priorityMap;
    return heatScratch;
  }

  // Scaffolding hook for future per-frame / clip-wide priority modifier mask layers.
  function applyModifiers(priorityMap, frameIdx = state.selected, w = state.refW, h = state.refH) {
    const modifiers = state.priorityModifiers;
    if (!modifiers.length) return priorityMap;
    const out = priorityMap.slice();
    for (let mIdx = 0; mIdx < modifiers.length; mIdx++) {
      const mod = modifiers[mIdx];
      if (frameIdx < mod.start || frameIdx > mod.end || mod.weights?.length !== w * h) continue;
      const mw = mod.weights;
      for (let i = 0; i < out.length; i++) {
        if (Number.isFinite(mw[i])) out[i] = Math.max(0, out[i] * mw[i]);
      }
    }
    return out;
  }

  function evaluateFramePriority(frameIdx = state.selected) {
    const base = evaluateBasePriority(state.refW, state.refH);
    return applyModifiers(base, frameIdx, state.refW, state.refH);
  }

  function computeAddressedCoverage(records, w = state.refW, h = state.refH, reference = state.reference) {
    const np = w * h,
      addressed = new Float32Array(np),
      shortSide = Math.min(w, h),
      spread = Math.max(0.35, cfg.outerRad * cfg.spread);
    for (let k = 0; k < records.length; k += 4) {
      if (!records[k + 2] || !records[k + 3]) continue;
      const cx = (records[k] / 65535) * (w - 1),
        cy = (1 - records[k + 1] / 65535) * (h - 1),
        rPx = Math.max(1.5, (records[k + 2] / 255) * cfg.maxRadius * shortSide * spread),
        ir = Math.ceil(rPx),
        invR2 = 1 / (rPx * rPx);
      const [br, bg, bb] = app.images.unpackRGB(records[k + 3]);
      const x0 = Math.max(0, Math.floor(cx - ir)),
        x1 = Math.min(w - 1, Math.ceil(cx + ir)),
        y0 = Math.max(0, Math.floor(cy - ir)),
        y1 = Math.min(h - 1, Math.ceil(cy + ir));
      for (let py = y0; py <= y1; py++) {
        const dy = py - cy,
          dy2 = dy * dy,
          row = py * w;
        for (let px = x0; px <= x1; px++) {
          const dx = px - cx,
            d2 = (dx * dx + dy2) * invR2;
          if (d2 > 1) continue;
          const gi = row + px;
          if (!state.foreground[gi]) continue;
          const rk = gi * 4;
          let colorMatch = 1;
          if (reference) {
            if (state.grayMode) {
              const diff = Math.abs(br - reference[rk]) / 255;
              colorMatch = clamp(1 - diff * 2.2, 0, 1);
            } else {
              const dr = br - reference[rk],
                dg = bg - reference[rk + 1],
                db = bb - reference[rk + 2];
              const dist = Math.sqrt((dr * dr + dg * dg + db * db) / (3 * 65025));
              colorMatch = clamp(1 - dist * 2.2, 0, 1);
            }
          }
          const spatial = (1 - d2) * colorMatch;
          addressed[gi] = 1 - (1 - addressed[gi]) * (1 - spatial * 0.85);
        }
      }
    }
    return addressed;
  }

  function computeUnaddressedPriority(records, frameIdx = state.selected, residualField = null) {
    const priority = evaluateFramePriority(frameIdx),
      addressed = computeAddressedCoverage(records, state.refW, state.refH, state.reference),
      np = priority.length,
      unaddressed = new Float32Array(np);
    for (let i = 0; i < np; i++) {
      if (!state.foreground[i]) continue;
      const deficit = Math.max(0.02, 1 - addressed[i]);
      const resBoost = residualField ? 1 + residualField[i] * 8 : 1;
      unaddressed[i] = priority[i] * deficit * resBoost;
    }
    return unaddressed;
  }

  function buildTierField(tier, residualField, frameIdx = state.selected, existingRecords = null) {
    const rw = state.refW,
      rh = state.refH,
      np = rw * rh,
      out = new Float32Array(np),
      hasClipStats = state.clipPersistMap && state.clipPersistMap.length === np,
      ff = cfg.flowTrack && cfg.multiPass ? app.motionField.ensureFrameFlow(frameIdx) : null,
      priorityMap = existingRecords
        ? computeUnaddressedPriority(existingRecords, frameIdx, residualField)
        : state.importance;
    for (let i = 0; i < np; i++) {
      const priority = priorityMap[i];
      if (priority <= 0) continue;
      const base = existingRecords ? priority : priority * (residualField ? 0.25 + residualField[i] * 8 : 1);
      let w = base;
      if (cfg.multiPass) {
        const edge = state.sourceEdge[i],
          comp = state.complexityMap[i];
        let pers = hasClipStats ? state.clipPersistMap[i] : 1 - comp * 0.7,
          tvar = hasClipStats ? state.clipTempVarMap[i] : comp,
          occ = 0;
        if (ff) {
          const fx = clamp(Math.round(((i % rw) / Math.max(1, rw - 1)) * (ff.w - 1)), 0, ff.w - 1),
            fy = clamp(Math.round((1 - Math.floor(i / rw) / Math.max(1, rh - 1)) * (ff.h - 1)), 0, ff.h - 1),
            fi = fy * ff.w + fx,
            spd = clamp(Math.hypot(ff.vx[fi], ff.vy[fi]) * 12, 0, 1);
          occ = ff.occ[fi];
          tvar = Math.max(tvar, spd, occ * 0.9);
          pers *= 1 - Math.max(spd * 0.75, occ * 0.92);
        }
        if (tier === 0) {
          w = base * (0.08 + pers * 2.4) * (1.15 - 0.65 * edge) * (1.08 - 0.92 * tvar) * (1 - occ * 0.85);
        } else if (tier === 1) {
          w = base * (0.4 + 1.15 * tvar + 0.55 * pers + 0.8 * occ);
        } else {
          w = base * (0.35 + 2.4 * tvar + 1.4 * edge + 1.1 * comp + 1.5 * occ);
        }
      }
      out[i] = base > 0 ? Math.max(1e-5, w) : 0;
    }
    return existingRecords ? out : applyModifiers(out, frameIdx);
  }

  app.priority = {
    buildFrameMaps,
    evaluateBasePriority,
    renderHeatmap,
    applyModifiers,
    evaluateFramePriority,
    computeAddressedCoverage,
    computeUnaddressedPriority,
    buildTierField,
  };
})(SwarmBaker);
