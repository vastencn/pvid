// Blob update scheduling and playback interpolation.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { clamp } = app.util;

  // Keep Z sorting within each stagger tier so blobs retain their assigned update cadence.
  function tierSplits(n) {
    if (n < 6) return [0, n, n, n];
    return [0, Math.max(1, Math.floor(n * 0.36)), Math.max(2, Math.floor(n * 0.72)), n];
  }

  function tierIndexOf(i, n) {
    const [, t1, t2] = tierSplits(n);
    return i < t1 ? 0 : i < t2 ? 1 : 2;
  }

  function tierRadiusRange(tier) {
    const [mn, mx] = app.candidates.radiusBounds(),
      span = mx - mn;
    if (cfg.radiusPolicy === 'uniform' || !cfg.multiPass || span <= 1e-5) return [mn, mx];
    if (tier === 0) return [mn + span * 0.28, mx]; // Tier 0 (Slow/Back): Broad persistent foundations
    if (tier === 1) return [mn + span * 0.08, mn + span * 0.68]; // Tier 1 (Mid): Moving/growing bodies & mid structure
    return [mn, mn + span * 0.36]; // Tier 2 (Fast/Front): Crisp moving/high-detail features
  }

  function blobSpan(
    i,
    n = state.records.length / 4,
    minG = state.bakedGroups,
    maxG = state.bakedMaxGroups,
    nf = state.frames.length || 1,
  ) {
    if (nf <= 1) return 1;
    const cap = Math.min(31, Math.max(1, nf - 1));
    const lo = clamp(minG, 1, cap),
      hi = clamp(Math.max(lo, maxG), lo, cap);
    if (lo === hi || n <= 1) return lo;
    const t = i / (n - 1);
    return clamp(Math.round(hi + (lo - hi) * Math.pow(t, 0.75)), lo, hi);
  }

  function scheduled(
    i,
    frame,
    minG = state.bakedGroups,
    maxG = state.bakedMaxGroups,
    nf = state.frames.length || 1,
    n = state.records.length / 4,
  ) {
    if (frame === 0 || frame === nf - 1) return true;
    const g = blobSpan(i, n, minG, maxG, nf);
    return frame >= g && i % g === (frame - g) % g;
  }

  function legacyScheduled(i, f, g) {
    return f === 0 || i % g === (f - 1) % g;
  }

  function storedCount(n, nf, minG = state.bakedGroups, maxG = state.bakedMaxGroups, legacy = false) {
    if (nf <= 1) return n;
    let count = n;
    for (let f = 1; f < nf; f++) {
      if (!legacy && f === nf - 1) {
        count += n;
        continue;
      }
      for (let i = 0; i < n; i++) {
        if (legacy) {
          if (legacyScheduled(i, f, minG)) count++;
        } else if (scheduled(i, f, minG, maxG, nf, n)) count++;
      }
    }
    return count;
  }

  function startOfTarget(
    i,
    end,
    minG = state.bakedGroups,
    maxG = state.bakedMaxGroups,
    nf = state.frames.length,
    n = state.records.length / 4,
  ) {
    for (let f = end - 1; f > 0; f--) if (scheduled(i, f, minG, maxG, nf, n)) return f;
    const g = blobSpan(i, n, minG, maxG, nf);
    return Math.min(i % g, end - 1);
  }

  function spanMaxTravel(span) {
    if (cfg.maxTravel <= 0) return 0;
    return clamp(cfg.maxTravel * Math.max(1, 0.35 + 0.65 * (span / 3)), 0, 100);
  }

  const q12 = (v) => Math.round((Math.round((clamp(v, 0, 65535) * 4095) / 65535) * 65535) / 4095);

  function intervalPair(i, playback = state) {
    if (playback.intervalCache?.i === i) return playback.intervalCache;
    const { frames, bakedGroups, bakedMaxGroups } = playback;
    const n = frames[0].data.length / 4,
      nf = frames.length,
      a = new Uint32Array(n * 4),
      b = new Uint32Array(n * 4);
    a.phase = new Uint8Array(n * 2);
    for (let id = 0; id < n; id++) {
      const k = id * 4;
      let end = i + 1;
      while (end < nf && !scheduled(id, end, bakedGroups, bakedMaxGroups, nf, n)) end++;
      if (end >= nf) {
        a.set(frames[i].data.subarray(k, k + 4), k);
        b.set(a.subarray(k, k + 4), k);
        a.phase[id * 2 + 1] = 1;
        continue;
      }
      const start = startOfTarget(id, end, bakedGroups, bakedMaxGroups, nf, n);
      const origin = frames[start].data,
        target = frames[end].data,
        span = end - start;
      if (i < start) {
        a.set(origin.subarray(k, k + 4), k);
        b.set(origin.subarray(k, k + 4), k);
        a.phase[id * 2 + 1] = 1;
      } else {
        a.set(origin.subarray(k, k + 4), k);
        b.set(target.subarray(k, k + 4), k);
        a.phase[id * 2] = i - start;
        a.phase[id * 2 + 1] = span + (frames[end].flags?.[id] === 1 ? 32 : 0);
      }
    }
    return (playback.intervalCache = { i, a, b });
  }

  function phaseAt(a, id, m) {
    const offset = a.phase?.[id * 2] || 0,
      meta = a.phase?.[id * 2 + 1] || 1,
      span = meta % 32;
    return { f: clamp((offset + m) / span, 0, 1), span, teleport: meta >= 32 };
  }

  function playbackRecords(p) {
    const out = p.a.slice();
    for (let k = 0; k < out.length; k += 4) {
      let { f, span, teleport } = phaseAt(p.a, k / 4, p.mix),
        a = p.a.subarray(k, k + 4),
        b = p.b.subarray(k, k + 4);
      let ra = a[2],
        rb = b[2];
      if (teleport && ra && rb) {
        if (f < 1 / 3) {
          b = a;
          rb = 0;
          f *= 3;
        } else if (f < 2 / 3) {
          out.fill(0, k, k + 4);
          continue;
        } else {
          a = b;
          ra = 0;
          f = (f - 2 / 3) * 3;
        }
      } else if (ra && !rb) f = clamp(f * span, 0, 1);
      else if (!ra && rb) f = clamp(f * span - (span - 1), 0, 1);
      if (!ra) a = b;
      if (!rb) b = a;
      out[k] = Math.round(a[0] + (b[0] - a[0]) * f);
      out[k + 1] = Math.round(a[1] + (b[1] - a[1]) * f);
      out[k + 2] = Math.round(ra + (rb - ra) * f);
      const ca = app.images.unpackRGB(a[3]),
        cb = app.images.unpackRGB(b[3]);
      out[k + 3] = app.images.packRGB(ca.map((v, j) => v + (cb[j] - v) * f));
    }
    return out;
  }

  app.stagger = {
    tierSplits,
    tierIndexOf,
    tierRadiusRange,
    blobSpan,
    scheduled,
    legacyScheduled,
    storedCount,
    startOfTarget,
    spanMaxTravel,
    q12,
    intervalPair,
    playbackRecords,
  };
})(SwarmBaker);
