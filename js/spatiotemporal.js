// Fit and subtract conical particle footprints across the clip before frame-by-frame fitting.
'use strict';

((app) => {
  const state = app.state;
  const { cfg } = state;
  const { $, clamp, rng, yieldUI } = app.util;
  const tileSize = 8;
  const maxVolumePixels = 6_000_000;

  function captureSlice(frameIdx, w, h) {
    const { reference, foreground, sourceEdge, refW, refH } = state;
    const priority = app.priority.evaluateFramePriority(frameIdx);
    const remaining = new Float32Array(w * h);
    const colors = new Uint8Array(w * h * 4);
    const mask = new Uint8Array(w * h);
    const edge = new Uint8Array(w * h);
    const tilesWide = Math.ceil(w / tileSize);
    const tiles = new Float64Array(tilesWide * Math.ceil(h / tileSize));
    let mass = 0;
    for (let y = 0; y < h; y++) {
      // Prepared reference buffers are bottom-up; sweep slices follow image rows.
      const row = Math.round((h > 1 ? 1 - y / (h - 1) : 0.5) * (refH - 1)) * refW;
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const from = row + Math.round((w > 1 ? x / (w - 1) : 0.5) * (refW - 1));
        if (!foreground[from]) continue;
        const k = i * 4,
          j = from * 4;
        mask[i] = foreground[from];
        colors[k] = reference[j];
        colors[k + 1] = reference[j + 1];
        colors[k + 2] = reference[j + 2];
        edge[i] = Math.round(255 * clamp(sourceEdge[from], 0, 1));
        remaining[i] = priority[from];
        tiles[Math.floor(y / tileSize) * tilesWide + Math.floor(x / tileSize)] += remaining[i];
        mass += remaining[i];
      }
    }
    return { colors, mask, edge, remaining, mass, tiles, tilesWide };
  }

  function pickPoint(slice, w, h, random, tier) {
    const { tiles, tilesWide, remaining, edge } = slice;
    if (slice.mass <= 1e-8) return null;
    let chosen = -1;
    // Draw in proportion to the current residual, then prefer broad or fine detail by tier.
    for (let attempt = 0; attempt < 5; attempt++) {
      let target = random() * slice.mass,
        tile = 0;
      while (tile < tiles.length && (target >= tiles[tile] || tiles[tile] <= 0)) target -= tiles[tile++];
      if (tile >= tiles.length) break;
      const x0 = (tile % tilesWide) * tileSize,
        y0 = Math.floor(tile / tilesWide) * tileSize;
      let hit = -1;
      for (let y = y0; y < Math.min(h, y0 + tileSize) && hit < 0; y++) {
        for (let x = x0; x < Math.min(w, x0 + tileSize); x++) {
          const i = y * w + x;
          if (remaining[i] <= 0) continue;
          target -= remaining[i];
          if (target < 0) {
            hit = i;
            break;
          }
        }
      }
      if (hit < 0) continue;
      chosen = hit;
      const detail = edge[hit] / 255;
      const preference = tier === 0 ? 1 - 0.6 * detail : tier === 2 ? 0.3 + 0.7 * detail : 1;
      if (random() < preference) break;
    }
    if (chosen < 0) return null;
    return [w > 1 ? (chosen % w) / (w - 1) : 0.5, h > 1 ? 1 - Math.floor(chosen / w) / (h - 1) : 0.5];
  }

  function colorError(rgb, pixels, k) {
    const dr = rgb[0] - pixels[k];
    if (state.grayMode) return Math.abs(dr) / 255;
    const dg = rgb[1] - pixels[k + 1],
      db = rgb[2] - pixels[k + 2];
    return Math.sqrt(
      (dr * dr + dg * dg + db * db + 1.25 * ((dr - dg) ** 2 + (db - dg) ** 2)) / (5.5 * 65025),
    );
  }

  function recordAt(slice, x, y, radius, w, h) {
    const qx = app.stagger.q12(x * 65535),
      qy = app.stagger.q12(y * 65535);
    const cx = Math.round((qx / 65535) * (w - 1)),
      cy = Math.round((1 - qy / 65535) * (h - 1));
    const center = cy * w + cx;
    if (!slice.mask[center]) return null;
    const rgb = [slice.colors[center * 4], slice.colors[center * 4 + 1], slice.colors[center * 4 + 2]];
    const mean = [0, 0, 0];
    const r = Math.min(8, Math.max(1, Math.round(radius * Math.min(w, h) * 0.42)));
    let hits = 0,
      area = 0;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > r * r) continue;
        const px = cx + dx,
          py = cy + dy;
        if (px < 0 || px >= w || py < 0 || py >= h) continue;
        area++;
        const i = py * w + px,
          k = i * 4;
        if (!slice.mask[i] || colorError(rgb, slice.colors, k) > 0.25) continue;
        hits++;
        for (let ch = 0; ch < 3; ch++) mean[ch] += slice.colors[k + ch];
      }
    }
    if (hits < area * 0.58 || !hits) return null;
    for (let ch = 0; ch < 3; ch++) mean[ch] /= hits;
    const color = app.images.quantRGB(mean);
    return color
      ? Uint32Array.of(qx, qy, Math.round(clamp(radius / cfg.maxRadius, 1 / 255, 1) * 255), color)
      : null;
  }

  function traceCone(start, end, x, y, w, h) {
    if (!cfg.flowTrack) return [x, y];
    let cx = x,
      cy = y;
    const path = [];
    for (let f = start; f < end; f++) {
      // Flow is top-down; cone coordinates use bottom-up Y.
      const flow = app.motionField.sampleFlow(f, cx, 1 - cy);
      if (!flow) return f === start ? [x, y] : null;
      if (flow.occ > 0.68) return null;
      cx = clamp(cx + flow.vx, 0, 1);
      cy = clamp(cy - flow.vy, 0, 1);
      path.push([cx, cy]);
    }
    const slack = Math.max(1.25, Math.hypot(w, h) * 0.02);
    for (let i = 0; i < path.length - 1; i++) {
      const t = (i + 1) / path.length,
        [px, py] = path[i];
      if (Math.hypot((px - x - (cx - x) * t) * w, (py - y - (cy - y) * t) * h) > slack) return null;
    }
    return [cx, cy];
  }

  function samplePathIsClear(a, b, probes, colorA, colorB) {
    for (const { t, w, h, raw, rgb } of probes) {
      const x = Math.round(((a[0] + (b[0] - a[0]) * t) / 65535) * (w - 1));
      const y = Math.round((1 - (a[1] + (b[1] - a[1]) * t) / 65535) * (h - 1));
      const k = (y * w + x) * 4;
      const foreground = state.grayMode ? raw[k] : Math.max(raw[k], raw[k + 1], raw[k + 2]);
      if (foreground <= cfg.blackCutoff) return false;
      const expected = colorA.map((value, channel) => value + (colorB[channel] - value) * t);
      if (colorError(expected, rgb, k) > 0.34) return false;
    }
    return true;
  }

  function evaluateCone(slices, dims, owner, start, end, a, b, carveFrom = null) {
    const { w, h, radiusScale } = dims;
    const carving = carveFrom !== null;
    const [colorA, colorB] = [a, b].map((record) => app.images.unpackRGB(record[3]));
    let gain = 0;
    for (let f = carveFrom ?? owner; f <= end; f++) {
      const t = Math.max(0, (f - start) / (end - start));
      const cx = ((a[0] + (b[0] - a[0]) * t) / 65535) * (w - 1);
      const cy = (1 - (a[1] + (b[1] - a[1]) * t) / 65535) * (h - 1);
      const radius = Math.max(1.25, (a[2] + (b[2] - a[2]) * t) * radiusScale);
      const color = colorA.map((value, channel) => value + (colorB[channel] - value) * t);
      const slice = slices[f];
      const center = Math.round(cy) * w + Math.round(cx);
      if (!slice.mask[center] || colorError(color, slice.colors, center * 4) > 0.3) return 0;
      const invRadius2 = 1 / (radius * radius);
      const step = !carving && radius > 9 ? 2 : 1;
      let area = 0,
        matching = 0,
        localGain = 0;
      for (let y = Math.max(0, Math.ceil(cy - radius)); y < h && y <= cy + radius; y += step) {
        const dy2 = (y - cy) ** 2;
        for (let x = Math.max(0, Math.ceil(cx - radius)); x < w && x <= cx + radius; x += step) {
          const d2 = ((x - cx) ** 2 + dy2) * invRadius2;
          if (d2 > 1) continue;
          area++;
          const i = y * w + x;
          if (!slice.mask[i]) continue;
          const match = 1 - colorError(color, slice.colors, i * 4);
          if (match < 0.73) continue;
          matching++;
          const weight = slice.remaining[i];
          if (carving) {
            const removed = weight * (1 - d2) * match * 0.87;
            const tile = Math.floor(y / tileSize) * slice.tilesWide + Math.floor(x / tileSize);
            slice.remaining[i] = weight - removed;
            const consumed = weight - slice.remaining[i];
            slice.tiles[tile] -= consumed;
            slice.mass -= consumed;
          } else localGain += weight * match * (1 - d2 * 0.55);
        }
      }
      if (!carving && (!area || matching < area * 0.74)) return 0;
      gain += localGain * step * step;
    }
    return gain / (end - owner + 1);
  }

  function fitSegment(slices, dims, owner, start, end, existing, limits, samples, random) {
    const { w, h } = dims;
    const { tier, minimum, maximum, nominal, trials } = limits;
    const scales = cfg.radiusPolicy === 'uniform' ? [1] : [0.78, 1, 1.23];
    let best = null,
      bestGain = 0;
    for (let trial = 0; trial < (existing[2] ? 1 : trials); trial++) {
      const point = existing[2]
        ? [existing[0] / 65535, existing[1] / 65535]
        : pickPoint(slices[owner], w, h, random, tier);
      if (!point) break;
      const [x, y] = point;
      const radius = existing[2]
        ? (existing[2] / 255) * cfg.maxRadius
        : clamp(nominal * (cfg.radiusPolicy === 'uniform' ? 1 : 0.65 + random() * 0.55), minimum, maximum);
      const a = existing[2] ? existing : recordAt(slices[owner], x, y, radius, w, h);
      if (!a) continue;
      const colorA = app.images.unpackRGB(a[3]);
      if (owner < start && !samplePathIsClear(a, a, samples(owner, start), colorA, colorA)) continue;
      const target = traceCone(start, end, a[0] / 65535, a[1] / 65535, w, h);
      if (!target) continue;
      for (const scale of scales) {
        const b = recordAt(slices[end], ...target, clamp(radius * scale, minimum, maximum), w, h);
        if (!b) continue;
        if (!app.contamination.validTransition(a, b, start, end, samples)) continue;
        const gain = evaluateCone(slices, dims, owner, start, end, a, b);
        if (gain <= bestGain || gain <= 0.04) continue;
        const pathIsClear = samplePathIsClear(a, b, samples(start, end), colorA, app.images.unpackRGB(b[3]));
        if (!pathIsClear) continue;
        bestGain = gain;
        best = [a, b];
      }
    }
    return best;
  }

  async function runSpatioTemporalPrePass() {
    const frames = state.frames,
      nf = frames.length,
      n = cfg.count;
    if (!cfg.spatioTemporalSweep || nf < 2 || state.stop) return null;
    const slices = [];
    let dims;
    for (let f = 0; f < nf && !state.stop; f++) {
      state.selected = f;
      state.source = app.images.activeFrameImg(frames[f]);
      state.sourceW = state.source.width;
      state.sourceH = state.source.height;
      app.images.prepare(f, false);
      if (!dims) {
        const scale = Math.min(1, Math.sqrt(maxVolumePixels / (nf * state.refW * state.refH)));
        const w = Math.max(1, Math.floor(state.refW * scale)),
          h = Math.max(1, Math.floor(state.refH * scale));
        const core = cfg.core;
        const inner = cfg.inner ? Math.min(cfg.innerRad, cfg.outerRad) * cfg.spread + cfg.innerSize : 0;
        const outer = cfg.outer ? cfg.outerRad * cfg.spread + cfg.outerSize : 0;
        const spread = Math.max(0.45, core, inner, outer);
        dims = { w, h, radiusScale: (cfg.maxRadius * Math.min(w, h) * spread) / 255 };
      }
      slices.push(captureSlice(f, dims.w, dims.h));
      if (f % 4 === 0 || f === nf - 1) {
        app.controls.status('3D pre-sweep · building volume ' + (f + 1) + ' / ' + nf);
        $('progress').value = (0.2 * (f + 1)) / nf;
        await yieldUI();
      }
    }
    if (state.stop) return null;

    const seeds = frames.map(() => ({ data: new Uint32Array(n * 4), locked: new Uint8Array(n) }));
    const random = rng((cfg.seed ^ 0x5f3759df) >>> 0);
    const schedule = app.contamination.buildSchedule(frames, n);
    const samples = app.contamination.cacheSpanSamples(nf);
    const aspect = state.sourceW / state.sourceH;
    let tubes = 0,
      lastUpdate = performance.now();
    for (let id = 0; id < n && !state.stop; id++) {
      const tier = app.stagger.tierIndexOf(id, n);
      const [minimum, maximum] = app.stagger.tierRadiusRange(tier);
      const nominal =
        cfg.radiusPolicy === 'uniform'
          ? (minimum + maximum) * 0.5
          : Math.sqrt(Math.max(aspect, 1 / aspect) / (n * Math.PI)) * [2.25, 1.6, 1.05][tier];
      const limits = { tier, minimum, maximum, nominal, trials: clamp(cfg.initTrials * 2, 4, 12) };
      const offset = id * 4;
      let owner = 0;
      for (let end = 1; end < nf && !state.stop; end++) {
        if (schedule[end][id] !== end) continue;
        const start = app.contamination.transitionStart(id, end, nf, n);
        const existing = seeds[owner].data.subarray(offset, offset + 4);
        const continuing = existing[2] > 0;
        const pair = fitSegment(slices, dims, owner, start, end, existing, limits, samples, random);
        if (pair) {
          const [a, b] = pair;
          seeds[owner].data.set(a, offset);
          seeds[end].data.set(b, offset);
          seeds[owner].locked[id] = seeds[end].locked[id] = 1;
          // The preceding segment already consumed the shared endpoint's coverage.
          evaluateCone(slices, dims, owner, start, end, a, b, continuing ? owner + 1 : owner);
          tubes++;
        }
        owner = end;
        const now = performance.now();
        if (now - lastUpdate >= 40 || (id === n - 1 && end === nf - 1)) {
          lastUpdate = now;
          $('progress').value = 0.2 + (0.8 * (id + end / (nf - 1))) / n;
          app.controls.status('3D pre-sweep · slot ' + (id + 1) + ' / ' + n + ' · ' + tubes + ' tubes');
          await yieldUI();
        }
      }
    }
    if (state.stop) return null;
    app.controls.log('3D pre-sweep seeded ' + tubes + ' conical segments across ' + nf + ' keyframes.');
    return { seeds, tubes };
  }

  app.spatiotemporal = { runSpatioTemporalPrePass };
})(SwarmBaker);
