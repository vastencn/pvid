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

  function patchCost(a, b, x1, y1, x2, y2, rad) {
    const w = a.w,
      h = a.h;
    if (x2 < 0 || x2 >= w || y2 < 0 || y2 >= h) return Infinity;
    let err = 0,
      cnt = 0;
    if (state.grayMode) {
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
  function solveDirection(mImgA, mImgB, cutoff, maxShiftPx) {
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
          fg = state.grayMode ? cA.raw[k] : Math.max(cA.raw[k], cA.raw[k + 1], cA.raw[k + 2]);
        if (fg <= cutoff) continue;
        const kl = (y * cw + Math.max(0, x - 1)) * 4,
          kr = (y * cw + Math.min(cw - 1, x + 1)) * 4,
          ku = (Math.max(0, y - 1) * cw + x) * 4,
          kd = (Math.min(ch - 1, y + 1) * cw + x) * 4;
        let gradientX = 0,
          gradientY = 0;
        for (let channel = 0; channel < (state.grayMode ? 1 : 3); channel++) {
          gradientX += Math.abs(cA.rgb[kl + channel] - cA.rgb[kr + channel]);
          gradientY += Math.abs(cA.rgb[ku + channel] - cA.rgb[kd + channel]);
        }
        if (gradientX + gradientY < 8) continue;

        let bestDx = 0,
          bestDy = 0,
          bestCost = patchCost(cA, cB, x, y, x, y, 2);
        const stride = cSearch > 6 ? 2 : 1;
        for (let dy = -cSearch; dy <= cSearch; dy += stride) {
          for (let dx = -cSearch; dx <= cSearch; dx += stride) {
            if (dx === 0 && dy === 0) continue;
            const cost = patchCost(cA, cB, x, y, x + dx, y + dy, 2) + (dx * dx + dy * dy) * 1.1;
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
              const cost = patchCost(cA, cB, x, y, x + dx, y + dy, 2) + (dx * dx + dy * dy) * 1.1;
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
          fgA = state.grayMode ? mImgA.raw[k] : Math.max(mImgA.raw[k], mImgA.raw[k + 1], mImgA.raw[k + 2]);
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
            const photo = patchCost(mImgA, mImgB, x, y, tx, ty, 2),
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
        const zeroPhoto = patchCost(mImgA, mImgB, x, y, x, y, 2);
        if (zeroPhoto + 18 < bestPhoto) {
          bestPhoto = zeroPhoto;
          bestDx = 0;
          bestDy = 0;
        }

        const tx = clamp(x + bestDx, 0, w - 1),
          ty = clamp(y + bestDy, 0, h - 1),
          tk = (ty * w + tx) * 4,
          fgB = state.grayMode
            ? mImgB.raw[tk]
            : Math.max(mImgB.raw[tk], mImgB.raw[tk + 1], mImgB.raw[tk + 2]);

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

  function computePairFlow(a, b, cutoff, maxShift) {
    const { w, h } = a;
    const forward = solveDirection(a, b, cutoff, maxShift);
    const backward = solveDirection(b, a, cutoff, maxShift);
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

  let flowCacheRevision, cachedFrames;

  function ensureFrameFlow(frameIdx) {
    const nf = state.frames.length;
    if (nf < 2 || frameIdx < 0 || frameIdx >= nf - 1) return null;
    const revKey = [
      state.editRevision,
      state.grayMode,
      cfg.sourceBlur,
      cfg.saturation,
      cfg.contrast,
      cfg.blackCutoff,
      cfg.maxTravel,
      state.refW,
    ].join(':');
    if (cachedFrames !== state.frames || flowCacheRevision !== revKey) {
      cachedFrames = state.frames;
      flowCacheRevision = revKey;
      for (const f of state.frames) f.flowField = null;
    }
    const frame = state.frames[frameIdx];
    if (frame.flowField) return frame.flowField;

    const chain = [];
    const sImg = app.images.activeFrameImg(frame);
    if (!sImg) return null;
    chain.push(app.motion.getMotionImg(sImg, frameIdx, true));
    const samples = state.frames[frameIdx + 1].motionSamples || [];
    const step = Math.max(1, Math.ceil(samples.length / 3));
    for (let s = 0; s < samples.length; s += step) {
      const smp = samples[s],
        im = (state.grayMode ? smp.imgGray : smp.imgColor) || smp.img;
      if (im) chain.push(app.motion.getMotionImg(im, frameIdx + 1, false));
    }
    const eImg = app.images.activeFrameImg(state.frames[frameIdx + 1]);
    if (!eImg) return null;
    chain.push(app.motion.getMotionImg(eImg, frameIdx + 1, true));

    const scale = Math.min(1, 112 / Math.max(chain[0].w, chain[0].h));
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

    frame.flowField = { w, h, vx: totalVx, vy: totalVy, occ: totalOcc };
    return frame.flowField;
  }

  async function computeAllFrameFlows() {
    const nf = state.frames.length;
    if (nf < 2) return;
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

    // Draw crisp vector arrows on a coarse grid
    ctx.save();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.88)';
    ctx.lineWidth = 1;
    const step = Math.max(8, Math.round(Math.min(w, h) / 16));
    for (let y = step >> 1; y < h; y += step) {
      for (let x = step >> 1; x < w; x += step) {
        const i = y * w + x;
        if (occ[i] > 0.6) continue;
        const dxPx = vx[i] * (w - 1),
          dyPx = vy[i] * (h - 1),
          len = Math.hypot(dxPx, dyPx);
        if (len < 0.75) continue;
        const ex = x + dxPx * 1.25,
          ey = y + dyPx * 1.25,
          ang = Math.atan2(dyPx, dxPx);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(ex, ey);
        ctx.lineTo(ex - 2.8 * Math.cos(ang - 0.55), ey - 2.8 * Math.sin(ang - 0.55));
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - 2.8 * Math.cos(ang + 0.55), ey - 2.8 * Math.sin(ang + 0.55));
        ctx.stroke();
      }
    }
    ctx.restore();
    return flowScratch;
  }

  app.motionField = {
    ensureFrameFlow,
    computeAllFrameFlows,
    sampleFlow,
    traceTrajectory,
    renderMotionOverlay,
  };
})(SwarmBaker);
