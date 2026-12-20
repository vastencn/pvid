// Multi-pass forward-contamination eviction and priority-guided reallocation.

'use strict';

((app) => {
  const state = app.state;
  const { cfg } = state;
  const { $, clamp, yieldUI } = app.util;

  // Minimum perceptual color distance from a blob's RGB to ANY foreground pixel in its spatial vicinity.
  function vicinityColorMismatch(bxNorm, byNorm, rNorm, packedColor, mImg, cutoff, acceptedDistance = -1) {
    const { w, h, raw, rgb } = mImg,
      shortSide = Math.min(w, h),
      cx = bxNorm * (w - 1),
      cy = (1 - byNorm) * (h - 1),
      vicinityPx = clamp(Math.round(Math.max(rNorm * shortSide * 1.45, shortSide * 0.055)), 3, 22),
      r2Max = vicinityPx * vicinityPx,
      [br, bg, bb] = app.images.unpackRGB(packedColor),
      byLuma = app.images.luma(br, bg, bb);
    const x0 = Math.max(0, Math.floor(cx - vicinityPx)),
      x1 = Math.min(w - 1, Math.ceil(cx + vicinityPx)),
      y0 = Math.max(0, Math.floor(cy - vicinityPx)),
      y1 = Math.min(h - 1, Math.ceil(cy + vicinityPx));

    let minDist = 1,
      fgCount = 0;
    if (state.grayMode) {
      for (let py = y0; py <= y1; py++) {
        const dy = py - cy,
          dy2 = dy * dy,
          row = py * w;
        for (let px = x0; px <= x1; px++) {
          const dx = px - cx;
          if (dx * dx + dy2 > r2Max) continue;
          const k = (row + px) * 4;
          if (raw[k] <= cutoff) continue;
          fgCount++;
          const d = Math.abs(rgb[k] - byLuma) / 255;
          if (d <= acceptedDistance) return d;
          if (d < minDist) minDist = d;
        }
      }
    } else {
      const brg = br - bg,
        bbg = bb - bg;
      for (let py = y0; py <= y1; py++) {
        const dy = py - cy,
          dy2 = dy * dy,
          row = py * w;
        for (let px = x0; px <= x1; px++) {
          const dx = px - cx;
          if (dx * dx + dy2 > r2Max) continue;
          const k = (row + px) * 4;
          if (Math.max(raw[k], raw[k + 1], raw[k + 2]) <= cutoff) continue;
          fgCount++;
          const pr = rgb[k],
            pg = rgb[k + 1],
            pb = rgb[k + 2],
            dr = br - pr,
            dg = bg - pg,
            db = bb - pb,
            dRG = brg - (pr - pg),
            dBG = bbg - (pb - pg);
          const d = Math.sqrt((dr * dr + dg * dg + db * db + 1.5 * (dRG * dRG + dBG * dBG)) / (6 * 65025));
          if (d <= acceptedDistance) return d;
          if (d < minDist) minDist = d;
        }
      }
    }
    return fgCount === 0 ? 1 : minDist;
  }

  function isContaminant(record, image, threshold) {
    if (record[2] <= 2 || !record[3]) return false;
    return (
      vicinityColorMismatch(
        record[0] / 65535,
        record[1] / 65535,
        (record[2] / 255) * cfg.maxRadius,
        record[3],
        image,
        cfg.blackCutoff,
        threshold,
      ) > threshold
    );
  }

  function buildSchedule(frames, n) {
    const schedule = [];
    for (let frame = 0; frame < frames.length; frame++) {
      const previous = schedule[frame - 1];
      schedule.push(
        Int16Array.from({ length: n }, (_, id) =>
          app.stagger.scheduled(id, frame, state.bakedGroups, state.bakedMaxGroups, frames.length, n)
            ? frame
            : previous[id],
        ),
      );
    }
    return schedule;
  }

  function holdFrame(frames, schedule, frame) {
    if (!frame) return;
    const data = frames[frame].data;
    const previous = frames[frame - 1].data;
    for (let id = 0; id < schedule[frame].length; id++) {
      if (schedule[frame][id] !== frame) {
        const offset = id * 4;
        data.set(previous.subarray(offset, offset + 4), offset);
      }
    }
  }

  function probesAt(frames, index) {
    const probes = [];
    const frame = app.images.activeFrameImg(frames[index]);
    if (frame) probes.push({ mix: 0, image: app.motion.getMotionImg(frame, index, true) });
    const samples = frames[index + 1]?.motionSamples || [];
    const step = Math.max(1, Math.floor(samples.length / 2));
    for (let i = 0; i < samples.length; i += step) {
      const sample = samples[i];
      const image = (state.grayMode ? sample.imgGray : sample.imgColor) || sample.img;
      if (image) probes.push({ mix: sample.t, image: app.motion.getMotionImg(image, index + 1, false) });
    }
    return probes;
  }

  function findNext(schedule, id, first) {
    let end = first + 1;
    while (end < schedule.length && schedule[end][id] !== end) end++;
    return end;
  }

  function transitionStart(id, end, nf, n) {
    return app.stagger.startOfTarget(id, end, state.bakedGroups, state.bakedMaxGroups, nf, n);
  }

  function flagContaminant(kills, frames, schedule, i, id, mix) {
    const end = findNext(schedule, id, i);
    if (end === frames.length) {
      kills[schedule[i][id]][id] = 1;
      return;
    }

    const start = transitionStart(id, end, frames.length, schedule[i].length);
    const origin = schedule[start][id];
    const offset = id * 4;
    const activeOrigin = frames[origin].data[offset + 2] && frames[origin].data[offset + 3];
    const activeTarget = frames[end].data[offset + 2] && frames[end].data[offset + 3];
    const fraction = (i - start + mix) / (end - start);
    if (i < start || !activeTarget || (frames[end].flags?.[id] === 1 && activeOrigin && fraction < 1 / 3)) {
      kills[origin][id] = 1;
    } else if (!activeOrigin || (frames[end].flags?.[id] === 1 && fraction >= 2 / 3)) {
      kills[end][id] = 1;
    } else {
      if (fraction <= 0.75) kills[origin][id] = 1;
      if (fraction >= 0.25) kills[end][id] = 1;
    }
  }

  async function scanTimeline(frames, schedule, threshold, progress) {
    const n = schedule[0].length;
    const kills = frames.map(() => new Uint8Array(n));
    for (let i = 0; i < frames.length && !state.stop; i++) {
      const pair = i < frames.length - 1 ? app.stagger.intervalPair(i) : null;
      for (const { mix, image } of probesAt(frames, i)) {
        const records = pair ? app.stagger.playbackRecords({ ...pair, mix }) : frames[i].data;
        for (let id = 0; id < n; id++) {
          if (isContaminant(records.subarray(id * 4, id * 4 + 4), image, threshold))
            flagContaminant(kills, frames, schedule, i, id, mix);
        }
      }
      progress(i + 1, false);
      await yieldUI();
    }
    return kills;
  }

  function transitionIsClean(a, b, first, start, end, probes, threshold) {
    const origin = a.slice();
    origin.phase = Uint8Array.of(0, end - start);
    for (let f = first; f < end; f++) {
      for (const { mix, image } of probes(f)) {
        const record =
          f < start ? origin : app.stagger.playbackRecords({ a: origin, b, mix: f - start + mix });
        if (isContaminant(record, image, threshold)) return false;
      }
    }
    return true;
  }

  function validTransition(a, b, start, end, samples) {
    return app.motion.motionEvidence(
      a,
      b,
      samples(start, end),
      cfg.motionSensitivity,
      cfg.blackCutoff,
      app.stagger.spanMaxTravel(end - start),
      state.sourceW,
      state.sourceH,
    ).valid;
  }

  function isActive(record) {
    return record[2] > 0 && record[3] > 0;
  }

  function becomesOccluded(record, start, end) {
    return (
      cfg.flowTrack &&
      app.motionField.traceTrajectory(start, end, record[0] / 65535, record[1] / 65535)?.occluded
    );
  }

  function fitCandidate(id, f, candidate, frames, schedule, probes, samples, threshold, kills, origin) {
    const nf = frames.length;
    const n = schedule[f].length;
    const offset = id * 4;
    if (f) {
      const { record, first, start } = origin;
      if (isActive(record) && !validTransition(record, candidate, start, f, samples)) return null;
      if (!transitionIsClean(record, candidate, first, start, f, probes, threshold)) return null;
    }

    const end = findNext(schedule, id, f);
    if (end < nf) {
      const start = transitionStart(id, end, nf, n);
      const target = frames[end].data.subarray(offset, offset + 4);
      const activeTarget = isActive(target);
      if (
        (!activeTarget || validTransition(candidate, target, start, end, samples)) &&
        transitionIsClean(candidate, target, f, start, end, probes, threshold)
      )
        return { zeroNextEnd: !activeTarget && becomesOccluded(candidate, start, end) ? end : -1 };
      if (
        !activeTarget ||
        !cfg.contaminationCleanup ||
        cfg.contaminationPasses <= 0 ||
        !(kills[end][id] || becomesOccluded(candidate, start, end)) ||
        !transitionIsClean(candidate, new Uint32Array(4), f, start, end, probes, threshold)
      )
        return null;
      return { zeroNextEnd: end };
    } else if (probes(f).some(({ image }) => isContaminant(candidate, image, threshold))) return null;
    return { zeroNextEnd: -1 };
  }

  async function enforceTimelineTransitions(frames, schedule, samples) {
    const nf = frames.length,
      n = schedule[0].length;
    for (let f = 1; f < nf && !state.stop; f++) {
      holdFrame(frames, schedule, f);
      const { data, flags } = frames[f];
      for (let id = 0; id < n; id++) {
        if (schedule[f][id] !== f) continue;
        const offset = id * 4,
          start = transitionStart(id, f, nf, n),
          origin = frames[start].data.subarray(offset, offset + 4),
          target = data.subarray(offset, offset + 4);
        if (!isActive(origin) || !isActive(target)) flags[id] = 0;
        else if (flags[id] !== 1 && !validTransition(origin, target, start, f, samples)) flags[id] = 1;
      }
      await yieldUI();
    }
  }

  function cacheSpanSamples(nf) {
    const sampleCache = new Map();
    return (start, end) => {
      const key = start * nf + end;
      if (!sampleCache.has(key)) sampleCache.set(key, app.motion.spanSamples(start, end));
      return sampleCache.get(key);
    };
  }

  async function reallocate(frames, schedule, kills, fadeStops, threshold, progress) {
    let allocated = 0;
    const nf = frames.length,
      n = schedule[0].length,
      samples = cacheSpanSamples(nf);
    for (let f = 0; f < nf && !state.stop; f++) {
      holdFrame(frames, schedule, f);
      const frame = frames[f];
      state.selected = f;
      state.source = app.images.activeFrameImg(frame);
      state.sourceW = state.source.width;
      state.sourceH = state.source.height;
      app.images.prepare(f, false);
      state.records = frame.data;
      let current = app.optimizer.score(0);
      state.bestResidual = current.residual;
      const cache = new Map();
      const probes = (index) => {
        if (!cache.has(index)) cache.set(index, probesAt(frames, index));
        return cache.get(index);
      };

      if (state.foregroundIndices.length) {
        for (let id = 0; id < n && !state.stop; id++) {
          const offset = id * 4;
          if (
            fadeStops[f][id] ||
            schedule[f][id] !== f ||
            (state.records[offset + 2] && state.records[offset + 3])
          )
            continue;
          let origin = null;
          if (f) {
            const start = transitionStart(id, f, nf, n);
            const first = schedule[start][id];
            const record = frames[first].data.subarray(offset, offset + 4);
            origin = { record, first, start };
            if (isActive(record) && becomesOccluded(record, start, f)) {
              frame.flags[id] = 0;
              fadeStops[f][id] = 1;
              continue;
            }
          }
          const end = findNext(schedule, id, f);
          const target = end < nf ? frames[end].data.subarray(offset, offset + 4) : null;
          const start = end < nf ? transitionStart(id, end, nf, n) : f;
          const hasActiveOrigin = origin && isActive(origin.record);
          const anchor = hasActiveOrigin ? origin.record : target && isActive(target) ? target : null;
          const maxTravel = app.stagger.spanMaxTravel(hasActiveOrigin ? f - origin.start : end - start);
          const field = app.priority.buildTierField(
            app.stagger.tierIndexOf(id, n),
            current.residual,
            f,
            state.records,
          );
          let chosen = null,
            chosenFit = null,
            best = current;
          for (let trial = 0; trial < cfg.initTrials; trial++) {
            const point = anchor
              ? app.candidates.weightedPointNear(field, anchor, maxTravel)
              : app.candidates.weightedPoint(field);
            if (!point) break;
            const candidate = app.candidates.candidateAt(...point, id, n, field);
            if (!candidate[2] || !candidate[3]) continue;
            const fit = fitCandidate(
              id,
              f,
              candidate,
              frames,
              schedule,
              probes,
              samples,
              threshold,
              kills,
              origin,
            );
            if (fit === null) continue;
            state.records.set(candidate, offset);
            const score = app.optimizer.score(0);
            if (score.optImageLoss + 1.2e-5 < best.optImageLoss) {
              chosen = candidate;
              chosenFit = fit;
              best = score;
            }
          }

          if (chosen) {
            state.records.set(chosen, offset);
            frame.flags[id] = 0;
            if (chosenFit.zeroNextEnd >= 0) {
              frames[chosenFit.zeroNextEnd].data.fill(0, offset, offset + 4);
              frames[chosenFit.zeroNextEnd].flags[id] = 0;
              fadeStops[chosenFit.zeroNextEnd][id] = 1;
              const next = findNext(schedule, id, chosenFit.zeroNextEnd);
              if (next < nf) frames[next].flags[id] = 0;
            }
            if (end < nf) frames[end].flags[id] = 0;
            current = best;
            state.bestResidual = best.residual;
            allocated++;
          } else {
            state.records.fill(0, offset, offset + 4);
            frame.flags[id] = 0;
            if (end < nf) frames[end].flags[id] = 0;
          }
          if (id % 8 === 0) await yieldUI();
        }
      }
      frame.error = current.imageLoss;
      progress(f + 1, true);
      await yieldUI();
    }
    if (!state.stop) await enforceTimelineTransitions(frames, schedule, samples);
    return allocated;
  }

  async function runContaminationPasses() {
    const cleanup = cfg.contaminationCleanup && cfg.contaminationPasses > 0;
    const fill = cfg.postContamFill;
    const passes = cleanup ? cfg.contaminationPasses : Number(fill);
    const frames = state.frames;
    const counts = { evicted: 0, reallocated: 0 };
    if (
      passes <= 0 ||
      frames.length < 2 ||
      frames.some((frame) => !frame.data || !app.images.activeFrameImg(frame))
    )
      return counts;

    const schedule = buildSchedule(frames, frames[0].data.length / 4);
    const fadeStops = schedule.map((row) => new Uint8Array(row.length));
    for (let pass = 0; pass < passes && !state.stop; pass++) {
      state.intervalCache = null;
      const progress = (frame, allocating) => {
        const fraction = frame / frames.length;
        const scanShare = cleanup && fill ? 0.4 : Number(cleanup);
        $('progress').value =
          (pass + (allocating ? scanShare + fraction * (1 - scanShare) : fraction * scanShare)) / passes;
        app.controls.status(
          `Contamination pass ${pass + 1}/${passes}: ${allocating ? 'reallocating' : 'scanning'} frame ${frame}/${frames.length}`,
        );
      };
      const kills = cleanup
        ? await scanTimeline(frames, schedule, cfg.contaminationThreshold, progress)
        : frames.map(() => new Uint8Array(schedule[0].length));
      if (state.stop) break;
      const evicted = kills.reduce((sum, frame) => sum + frame.reduce((count, flag) => count + flag, 0), 0);
      const hasFreeSlot =
        fill &&
        schedule.some((row, frame) =>
          row.some(
            (owner, id) =>
              owner === frame &&
              !fadeStops[frame][id] &&
              !isActive(frames[frame].data.subarray(id * 4, id * 4 + 4)),
          ),
        );
      if (!evicted && !hasFreeSlot) {
        app.controls.log(`Contamination pass ${pass + 1}/${passes}: no forward contaminants or free slots.`);
        break;
      }

      const previous = frames.map(({ data, flags, error }) => ({ data, flags, error }));
      let committed = false;
      try {
        frames.forEach((frame, f) => {
          frame.data = frame.data.slice();
          frame.flags = frame.flags?.slice() || new Uint8Array(schedule[f].length);
          kills[f].forEach((kill, id) => {
            if (!kill) return;
            frame.data.fill(0, id * 4, id * 4 + 4);
            frame.flags[id] = 0;
          });
        });
        let allocated = 0;
        if (fill) {
          allocated = await reallocate(
            frames,
            schedule,
            kills,
            fadeStops,
            cfg.contaminationThreshold,
            progress,
          );
        } else {
          await enforceTimelineTransitions(frames, schedule, cacheSpanSamples(frames.length));
        }
        if (state.stop) break;
        counts.evicted += evicted;
        counts.reallocated += allocated;
        committed = true;
        app.controls.log(
          `Contamination pass ${pass + 1}/${passes}: evicted ${evicted}, reallocated ${allocated}.`,
        );
        if (!evicted && !allocated) break;
      } finally {
        if (!committed) frames.forEach((frame, index) => Object.assign(frame, previous[index]));
        state.intervalCache = null;
      }
    }
    state.intervalCache = null;
    if (!state.stop) $('progress').value = 1;
    return counts;
  }

  app.contamination = {
    vicinityColorMismatch,
    buildSchedule,
    findNext,
    transitionStart,
    holdFrame,
    enforceTimelineTransitions,
    cacheSpanSamples,
    validTransition,
    runContaminationPasses,
  };
})(SwarmBaker);
