// Preserve enclosed black detail while fitting the surrounding particles.
'use strict';

((app) => {
  const state = app.state;
  const { cfg } = state;
  const { $, clamp, yieldUI } = app.util;
  const directions = [
    [1, 0],
    [0, 1],
    [1, 1],
    [1, -1],
  ];

  function directionalDistances(foreground, w, h, dx, dy, limit, distances) {
    for (let row = 0; row < h; row++) {
      const y = dy > 0 ? h - 1 - row : row;
      for (let col = 0; col < w; col++) {
        const x = dx > 0 ? w - 1 - col : col;
        const i = y * w + x;
        const nx = x + dx,
          ny = y + dy;
        distances[i] = foreground[i]
          ? 0
          : nx < 0 || nx >= w || ny < 0 || ny >= h
            ? limit
            : Math.min(limit, 1 + distances[ny * w + nx]);
      }
    }
  }

  function buildHoleWeightMap(foreground, w, h) {
    const n = w * h;
    const radius = Math.max(6, Math.round(Math.min(w, h) * 0.24));
    const limit = radius + 1;
    const forward = new Uint16Array(n),
      backward = new Uint16Array(n);
    const hits = new Uint8Array(n),
      opposing = new Uint8Array(n),
      nearest = new Uint16Array(n).fill(limit);
    for (const [dx, dy] of directions) {
      directionalDistances(foreground, w, h, dx, dy, limit, forward);
      directionalDistances(foreground, w, h, -dx, -dy, limit, backward);
      for (let i = 0; i < n; i++) {
        if (foreground[i]) continue;
        hits[i] += Number(forward[i] < limit) + Number(backward[i] < limit);
        if (forward[i] < limit && backward[i] < limit) opposing[i]++;
        nearest[i] = Math.min(nearest[i], forward[i], backward[i]);
      }
    }
    const weights = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (foreground[i]) continue;
      const proximity = clamp(1.15 - nearest[i] / (radius * 0.85), 0.25, 1);
      const weight = opposing[i] ? 1.65 + 0.55 * opposing[i] + 0.14 * hits[i] : 0.35 + 0.12 * hits[i];
      weights[i] = hits[i] ? Math.round(clamp(weight * proximity * 40, 1, 255)) : 3;
    }
    return weights;
  }

  async function weightPersistentHoles(maps, radius, exponent) {
    const count = new Uint8Array(maps[0].length);
    let first = 0,
      next = 0;
    for (let f = 0; f < maps.length && !state.stop; f++) {
      // Smoothed nonzero weights remain nonzero, so they still mark the same background pixels.
      for (; first < f - radius; first++) {
        const map = maps[first];
        for (let i = 0; i < map.length; i++) if (map[i]) count[i]--;
      }
      for (; next < maps.length && next <= f + radius; next++) {
        const map = maps[next];
        for (let i = 0; i < map.length; i++) if (map[i]) count[i]++;
      }
      const map = maps[f],
        window = next - first;
      const attenuation = Float32Array.from({ length: window + 1 }, (_, n) => Math.pow(n / window, exponent));
      for (let i = 0; i < map.length; i++)
        if (map[i]) map[i] = Math.max(1, Math.round(map[i] * attenuation[count[i]]));
      if (f % 8 === 7) await yieldUI();
    }
  }

  const isActive = (record) => record[2] > 0 && record[3] > 0;
  const penaltyStrength = () => 0.2 + 5.4 * Math.pow(1 - clamp(cfg.holeTolerance, 0, 1), 1.6);

  function geometry() {
    const w = state.refW,
      h = state.refH;
    const radialMotion = cfg.motion === 2 ? cfg.pulse : cfg.amp * 0.65;
    const core = cfg.core * (cfg.motion === 2 ? 1 + cfg.pulse * 0.28 : 1);
    const inner = cfg.inner
      ? Math.min(cfg.innerRad, cfg.outerRad) * cfg.spread * (1 + radialMotion) + cfg.innerSize * 1.2
      : 0;
    const outer = cfg.outer ? cfg.outerRad * cfg.spread * (1 + radialMotion) + cfg.outerSize * 1.2 : 0;
    const spread = Math.max(core, inner, outer) * (cfg.shape === 0 ? Math.SQRT2 : 1);
    return { w, h, pixelsPerRadius: (Math.min(w, h) * cfg.maxRadius * spread) / 255 };
  }

  function footprint(record, map, { w, h, pixelsPerRadius }) {
    if (!isActive(record)) return { mass: 0 };
    // Particle records use top-down Y. Readback and fitting maps start at the bottom.
    const cx = (record[0] / 65535) * (w - 1),
      cy = (1 - record[1] / 65535) * (h - 1);
    const radius = Math.max(1.5, record[2] * pixelsPerRadius + (cfg.blurMode ? 1 : 0));
    const squared = radius * radius;
    let mass = 0,
      hx = 0,
      hy = 0;
    for (let y = Math.max(0, Math.ceil(cy - radius)); y < h && y <= cy + radius; y++) {
      const dy2 = (y - cy) ** 2;
      for (let x = Math.max(0, Math.ceil(cx - radius)); x < w && x <= cx + radius; x++) {
        const weight = (map[y * w + x] * Math.max(0, 1 - ((x - cx) ** 2 + dy2) / squared)) / 40;
        mass += weight;
        hx += weight * x;
        hy += weight * y;
      }
    }
    return mass ? { mass, cx, cy, hx: hx / mass, hy: hy / mass, radius } : { mass: 0 };
  }

  function candidateRecords(id, n, base, info, { w, h }) {
    const [minimum] = app.stagger.tierRadiusRange(app.stagger.tierIndexOf(id, n));
    const minByte = Math.max(1, Math.round((minimum / cfg.maxRadius) * 255));
    const candidates = [];
    let lastRadius = base[2];
    for (const factor of [0.7, 0.46]) {
      const radius = Math.max(minByte, Math.round(base[2] * factor));
      if (radius >= lastRadius) continue;
      const smaller = base.slice();
      smaller[2] = radius;
      candidates.push(smaller);
      lastRadius = radius;
    }

    const dx = info.cx - info.hx,
      dy = info.cy - info.hy;
    const distance = Math.hypot(dx, dy);
    if (info.mass > 0.2 && distance > 0.25 && w > 1 && h > 1) {
      const step = Math.max(1.5, info.radius * 0.48) / distance;
      const x = clamp((info.cx + dx * step) / (w - 1), 0, 1);
      const y = 1 - clamp((info.cy + dy * step) / (h - 1), 0, 1);
      const gentler = Math.max(lastRadius, Math.round(base[2] * 0.8));
      for (const size of new Set([gentler, lastRadius])) {
        const radius = Math.max(minimum, (size / 255) * cfg.maxRadius);
        const shifted = app.candidates.record(x, y, radius, app.candidates.pixel(x, y, radius * 0.65));
        if (isActive(shifted)) candidates.push(shifted);
      }
    }
    candidates.push(new Uint32Array(4));
    return candidates;
  }

  function betweenFrames(a, b, { first, start, end, flagged }, maps, dims) {
    if (first >= end) return 0;
    const origin = a.slice();
    origin.phase = Uint8Array.of(0, end - start + (flagged ? 32 : 0));
    let spill = 0;
    for (let f = first; f < end; f++) {
      const record = f < start ? origin : app.stagger.playbackRecords({ a: origin, b, mix: f - start });
      spill += footprint(record, maps[f], dims).mass;
    }
    return (0.45 * spill) / (end - first);
  }

  function clipConstraints(frames, schedule, f, maps, dims) {
    const { findNext, transitionStart, validTransition, cacheSpanSamples } = app.contamination;
    const nf = frames.length,
      n = schedule[f].length;
    const weight = (state.lossWeights || state.weights).sum;
    const samples = cacheSpanSamples(nf);
    return (id) => {
      if (schedule[f][id] !== f) return null;
      const offset = id * 4;
      const start = f ? transitionStart(id, f, nf, n) : 0;
      const previous = schedule[start][id];
      const origin = f ? frames[previous].data.subarray(offset, offset + 4) : null;
      const end = findNext(schedule, id, f);
      const target = end < nf ? frames[end].data.subarray(offset, offset + 4) : null;
      const incoming = { first: previous + 1, start, end: f, flagged: frames[f].flags[id] === 1 };
      const outgoing = {
        first: f + 1,
        start: target ? transitionStart(id, end, nf, n) : f,
        end,
        flagged: target && frames[end].flags[id] === 1,
      };
      return {
        allows(record) {
          return (
            (!origin || !isActive(origin) || validTransition(origin, record, start, f, samples)) &&
            (!target || !isActive(target) || validTransition(record, target, outgoing.start, end, samples))
          );
        },
        cost(record) {
          const before = origin ? betweenFrames(origin, record, incoming, maps, dims) : 0;
          const after = target ? betweenFrames(record, target, outgoing, maps, dims) : 0;
          return (before + after) / Math.max(1, weight);
        },
        clearFlags() {
          frames[f].flags[id] = 0;
          if (target) frames[end].flags[id] = 0;
        },
      };
    };
  }

  async function clearFrame(map, dims, getConstraints = null) {
    const n = state.records.length / 4;
    const intruders = [];
    for (let id = 0; id < n; id++) {
      const base = state.records.subarray(id * 4, id * 4 + 4);
      if (!isActive(base)) continue;
      const constraints = getConstraints ? getConstraints(id) : null;
      if (getConstraints && !constraints) continue;
      const info = footprint(base, map, dims);
      const spanCost = constraints?.cost(base) || 0;
      if (info.mass > 0.2 || spanCost > 1e-5) intruders.push({ id, info, constraints, spanCost });
    }
    if (!intruders.length) return { adjusted: 0, considered: 0 };
    intruders.sort((a, b) => b.info.mass - a.info.mass || b.spanCost - a.spanCost);

    const holeField = Float32Array.from(map, (v) => v / 40);
    const strength = penaltyStrength();
    const score = () => {
      const fit = app.optimizer.score(0, holeField);
      return { imageLoss: fit.imageLoss, objective: fit.optImageLoss + strength * fit.holeLoss };
    };
    let current = score(),
      adjusted = 0;
    for (const [index, { id, info, constraints, spanCost }] of intruders.entries()) {
      if (state.stop) break;
      const offset = id * 4,
        base = state.records.slice(offset, offset + 4);
      let bestCost = current.objective + strength * spanCost,
        chosen = null,
        chosenFit = null;
      for (const candidate of candidateRecords(id, n, base, info, dims)) {
        const moved = candidate[0] !== base[0] || candidate[1] !== base[1];
        if (moved && isActive(candidate) && constraints && !constraints.allows(candidate)) continue;
        state.records.set(candidate, offset);
        const fit = score();
        const cost = fit.objective + strength * (constraints?.cost(candidate) || 0);
        if (cost + 1e-6 < bestCost) {
          bestCost = cost;
          chosen = candidate;
          chosenFit = fit;
        }
      }
      state.records.set(chosen || base, offset);
      if (chosen) {
        current = chosenFit;
        adjusted++;
        if (!isActive(chosen)) constraints?.clearFlags();
      }
      if (index % 8 === 7) await yieldUI();
    }
    return { adjusted, considered: intruders.length, error: current.imageLoss };
  }

  async function runMakeHolesSingle() {
    if (!cfg.makeHoles || !state.foreground || state.stop) return 0;
    const base = state.records;
    state.records = base.slice();
    let committed = false;
    try {
      const dims = geometry();
      app.controls.status('Checking black areas for particle bleed…');
      await yieldUI();
      if (state.stop) return 0;
      const map = buildHoleWeightMap(state.foreground, dims.w, dims.h);
      const { adjusted, considered } = await clearFrame(map, dims);
      if (state.stop) return 0;
      committed = true;
      app.controls.log('Make holes adjusted ' + adjusted + ' of ' + considered + ' intruding particles.');
      return adjusted;
    } finally {
      if (!committed) state.records = base;
    }
  }

  function prepareFrame(frame, index) {
    state.selected = index;
    state.source = app.images.activeFrameImg(frame);
    state.sourceW = state.source.width;
    state.sourceH = state.source.height;
    app.images.prepare(index, false);
  }

  async function runMakeHolesClip() {
    const frames = state.frames;
    if (
      !cfg.makeHoles ||
      !frames.length ||
      frames.some((frame) => !frame.data || !app.images.activeFrameImg(frame))
    )
      return 0;

    const maps = [];
    for (let f = 0; f < frames.length && !state.stop; f++) {
      prepareFrame(frames[f], f);
      maps.push(buildHoleWeightMap(state.foreground, state.refW, state.refH));
      app.controls.status('Checking black areas in frame ' + (f + 1) + ' / ' + frames.length + '…');
      await yieldUI();
    }
    if (state.stop) return 0;
    await weightPersistentHoles(
      maps,
      Math.max(1, Math.round(state.bakedGroups * 0.75)),
      0.5 + 1.5 * clamp(cfg.holeTolerance, 0, 1),
    );
    if (state.stop) return 0;

    const { buildSchedule, holdFrame, enforceTimelineTransitions, cacheSpanSamples } = app.contamination;
    const schedule = buildSchedule(frames, frames[0].data.length / 4);
    const previous = frames.map(({ data, flags, error }) => ({ data, flags, error }));
    const records = state.records;
    let committed = false,
      total = 0;
    try {
      for (const frame of frames) {
        frame.data = frame.data.slice();
        frame.flags = frame.flags?.slice() || new Uint8Array(schedule[0].length);
      }
      for (let f = 0; f < frames.length && !state.stop; f++) {
        const frame = frames[f];
        holdFrame(frames, schedule, f);
        prepareFrame(frame, f);
        const dims = geometry();
        state.records = frame.data;
        const result = await clearFrame(maps[f], dims, clipConstraints(frames, schedule, f, maps, dims));
        if (result.error !== undefined) frame.error = result.error;
        total += result.adjusted;
        $('progress').value = (f + 1) / frames.length;
        app.controls.status(
          'Make holes · frame ' + (f + 1) + ' / ' + frames.length + ' · ' + total + ' adjusted',
        );
        await yieldUI();
      }
      if (state.stop) return 0;
      await enforceTimelineTransitions(frames, schedule, cacheSpanSamples(frames.length));
      if (state.stop) return 0;
      committed = true;
      app.controls.log('Make holes adjusted ' + total + ' particles across the clip.');
      return total;
    } finally {
      if (!committed) {
        frames.forEach((frame, index) => Object.assign(frame, previous[index]));
        state.records = records;
      }
      state.intervalCache = null;
    }
  }

  app.holes = { buildHoleWeightMap, runMakeHolesSingle, runMakeHolesClip };
})(SwarmBaker);
