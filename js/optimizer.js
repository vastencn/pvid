// GPU-scored fitting and refinement for a frame.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $, clamp, rng, yieldUI } = app.util;

  let readBuffer = null,
    flowTargetAnchor = null;

  function score(temporalWeight = cfg.temporal, holeField = null) {
    const n = state.refW * state.refH;
    if (!readBuffer || readBuffer.length !== n * 4) readBuffer = new Uint8Array(n * 4);
    state.backend.upload(state.records);
    let loss = 0,
      rawLoss = 0,
      holeLoss = 0;
    const residual = holeField ? null : new Float32Array(n),
      lw = state.lossWeights || state.weights,
      phases = cfg.phaseSamples;
    for (let j = 0; j < phases; j++) {
      const t = j === 0 ? 0 : j * 1.71;
      const out = state.backend.render(state.records, t, app.renderer.dimensions());
      state.backend.read(out, readBuffer);
      let sum = 0,
        rawSum = 0,
        bleed = 0;
      if (state.grayMode) {
        for (let i = 0; i < n; i++) {
          const k = i * 4,
            dy = readBuffer[k] - state.reference[k],
            baseE = (dy * dy) / 65025,
            e = baseE * lw[i];
          rawSum += baseE * state.weights[i];
          const foreground = state.foreground[i];
          if (!holeField || foreground) sum += e;
          if (foreground && residual) residual[i] += e / phases;
          if (holeField?.[i] && readBuffer[k] > 2)
            bleed += (0.35 + 0.65 * Math.sqrt(readBuffer[k] / 255)) * holeField[i];
        }
      } else {
        for (let i = 0; i < n; i++) {
          const k = i * 4,
            dr = readBuffer[k] - state.reference[k],
            dg = readBuffer[k + 1] - state.reference[k + 1],
            db = readBuffer[k + 2] - state.reference[k + 2],
            dRG = dr - dg,
            dBG = db - dg,
            baseE = (dr * dr + dg * dg + db * db + 1.25 * (dRG * dRG + dBG * dBG)) / (3 * 65025),
            e = baseE * lw[i];
          rawSum += baseE * state.weights[i];
          const foreground = state.foreground[i];
          if (!holeField || foreground) sum += e;
          if (foreground && residual) residual[i] += e / phases;
          if (holeField?.[i]) {
            const level = Math.max(readBuffer[k], readBuffer[k + 1], readBuffer[k + 2]);
            if (level > 2) bleed += (0.35 + 0.65 * Math.sqrt(level / 255)) * holeField[i];
          }
        }
      }
      loss += sum / lw.sum / phases;
      rawLoss += rawSum / state.weights.sum / phases;
      holeLoss += bleed / lw.sum / phases;
    }
    const imageLoss = rawLoss,
      optImageLoss = loss;
    const anchorRef = flowTargetAnchor || state.temporalAnchor;
    if (anchorRef && temporalWeight) {
      let penalty = 0;
      const nb = state.records.length / 4;
      for (let id = 0; id < nb; id++) {
        const k = id * 4;
        if (!state.records[k + 2] || !anchorRef[k + 2]) continue;
        const dx = (state.records[k] - anchorRef[k]) / 65535,
          dy = (state.records[k + 1] - anchorRef[k + 1]) / 65535;
        // Tier 0 persistent background blobs get stronger anchor stability so passing foregrounds don't drag them away!
        const tierWeight = cfg.multiPass && app.stagger.tierIndexOf(id, nb) === 0 ? 2.4 : 1.0;
        penalty += (dx * dx + dy * dy) * tierWeight;
      }
      loss += (temporalWeight * penalty) / Math.max(1, nb);
    }
    state.evaluations++;
    return { loss, residual, imageLoss, optImageLoss, holeLoss };
  }

  function keepsSeed(candidate, seed) {
    // Refine coverage and color without expanding or moving the validated footprint.
    return (
      candidate[0] === seed[0] &&
      candidate[1] === seed[1] &&
      candidate[2] >= Math.ceil(seed[2] * 0.75) &&
      candidate[2] <= seed[2] &&
      candidate[3] > 0 &&
      app.images
        .unpackRGB(candidate[3])
        .every((channel, index) => Math.abs(channel - ((seed[3] >>> (16 - index * 8)) & 255)) <= 24)
    );
  }

  async function bake(refineOnly = false, seedFrame = null) {
    if (!state.source || (state.baking && !state.batch)) return;
    app.controls.setBusy(true);
    if (!state.batch) state.stop = false;
    if (!state.frames.length) state.holesCleared = 0;
    state.evaluations = 0;
    state.fitError = null;
    flowTargetAnchor = null;
    state.random = rng((cfg.seed + (refineOnly ? 92821 : 0)) >>> 0);
    const started = performance.now(),
      old = state.records.slice();
    let lastUpdate = 0;
    try {
      app.images.prepare(state.selected, true);
      const n = refineOnly ? state.records.length / 4 : cfg.count,
        nf = state.frames.length || 1;
      const transition = !!state.temporalAnchor;
      if (transition) state.frames[state.selected].flags = new Uint8Array(n);
      if (!refineOnly) state.records = new Uint32Array(n * 4);
      const locked = seedFrame?.locked.slice();
      if (locked) {
        for (let i = 0; i < n; i++) {
          if (!locked[i]) continue;
          const k = i * 4;
          const record = seedFrame.data.subarray(k, k + 4);
          // A downsampled volume can put a seed on the edge of a full-resolution mask.
          if (app.candidates.isForeground(record[0] / 65535, record[1] / 65535)) state.records.set(record, k);
          else locked[i] = 0;
        }
      }
      const hasSeeds = locked?.some(Boolean);
      if (refineOnly) {
        for (let i = 0; i < n; i++) {
          const k = i * 4;
          if (state.records[k + 2] && state.records[k + 3])
            state.records[k + 3] = app.images.quantRGB(app.images.unpackRGB(state.records[k + 3]));
          if (
            !transition &&
            (!app.candidates.isForeground(state.records[k] / 65535, state.records[k + 1] / 65535) ||
              !state.records[k + 3])
          )
            state.records.fill(0, k, k + 4);
        }
      }

      const scheduledIds = [],
        transitions = new Map(),
        transitionSamples = new Map();
      if (transition) {
        for (let i = 0; i < n; i++) {
          if (!app.stagger.scheduled(i, state.selected, state.bakedGroups, state.bakedMaxGroups, nf, n))
            continue;
          scheduledIds.push(i);
          const start = app.stagger.startOfTarget(
              i,
              state.selected,
              state.bakedGroups,
              state.bakedMaxGroups,
              nf,
              n,
            ),
            origin = (state.frames[start]?.data || state.temporalAnchor).subarray(i * 4, i * 4 + 4);
          if (origin[2] && origin[3])
            transitions.set(i, {
              start,
              origin,
              maxTravel: app.stagger.spanMaxTravel(state.selected - start),
            });
        }
        if (scheduledIds.length === 0) {
          state.records.set(state.temporalAnchor);
          state.fitError = score().imageLoss;
          state.hasFit = true;
          state.backend.upload(state.records);
          app.renderer.redraw(0);
          app.controls.metrics();
          $('progress').value = 1;
          app.controls.status(
            `${state.grayMode ? '[GRAY]' : '[COLOR]'} Frame ${state.selected + 1}: hold frame (0 blobs scheduled)`,
          );
          return;
        }
      }

      let current = score();
      state.bestResidual = current.residual;
      const vPasses = cfg.voronoiPasses;
      const activeCount = transition ? scheduledIds.length : n;
      let total =
          (refineOnly ? 0 : n) +
          (cfg.multiPass && !refineOnly ? vPasses * 3 : vPasses) +
          activeCount * (cfg.iterations + (cfg.reclaimOccluded && cfg.iterations > 0 ? 1 : 0)) +
          (transition ? scheduledIds.length : 0),
        done = 0;

      if (!state.foregroundIndices.length) {
        if (transition) {
          for (const i of scheduledIds) state.records.fill(0, i * 4, i * 4 + 4);
        } else state.records.fill(0);
        state.fitError = score().imageLoss;
        state.hasFit = true;
        if (app.project && !state.frames.length) state.bakedSWM = app.swm.encode(state.grayMode);
        state.backend.upload(state.records);
        app.renderer.redraw(0);
        app.controls.metrics();
        $('progress').value = 1;
        app.controls.status('All pixels are masked/background — no active blobs needed.');
        return;
      }

      const modeTag = state.grayMode ? '[GRAY]' : '[COLOR]';
      async function update(label, force = false) {
        const now = performance.now();
        if (!force && now - lastUpdate < 70) return;
        lastUpdate = now;
        state.fitError = current.imageLoss;
        app.controls.metrics();
        $('progress').value = total ? Math.min(1, done / total) : 1;
        app.controls.status(
          `${modeTag} ${label} · ${done}/${total} steps · ${((now - started) / 1000).toFixed(1)} s`,
        );
        state.backend.upload(state.records);
        app.renderer.redraw(0);
        await yieldUI();
      }
      await update('Starting', true);

      // 3-PASS SPATIOTEMPORAL COARSE-TO-FINE SEEDING & RELAXATION (Frame 0 / Single Image)
      if (!refineOnly) {
        const splits = cfg.multiPass ? app.stagger.tierSplits(n) : [0, n];
        const movable = hasSeeds ? Uint8Array.from(locked, (value) => Number(!value)) : null;
        const sort = cfg.zSort && !hasSeeds;
        const tierNames = [
          'Pass 1/3 (Persistent Max-stagger)',
          'Pass 2/3 (Morphing Mid-stagger)',
          'Pass 3/3 (Detail Min-stagger)',
        ];
        for (let tIdx = 0; tIdx < splits.length - 1 && !state.stop; tIdx++) {
          const lo = splits[tIdx],
            hi = splits[tIdx + 1];
          const label = cfg.multiPass ? tierNames[tIdx] : 'Placing blobs';
          for (let i = lo; i < hi && !state.stop; i++) {
            if (locked?.[i]) {
              done++;
              continue;
            }
            const tierField = app.candidates.buildTierField(
              tIdx,
              hasSeeds || i > lo || tIdx > 0 ? state.bestResidual : null,
            );
            let best = null,
              bestScore = Infinity,
              chosen = null;
            for (let trial = 0; trial < cfg.initTrials; trial++) {
              let p =
                cfg.init === 'uniform'
                  ? app.candidates.gridPoint(i, n)
                  : app.candidates.weightedPoint(tierField);
              if (trial > 0 && cfg.init === 'uniform')
                p = [
                  clamp(p[0] + (state.random() - 0.5) * 0.08, 0, 1),
                  clamp(p[1] + (state.random() - 0.5) * 0.08, 0, 1),
                ];
              let c = app.candidates.candidateAt(...p, i, n, tierField);
              state.records.set(c, i * 4);
              let v = score();
              if (v.loss < bestScore) {
                bestScore = v.loss;
                best = v;
                chosen = c;
              }
            }
            if (bestScore < current.loss) {
              state.records.set(chosen, i * 4);
              current = best;
              state.bestResidual = current.residual;
            } else state.records.fill(0, i * 4, i * 4 + 4);
            done++;
            await update(label);
          }
          // Relax each tier immediately over its spatiotemporal domain before locking the residual for the next finer tier!
          if (vPasses > 0 && !state.stop) {
            for (let vp = 0; vp < vPasses && !state.stop; vp++) {
              const snap = state.records.slice();
              const tf = app.candidates.buildTierField(tIdx, state.bestResidual);
              app.candidates.voronoiRelax(state.records, tf, movable, lo, hi);
              if (sort) app.candidates.sortRecordsWithinTiers(state.records);
              const v = score();
              if ((vp === 0 && sort) || v.loss <= current.loss * 1.015) {
                current = v;
                state.bestResidual = v.residual;
              } else state.records.set(snap);
              done++;
              await update(`${label} · Voronoi ${vp + 1}/${vPasses}`);
            }
          }
        }
        if (sort && !state.stop) {
          app.candidates.sortRecordsWithinTiers(state.records);
          current = score();
          state.bestResidual = current.residual;
        }
      } else if (
        transition &&
        cfg.flowTrack &&
        state.frames.length > 1 &&
        app.images.activeFrameImg(state.frames[state.selected])
      ) {
        // Scale + Patch-Flow Trajectory Prediction (with persistence shielding for static Tier-0 background blobs!)
        const chainCache = new Map();
        flowTargetAnchor = state.temporalAnchor.slice();
        let trackedHere = 0;
        for (const i of scheduledIds) {
          if (state.stop) break;
          const k = i * 4;
          if (locked?.[i]) {
            flowTargetAnchor.set(state.records.subarray(k, k + 4), k);
            continue;
          }
          const span = transitions.get(i);
          if (!span) continue;
          const { start, origin: originRec, maxTravel } = span;
          const traj = app.motionField.traceTrajectory(
            start,
            state.selected,
            originRec[0] / 65535,
            originRec[1] / 65535,
          );
          if (traj?.occluded) {
            state.records.fill(0, k, k + 4);
            flowTargetAnchor.fill(0, k, k + 4);
            continue;
          }

          // Persistence Shield: if a Tier-0 background blob sits on a verified high-persistence spot that is still foreground,
          // hold its spatial post steady so passing foreground blobs render over it without dragging the background away!
          const staticOrigin =
            !traj || Math.hypot(traj.x - originRec[0] / 65535, traj.y - originRec[1] / 65535) < 0.01;
          if (staticOrigin && cfg.multiPass && app.stagger.tierIndexOf(i, n) === 0 && state.clipPersistMap) {
            const ox = clamp(Math.round((originRec[0] / 65535) * (state.refW - 1)), 0, state.refW - 1);
            const oy = clamp(Math.round((1 - originRec[1] / 65535) * (state.refH - 1)), 0, state.refH - 1);
            const gi = oy * state.refW + ox;
            if (state.clipPersistMap[gi] > 0.72 && state.foreground[gi]) {
              const rNorm = (originRec[2] / 255) * cfg.maxRadius;
              const held = app.candidates.record(
                originRec[0] / 65535,
                originRec[1] / 65535,
                rNorm,
                app.candidates.pixel(originRec[0] / 65535, originRec[1] / 65535, rNorm * 0.7),
              );
              if (held[2] && held[3]) {
                state.records.set(held, k);
                flowTargetAnchor.set(held, k);
                continue;
              }
            }
          }

          if (!chainCache.has(start)) {
            const chain = [];
            const sImg = app.images.activeFrameImg(state.frames[start]);
            if (sImg) chain.push(app.motion.getMotionImg(sImg, start, true));
            for (const s of app.motion.spanSamples(start, state.selected)) chain.push(s);
            const eImg = app.images.activeFrameImg(state.frames[state.selected]);
            if (eImg) chain.push(app.motion.getMotionImg(eImg, state.selected, true));
            chainCache.set(start, chain);
          }
          const adv = app.motion.advectBlobAlongSamples(
            originRec,
            i,
            n,
            chainCache.get(start),
            cfg.blackCutoff,
            maxTravel,
            traj,
          );
          if (adv && app.motion.travelPercent(originRec, adv, state.sourceW, state.sourceH) <= maxTravel) {
            state.records.set(adv, k);
            flowTargetAnchor.set(adv, k);
            if (adv[0] !== originRec[0] || adv[1] !== originRec[1] || adv[2] !== originRec[2]) trackedHere++;
          }
        }
        state.motionFlowTracked += trackedHere;
        current = score();
        state.bestResidual = current.residual;
        await update(`Flow+scale tracked ${trackedHere}/${scheduledIds.length} blobs`, true);

        if (vPasses > 0 && !state.stop) {
          const movable = new Uint8Array(n);
          for (const i of scheduledIds)
            if (!locked?.[i] && transitions.has(i) && state.records[i * 4 + 2]) movable[i] = 1;
          for (let vp = 0; vp < vPasses && !state.stop; vp++) {
            const snap = state.records.slice(),
              relaxed = state.records.slice();
            const field = app.candidates.buildTierField(2, state.bestResidual);
            app.candidates.voronoiRelax(relaxed, field, movable, 0, n);
            for (const i of scheduledIds) {
              if (!movable[i]) continue;
              const k = i * 4;
              if (!relaxed[k + 2]) continue;
              const blend = app.stagger.tierIndexOf(i, n) === 0 ? 0.25 : 0.5;
              const bx = app.stagger.q12(Math.round(state.records[k] * (1 - blend) + relaxed[k] * blend)),
                by = app.stagger.q12(Math.round(state.records[k + 1] * (1 - blend) + relaxed[k + 1] * blend));
              const { origin, maxTravel } = transitions.get(i);
              if (
                app.candidates.isForeground(bx / 65535, by / 65535) &&
                app.motion.travelPercent(origin, [bx, by], state.sourceW, state.sourceH) <= maxTravel
              ) {
                state.records[k] = bx;
                state.records[k + 1] = by;
                state.records[k + 2] = Math.round(
                  state.records[k + 2] * (1 - blend) + relaxed[k + 2] * blend,
                );
                state.records[k + 3] = relaxed[k + 3];
              }
            }
            const v = score();
            if (v.loss <= current.loss * 1.01) {
              current = v;
              state.bestResidual = v.residual;
            } else state.records.set(snap);
            done++;
            await update(`Transition Voronoi ${vp + 1}/${vPasses}`);
          }
        }
      }

      // GPU Readback Refinement
      const order = transition ? scheduledIds.slice() : Array.from({ length: n }, (_, i) => i);
      for (let pass = 0; pass < cfg.iterations && !state.stop; pass++) {
        for (let i = order.length - 1; i > 0; i--) {
          const j = Math.floor(state.random() * (i + 1));
          [order[i], order[j]] = [order[j], order[i]];
        }
        for (let k = 0; k < order.length && !state.stop; k++) {
          const i = order[k],
            base = state.records.slice(i * 4, i * 4 + 4);
          if (transition && (!base[2] || (!state.temporalAnchor[i * 4 + 2] && !locked?.[i]))) {
            done++;
            continue;
          }
          const tf =
            base[2] === 0
              ? app.candidates.buildTierField(app.stagger.tierIndexOf(i, n), state.bestResidual)
              : null;
          const span = transitions.get(i);
          const c =
            base[2] === 0
              ? app.candidates.candidateAt(...app.candidates.weightedPoint(tf), i, n, tf)
              : app.candidates.mutate(base, i, pass, span?.origin, span?.maxTravel);
          if (locked?.[i] && !keepsSeed(c, seedFrame.data.subarray(i * 4, i * 4 + 4))) {
            done++;
            continue;
          }
          if (!c.every((v, j) => v === base[j])) {
            state.records.set(c, i * 4);
            let v = score();
            if (v.loss + 1e-10 < current.loss) {
              current = v;
              state.bestResidual = v.residual;
            } else state.records.set(base, i * 4);
          }
          done++;
          await update(`GPU refining ${pass + 1}/${cfg.iterations}`);
        }
        if (!transition && !hasSeeds && cfg.zSort && pass === Math.floor(cfg.iterations / 2) && !state.stop) {
          app.candidates.sortRecordsWithinTiers(state.records);
          current = score();
          state.bestResidual = current.residual;
        }
      }

      if (cfg.iterations > 0 && !state.stop && !transition && !hasSeeds && cfg.zSort) {
        app.candidates.sortRecordsWithinTiers(state.records);
        if (!cfg.reclaimOccluded) current = score();
      }
      if (cfg.reclaimOccluded && cfg.iterations > 0 && !state.stop) {
        current = score(0);
        state.bestResidual = current.residual;
        let reclaimed = 0,
          reallocated = 0;
        for (const i of order) {
          if (state.stop) break;
          const k = i * 4;
          const base = state.records.slice(k, k + 4);
          done++;
          if (locked?.[i]) continue;
          if (base[2] && base[3]) {
            state.records.fill(0, k, k + 4);
            const without = score(0);
            if (without.optImageLoss <= current.optImageLoss + 1e-5) {
              reclaimed++;
              const field = app.candidates.buildTierField(
                app.stagger.tierIndexOf(i, n),
                without.residual,
                state.records,
              );
              let best = without,
                candidate = null;
              const span = transitions.get(i);
              for (let trial = 0; trial < cfg.initTrials; trial++) {
                const point = span
                  ? app.candidates.weightedPointNear(field, span.origin, span.maxTravel)
                  : app.candidates.weightedPoint(field);
                if (!point) break;
                const next = app.candidates.candidateAt(...point, i, n, field);
                if (!next[2] || !next[3]) continue;
                if (span) {
                  if (!transitionSamples.has(span.start))
                    transitionSamples.set(span.start, app.motion.spanSamples(span.start, state.selected));
                  const evidence = app.motion.motionEvidence(
                    span.origin,
                    next,
                    transitionSamples.get(span.start),
                    cfg.motionSensitivity,
                    cfg.blackCutoff,
                    span.maxTravel,
                    state.sourceW,
                    state.sourceH,
                  );
                  if (!evidence.valid) continue;
                }
                state.records.set(next, k);
                const evaluation = score(0);
                if (evaluation.optImageLoss + 1.5e-5 < best.optImageLoss) {
                  best = evaluation;
                  candidate = next;
                }
              }
              if (candidate) {
                state.records.set(candidate, k);
                reallocated++;
              } else state.records.fill(0, k, k + 4);
              current = best;
              state.bestResidual = best.residual;
            } else state.records.set(base, k);
          }
          await update(`Reclaiming occluded (${reclaimed} freed → ${reallocated} moved)`);
        }
        if (!transition && !hasSeeds && cfg.zSort && reallocated > 0 && !state.stop)
          app.candidates.sortRecordsWithinTiers(state.records);
        current = score();
        state.bestResidual = current.residual;
      }

      // Motion Validation + Tier-Aware Rebirths (dead slow slots respawn on broad persistent residuals; fast slots on sharp details!)
      if (transition && !state.stop) {
        const result = app.motion.validateTransitions(
          state.temporalAnchor,
          state.records,
          null,
          cfg.motionSensitivity,
          cfg.blackCutoff,
          app.candidates.isForeground,
          cfg.maxTravel,
          state.sourceW,
          state.sourceH,
          null,
          locked,
        );
        state.motionRejected += result.rejected;
        state.motionChecked += result.checked;
        state.motionDistanceRejected += result.distanceRejected;
        state.motionEvidenceRejected += result.evidenceRejected;
        current = score();
        state.bestResidual = current.residual;
        await update(`Motion check: ${result.rejected} rejected / ${result.checked} moving`, true);
        for (const i of scheduledIds) {
          if (state.stop) break;
          const k = i * 4;
          done++;
          if (state.temporalAnchor[k + 2] || (locked?.[i] && state.records[k + 2])) continue;
          const tf = app.candidates.buildTierField(
            app.stagger.tierIndexOf(i, n),
            state.bestResidual,
            state.records,
          );
          let best = current,
            chosen = null;
          for (let trial = 0; trial < cfg.initTrials; trial++) {
            const c = app.candidates.candidateAt(...app.candidates.weightedPoint(tf), i, n, tf);
            if (!c[2]) continue;
            state.records.set(c, k);
            const v = score();
            if (v.loss + 1e-10 < best.loss) {
              best = v;
              chosen = c;
            }
          }
          if (chosen) {
            state.records.set(chosen, k);
            current = best;
            state.bestResidual = best.residual;
            state.motionBorn++;
          } else state.records.fill(0, k, k + 4);
          await update('Tier-matched blob births');
        }
        app.controls.log(
          `${modeTag} F${state.selected + 1} (${scheduledIds.length} sched): ${result.checked} moving, ${result.rejected} teleports (${result.distanceRejected} dist, ${result.evidenceRejected} path); ${state.motionBorn} births.`,
        );
      } else if (transition) {
        app.motion.validateTransitions(
          state.temporalAnchor,
          state.records,
          null,
          cfg.motionSensitivity,
          cfg.blackCutoff,
          app.candidates.isForeground,
          cfg.maxTravel,
          state.sourceW,
          state.sourceH,
          null,
          locked,
        );
        current = score();
      }

      if (!state.frames.length && cfg.makeHoles && !state.stop) {
        state.holesCleared = await app.holes.runMakeHolesSingle();
        if (state.holesCleared) current = score(0);
      }
      state.fitError = current.imageLoss;
      state.hasFit = true;
      if (app.project && !state.frames.length && !state.stop) state.bakedSWM = app.swm.encode(state.grayMode);
      state.backend.upload(state.records);
      app.renderer.redraw(0);
      if (!state.frames.length) app.masks.renderGrid();
      app.controls.metrics();
      $('progress').value = 1;
      app.controls.status(
        `${modeTag} ${state.stop ? 'Stopped' : 'Bake complete'} · ${(performance.now() - started).toFixed(1)} s · ${state.evaluations.toLocaleString()} evaluations` +
          (!state.frames.length && cfg.makeHoles ? ` · ${state.holesCleared} adjusted by Make holes` : ''),
      );
      app.controls.log(
        `${modeTag} Fit ${(Math.sqrt(state.fitError) * 100).toFixed(2)}% RMSE · ${n} blobs · ${96 + n * (state.grayMode ? 6 : 7)} B (keyframe)`,
      );
    } catch (e) {
      console.error(e);
      state.records = old;
      state.backend.upload(state.records);
      app.controls.status('Baking failed: ' + e.message);
      state.dirty = true;
      if (state.batch) throw e;
    } finally {
      flowTargetAnchor = null;
      if (!state.batch) app.controls.setBusy(false);
      state.lastClock = 0;
    }
  }

  app.optimizer = {
    score,
    bake,
  };
})(SwarmBaker);
