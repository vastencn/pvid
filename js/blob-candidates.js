// Blob placement, candidate generation, and spatial refinement.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { clamp, PI, rng } = app.util;

  function pixel(x, y, r = 0) {
    if (!state.sourcePixels) return [140, 140, 140];
    const xx = clamp(Math.round(x * (state.refW - 1)), 0, state.refW - 1),
      yy = clamp(Math.round(y * (state.refH - 1)), 0, state.refH - 1);
    const rr = r > 0 ? Math.min(12, Math.max(1, Math.round(r * Math.min(state.refW, state.refH) * 0.38))) : 0;
    const ck = (yy * state.refW + xx) * 4,
      cr = state.sourcePixels[ck],
      cg = state.sourcePixels[ck + 1],
      cb = state.sourcePixels[ck + 2];
    if (state.grayMode) {
      let sumY = 0,
        wSum = 0;
      for (let dy = -rr; dy <= rr; dy++)
        for (let dx = -rr; dx <= rr; dx++) {
          const d2 = dx * dx + dy * dy;
          if (d2 > rr * rr) continue;
          const px = clamp(xx + dx, 0, state.refW - 1),
            py = clamp(yy + dy, 0, state.refH - 1);
          if (!state.foreground[(state.refH - 1 - py) * state.refW + px]) continue;
          const pyVal = state.sourcePixels[(py * state.refW + px) * 4];
          const w =
            Math.exp(-d2 / Math.max(1, rr * rr * 0.55)) * Math.exp((-((pyVal - cr) ** 2) / 65025) * 14);
          sumY += pyVal * w;
          wSum += w;
        }
      const v = wSum <= 1e-6 ? cr : sumY / wSum;
      return [v, v, v];
    }
    let sumR = 0,
      sumG = 0,
      sumB = 0,
      wSum = 0;
    for (let dy = -rr; dy <= rr; dy++)
      for (let dx = -rr; dx <= rr; dx++) {
        const d2 = dx * dx + dy * dy;
        if (d2 > rr * rr) continue;
        const px = clamp(xx + dx, 0, state.refW - 1),
          py = clamp(yy + dy, 0, state.refH - 1);
        if (!state.foreground[(state.refH - 1 - py) * state.refW + px]) continue;
        const k = (py * state.refW + px) * 4,
          pr = state.sourcePixels[k],
          pg = state.sourcePixels[k + 1],
          pb = state.sourcePixels[k + 2];
        const cDist = ((pr - cr) ** 2 + (pg - cg) ** 2 + (pb - cb) ** 2) / (3 * 65025);
        const w = Math.exp(-d2 / Math.max(1, rr * rr * 0.55)) * Math.exp(-cDist * 14);
        sumR += pr * w;
        sumG += pg * w;
        sumB += pb * w;
        wSum += w;
      }
    const color = wSum <= 1e-6 ? [cr, cg, cb] : [sumR / wSum, sumG / wSum, sumB / wSum];
    return app.images.attenuateShadowChroma(color);
  }

  function radiusBounds() {
    const min = clamp(Math.min(cfg.fitMin, cfg.fitMax), cfg.maxRadius / 255, cfg.maxRadius),
      max = clamp(Math.max(cfg.fitMin, cfg.fitMax), min, cfg.maxRadius);
    return [min, max];
  }

  function record(x, y, r, color) {
    const c = app.images.quantRGB(color);
    if (
      c === 0 ||
      !isForeground(
        app.stagger.q12(clamp(x, 0, 1) * 65535) / 65535,
        app.stagger.q12(clamp(y, 0, 1) * 65535) / 65535,
      )
    )
      return new Uint32Array(4);
    return Uint32Array.of(
      app.stagger.q12(clamp(x, 0, 1) * 65535),
      app.stagger.q12(clamp(y, 0, 1) * 65535),
      Math.round(clamp(r / cfg.maxRadius, 1 / 255, 1) * 255),
      c,
    );
  }

  function sampleRadius(x, y, i, n) {
    const tier = app.stagger.tierIndexOf(i, n),
      [mn, mx] = app.stagger.tierRadiusRange(tier);
    const aspect = state.sourceW / state.sourceH,
      nom = clamp(
        Math.sqrt(Math.max(aspect, 1 / aspect) / n / PI) * (tier === 0 ? 2.1 : tier === 1 ? 1.55 : 1.05),
        mn,
        mx,
      );
    if (cfg.radiusPolicy === 'uniform') return clamp((mn + mx) * 0.5, mn, mx);
    const ix = clamp(Math.round(x * (state.refW - 1)), 0, state.refW - 1),
      iy = clamp(Math.round((1 - y) * (state.refH - 1)), 0, state.refH - 1),
      gi = iy * state.refW + ix,
      prio = state.priorityMap ? state.priorityMap[gi] : 0.5;
    return clamp(
      nom *
        (1 + cfg.uniformTolerance * 0.55 * (1 - prio)) *
        (1.35 - 0.85 * prio) *
        (0.75 + state.random() * 0.55),
      mn,
      mx,
    );
  }

  function isForeground(x, y) {
    if (!state.foreground) return false;
    const xx = clamp(Math.round(x * (state.refW - 1)), 0, state.refW - 1),
      yy = clamp(Math.round(y * (state.refH - 1)), 0, state.refH - 1);
    const i = (state.refH - 1 - yy) * state.refW + xx;
    return !!state.foreground[i] && (!state.priorityMap || state.priorityMap[i] > 0);
  }

  function candidateAt(x, y, i, n, fallbackMap = state.importance) {
    if (!isForeground(x, y)) {
      [x, y] = weightedPoint(fallbackMap);
    }
    if (!isForeground(x, y)) return new Uint32Array(4);
    const r = sampleRadius(x, y, i, n);
    let color = pixel(x, y, r * 0.75);
    if (!app.images.nonZeroQuant(...color)) color = pixel(x, y);
    return record(x, y, r, color);
  }

  function gridPoint(i, n) {
    const cols = Math.ceil(Math.sqrt((n * state.sourceW) / state.sourceH)),
      rows = Math.ceil(n / cols);
    return [((i % cols) + 0.5) / cols, (Math.floor(i / cols) + 0.5) / rows];
  }

  function buildTierField(tier, residualField, existingRecords = null) {
    return app.priority.buildTierField(tier, residualField, state.selected, existingRecords);
  }

  // Sort only within each tier and cohort to retain each blob's contiguous update cadence.
  function sortRecordsWithinTiers(recs) {
    const n = recs.length / 4,
      nf = state.frames.length || 1;
    const splits = cfg.multiPass ? app.stagger.tierSplits(n) : [0, n];
    if (nf > 1) {
      const { cohorts } = app.stagger.cohortLayout(n, state.bakedGroups, state.bakedMaxGroups, nf);
      for (const { hi } of cohorts) splits.push(hi);
      splits.sort((a, b) => a - b);
    }
    for (let s = 1; s < splits.length; s++) {
      const lo = splits[s - 1],
        hi = splits[s];
      if (hi - lo <= 1) continue;
      const items = [];
      for (let i = lo; i < hi; i++) {
        const k = i * 4;
        items.push({ x: recs[k], y: recs[k + 1], r: recs[k + 2], c: recs[k + 3] });
      }
      items.sort((a, b) => {
        const actA = a.r > 0 && a.c > 0 ? 1 : 0,
          actB = b.r > 0 && b.c > 0 ? 1 : 0;
        if (actA !== actB) return actB - actA;
        return b.r - a.r;
      });
      for (let i = lo; i < hi; i++) {
        const k = i * 4,
          it = items[i - lo];
        recs[k] = it.x;
        recs[k + 1] = it.y;
        recs[k + 2] = it.r;
        recs[k + 3] = it.c;
      }
    }
  }

  function voronoiRelax(recs, weightField, movableMask = null, idLo = 0, idHi = recs.length / 4) {
    if (!state.foregroundIndices.length) return;
    const n = recs.length / 4,
      shortSide = Math.min(state.refW, state.refH);
    const activeIds = [],
      bx = new Float32Array(n),
      by = new Float32Array(n);
    for (let i = idLo; i < idHi; i++) {
      const k = i * 4;
      if (recs[k + 2] > 0 && recs[k + 3] > 0) {
        activeIds.push(i);
        bx[i] = (recs[k] / 65535) * (state.refW - 1);
        by[i] = (1 - recs[k + 1] / 65535) * (state.refH - 1);
      }
    }
    if (!activeIds.length) return;
    const sumW = new Float64Array(n),
      sumX = new Float64Array(n),
      sumY = new Float64Array(n);
    const sumX2 = new Float64Array(n),
      sumY2 = new Float64Array(n),
      countFg = new Uint32Array(n);
    for (let idx = 0; idx < state.foregroundIndices.length; idx++) {
      const gi = state.foregroundIndices[idx],
        px = gi % state.refW,
        py = Math.floor(gi / state.refW);
      const w = (weightField ? weightField[gi] : 1) + 1e-4;
      let bestId = activeIds[0],
        bestD2 = Infinity;
      for (let a = 0; a < activeIds.length; a++) {
        const id = activeIds[a],
          dx = px - bx[id],
          dy = py - by[id],
          d2 = dx * dx + dy * dy;
        if (d2 < bestD2) {
          bestD2 = d2;
          bestId = id;
        }
      }
      sumW[bestId] += w;
      sumX[bestId] += px * w;
      sumY[bestId] += py * w;
      sumX2[bestId] += px * px * w;
      sumY2[bestId] += py * py * w;
      countFg[bestId]++;
    }
    for (let a = 0; a < activeIds.length; a++) {
      const i = activeIds[a];
      if (movableMask && !movableMask[i]) continue;
      const k = i * 4,
        [mn, mx] = app.stagger.tierRadiusRange(app.stagger.tierIndexOf(i, n));
      if (sumW[i] <= 0 || countFg[i] === 0) {
        const [nx, ny] = weightedPoint(weightField || state.importance);
        recs.set(candidateAt(nx, ny, i, n, weightField || state.importance), k);
        continue;
      }
      let cx = sumX[i] / sumW[i],
        cy = sumY[i] / sumW[i];
      let nx = state.refW > 1 ? cx / (state.refW - 1) : 0.5,
        ny = state.refH > 1 ? 1 - cy / (state.refH - 1) : 0.5;
      if (!isForeground(nx, ny)) {
        let snapGi = state.foregroundIndices[0],
          snapD2 = Infinity;
        for (let idx = 0; idx < state.foregroundIndices.length; idx++) {
          const gi = state.foregroundIndices[idx],
            dx = (gi % state.refW) - cx,
            dy = Math.floor(gi / state.refW) - cy,
            d2 = dx * dx + dy * dy;
          if (d2 < snapD2) {
            snapD2 = d2;
            snapGi = gi;
          }
        }
        cx = snapGi % state.refW;
        cy = Math.floor(snapGi / state.refW);
        nx = state.refW > 1 ? cx / (state.refW - 1) : 0.5;
        ny = state.refH > 1 ? 1 - cy / (state.refH - 1) : 0.5;
      }
      let rNorm = (recs[k + 2] / 255) * cfg.maxRadius;
      if (cfg.radiusPolicy === 'uniform') {
        rNorm = clamp((mn + mx) * 0.5, mn, mx);
      } else {
        const varX = Math.max(0, sumX2[i] / sumW[i] - cx * cx),
          varY = Math.max(0, sumY2[i] / sumW[i] - cy * cy);
        const areaR = Math.sqrt(countFg[i] / PI),
          covR = Math.sqrt(varX + varY) * 1.35;
        rNorm = clamp(((0.55 * covR + 0.45 * areaR) * 1.28) / Math.max(1, shortSide), mn, mx);
      }
      const col = pixel(nx, ny, rNorm * 0.8),
        nextRec = record(nx, ny, rNorm, col);
      if (nextRec[2] && nextRec[3]) recs.set(nextRec, k);
    }
  }

  function initQuick() {
    state.random = rng(cfg.seed);
    const n = cfg.count;
    state.records = new Uint32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const [x, y] = gridPoint(i, n);
      state.records.set(candidateAt(x, y, i, n), i * 4);
    }
    if (cfg.zSort) sortRecordsWithinTiers(state.records);
    state.backend.upload(state.records);
    state.hasFit = false;
    state.fitError = null;
    state.dirty = true;
    app.controls.metrics();
  }

  function weightedPoint(map) {
    if (!state.foregroundIndices.length) return [0, 0];
    let total = 0;
    for (const i of state.foregroundIndices) total += map[i];
    let i = state.foregroundIndices[state.foregroundIndices.length - 1];
    if (total <= 1e-10) {
      i = state.foregroundIndices[Math.floor(state.random() * state.foregroundIndices.length)];
    } else {
      let v = state.random() * total;
      for (const j of state.foregroundIndices) {
        if (map[j] <= 0) continue;
        v -= map[j];
        if (v <= 0) {
          i = j;
          break;
        }
      }
    }
    return [
      state.refW > 1 ? (i % state.refW) / (state.refW - 1) : 0.5,
      state.refH > 1 ? 1 - Math.floor(i / state.refW) / (state.refH - 1) : 0.5,
    ];
  }

  function weightedPointNear(map, anchor, maxTravel) {
    const { refW: w, refH: h, sourceW, sourceH } = state;
    const x = anchor[0] / 65535,
      y = anchor[1] / 65535;
    if (maxTravel === 0) return isForeground(x, y) ? [x, y] : null;
    const travel = (maxTravel / 100) * Math.hypot(sourceW, sourceH),
      xRadius = travel / sourceW,
      yRadius = travel / sourceH,
      x0 = Math.max(0, Math.ceil((x - xRadius) * (w - 1))),
      x1 = Math.min(w - 1, Math.floor((x + xRadius) * (w - 1))),
      y0 = Math.max(0, Math.ceil((1 - y - yRadius) * (h - 1))),
      y1 = Math.min(h - 1, Math.floor((1 - y + yRadius) * (h - 1)));
    const points = [];
    let total = 0;
    for (let row = y0; row <= y1; row++) {
      const ny = h > 1 ? 1 - row / (h - 1) : 0.5;
      for (let col = x0; col <= x1; col++) {
        const i = row * w + col;
        if (!(map[i] > 0) || !state.foreground[i]) continue;
        const nx = w > 1 ? col / (w - 1) : 0.5;
        if (
          app.motion.travelPercent(
            anchor,
            [app.stagger.q12(nx * 65535), app.stagger.q12(ny * 65535)],
            sourceW,
            sourceH,
          ) > maxTravel
        )
          continue;
        total += map[i];
        points.push(i, total);
      }
    }
    if (!points.length) return null;
    const target = state.random() * total;
    let pick = 0;
    while (pick < points.length - 2 && points[pick + 1] <= target) pick += 2;
    const i = points[pick];
    return [w > 1 ? (i % w) / (w - 1) : 0.5, h > 1 ? 1 - Math.floor(i / w) / (h - 1) : 0.5];
  }

  function mutate(base, idx, pass, origin = null, maxTravel = 100) {
    let a = Uint32Array.from(base),
      n = state.records.length / 4,
      [mn, mx] = app.stagger.tierRadiusRange(app.stagger.tierIndexOf(idx, n));
    const minB = Math.max(1, Math.round((mn / cfg.maxRadius) * 255)),
      maxB = Math.max(minB, Math.round((mx / cfg.maxRadius) * 255));
    const scale = cfg.mutation * Math.pow(0.65, pass),
      step = Math.max(1, Math.round(6425 * scale)),
      radStep = Math.max(1, Math.round(30 * scale)),
      r = (a[2] / 255) * cfg.maxRadius;
    const rnd = (s) => Math.round((state.random() * 2 - 1) * s);
    let choice = state.random();
    if (choice < 0.03) return new Uint32Array(4);
    if (choice < cfg.relocate && state.bestResidual) {
      const tf = buildTierField(app.stagger.tierIndexOf(idx, n), state.bestResidual, state.records);
      if (!origin) return candidateAt(...weightedPoint(tf), idx, n, tf);
      const point = weightedPointNear(tf, origin, maxTravel);
      if (!point) return base;
      const candidate = candidateAt(...point, idx, n, tf);
      return candidate[2] &&
        app.motion.travelPercent(origin, candidate, state.sourceW, state.sourceH) <= maxTravel
        ? candidate
        : base;
    }
    choice = state.random();
    if (choice < 0.42) {
      a[0] = clamp(a[0] + rnd(step), 0, 65535);
      a[1] = clamp(a[1] + rnd(step), 0, 65535);
      if (state.random() < 0.7) a[3] = app.images.quantRGB(pixel(a[0] / 65535, a[1] / 65535, r * 0.75));
    } else if (choice < 0.72 && cfg.radiusPolicy !== 'uniform') {
      a[2] = clamp(a[2] + rnd(radStep), minB, maxB);
    } else {
      let c = app.images.unpackRGB(a[3]);
      if (state.random() < 0.55) {
        const jx = clamp(a[0] / 65535 + (state.random() - 0.5) * r * 0.5, 0, 1),
          jy = clamp(a[1] / 65535 + (state.random() - 0.5) * r * 0.5, 0, 1);
        c = pixel(jx, jy, r * 0.75);
      } else if (state.grayMode) {
        const ny = clamp(c[0] + rnd(Math.max(3, Math.round(44 * scale))), 0, 255);
        c = [ny, ny, ny];
      } else {
        const lo = -Math.min(c[0], c[1], c[2]),
          hi = 255 - Math.max(c[0], c[1], c[2]),
          dy = clamp(rnd(Math.max(4, Math.round(36 * scale))), lo, hi);
        c = [c[0] + dy, c[1] + dy, c[2] + dy];
      }
      a[3] = app.images.quantRGB(c);
    }
    a[0] = app.stagger.q12(a[0]);
    a[1] = app.stagger.q12(a[1]);
    if (!isForeground(a[0] / 65535, a[1] / 65535) || !a[3]) return base;
    if (origin && app.motion.travelPercent(origin, a, state.sourceW, state.sourceH) > maxTravel) return base;
    return a;
  }

  app.candidates = {
    pixel,
    radiusBounds,
    record,
    isForeground,
    candidateAt,
    gridPoint,
    buildTierField,
    sortRecordsWithinTiers,
    voronoiRelax,
    initQuick,
    weightedPoint,
    weightedPointNear,
    mutate,
  };
})(SwarmBaker);
