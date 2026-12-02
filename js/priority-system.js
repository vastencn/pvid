// Modular spatial priority evaluation, coverage subtraction, and modifier scaffolding.

'use strict';

((app) => {
  const state = app.state;
  const { cfg } = state;
  const { clamp } = app.util;

  function buildFrameMaps(w, h, reference, foreground) {
    const np = w * h;
    const weights = new Float32Array(np),
      importance = new Float32Array(np),
      sourceEdge = new Float32Array(np),
      detail = new Float32Array(np),
      values = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x,
          k = i * 4,
          l = (y * w + Math.max(0, x - 1)) * 4,
          r = (y * w + Math.min(w - 1, x + 1)) * 4,
          b = (Math.max(0, y - 1) * w + x) * 4,
          t = (Math.min(h - 1, y + 1) * w + x) * 4;
        let edge = 0,
          curv = 0;
        if (state.grayMode) {
          edge = Math.abs(reference[l] - reference[r]) + Math.abs(reference[b] - reference[t]);
          curv =
            Math.abs(2 * reference[k] - reference[l] - reference[r]) +
            Math.abs(2 * reference[k] - reference[b] - reference[t]);
          sourceEdge[i] = edge / 510;
          detail[i] = (0.35 * edge) / 510 + (0.65 * curv) / 1020;
        } else {
          for (let ch = 0; ch < 3; ch++) {
            edge +=
              Math.abs(reference[l + ch] - reference[r + ch]) +
              Math.abs(reference[b + ch] - reference[t + ch]);
            curv +=
              Math.abs(2 * reference[k + ch] - reference[l + ch] - reference[r + ch]) +
              Math.abs(2 * reference[k + ch] - reference[b + ch] - reference[t + ch]);
          }
          sourceEdge[i] = edge / 1530;
          detail[i] = (0.35 * edge) / 1530 + (0.65 * curv) / 3060;
        }
      }
    }
    const local = new Float32Array(np);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let dy = -2; dy <= 2; dy++)
          for (let dx = -2; dx <= 2; dx++)
            acc += detail[clamp(y + dy, 0, h - 1) * w + clamp(x + dx, 0, w - 1)];
        const i = y * w + x;
        local[i] = acc / 25;
        if (foreground[i]) values.push(local[i]);
      }
    }
    values.sort((a, b) => a - b);
    const scaleDetail = Math.max(0.008, values[Math.floor(values.length * 0.9)] || 0);
    const complexityMap = new Float32Array(np),
      lumaW = cfg.lumaWeight,
      chromaW = state.grayMode ? 0 : cfg.chromaWeight;
    let sum = 0;
    for (let i = 0; i < np; i++) {
      const c = Math.min(1, local[i] / scaleDetail),
        bias = cfg.complexityBias,
        boost = 1 - bias + bias * (0.12 + 3.88 * c * c);
      complexityMap[i] = c;
      if (foreground[i]) {
        const k = i * 4,
          pr = reference[k],
          pg = reference[k + 1],
          pb = reference[k + 2],
          lum = state.grayMode ? pr / 255 : (0.2126 * pr + 0.7152 * pg + 0.0722 * pb) / 255,
          chr = state.grayMode ? 0 : (Math.max(pr, pg, pb) - Math.min(pr, pg, pb)) / 255,
          colorBoost = 1 + lumaW * lum * 2 + chromaW * chr * 2.5;
        weights[i] = (1 + cfg.edgeWeight * sourceEdge[i] * 3) * boost * colorBoost;
        importance[i] = (0.07 + sourceEdge[i] * 4) * boost * colorBoost;
      } else {
        weights[i] = 1;
        importance[i] = 0;
      }
      sum += weights[i];
    }
    weights.sum = sum;
    return { weights, importance, sourceEdge, complexityMap };
  }

  function evaluateBasePriority(w = state.refW, h = state.refH) {
    const np = w * h,
      base = new Float32Array(np);
    let maxVal = 1e-6;
    for (let i = 0; i < np; i++) {
      if (!state.foreground[i]) continue;
      const v = state.importance[i] + 0.15 * state.complexityMap[i] + 0.05;
      base[i] = v;
      if (v > maxVal) maxVal = v;
    }
    const inv = 1 / maxVal;
    for (let i = 0; i < np; i++) base[i] *= inv;
    return base;
  }

  const heatScratch = document.createElement('canvas');
  let heatSource;

  function renderHeatmap(w = state.refW, h = state.refH) {
    if (!w || !h || !state.foreground) return null;
    if (heatSource === state.importance && heatScratch.width === w && heatScratch.height === h)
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
        if (!state.foreground[gi]) continue;
        const v = clamp(Math.pow(base[gi], 0.65), 0, 1);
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
    heatSource = state.importance;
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
    const np = state.refW * state.refH,
      out = new Float32Array(np),
      hasClipStats = state.clipPersistMap && state.clipPersistMap.length === np,
      priorityMap = existingRecords
        ? computeUnaddressedPriority(existingRecords, frameIdx, residualField)
        : state.importance;
    let total = 0;
    for (let i = 0; i < np; i++) {
      if (!state.foreground[i]) continue;
      const base = existingRecords
        ? priorityMap[i]
        : residualField
          ? residualField[i] * 8 + priorityMap[i] * 0.25
          : priorityMap[i] + 0.05;
      let w = base;
      if (cfg.multiPass) {
        const edge = state.sourceEdge[i],
          comp = state.complexityMap[i],
          pers = hasClipStats ? state.clipPersistMap[i] : 1 - comp * 0.7,
          tvar = hasClipStats ? state.clipTempVarMap[i] : comp;
        if (tier === 0) {
          w =
            (residualField && !existingRecords ? 0.45 + residualField[i] * 6 : base) *
            (0.08 + pers * 2.4) *
            (1.15 - 0.65 * edge) *
            (1.05 - 0.85 * tvar);
        } else if (tier === 1) {
          w = base * (0.35 + 0.9 * tvar + 0.6 * pers);
        } else {
          w = base * (0.3 + 2.2 * tvar + 1.6 * edge + 1.2 * comp);
        }
      }
      out[i] = base > 0 ? Math.max(1e-5, w) : 0;
      total += out[i];
    }
    if (!existingRecords && total <= 1e-4) {
      for (const i of state.foregroundIndices) out[i] = 1;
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
