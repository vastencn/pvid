// SWM encoding, decoding, and downloads.

'use strict';

((app) => {
  const state = app.state;

  const { cfg, inputs } = state;

  const { $, clamp } = app.util;

  function encode(gray = false) {
    const d = app.renderer.dimensions(),
      nf = state.frames.length || 1,
      n = state.records.length / 4;
    const gMin = state.frames.length ? state.bakedGroups : 1,
      gMax = state.frames.length ? state.bakedMaxGroups : 1;
    const totalStored = app.stagger.storedCount(n, nf, gMin, gMax, false);
    const out = new Uint8Array(96 + (gray ? 6 : 7) * totalStored),
      v = new DataView(out.buffer);
    out.set([83, 87, 77, 52]);
    const u16 = (o, x) => v.setUint16(o, x, true),
      u32 = (o, x) => v.setUint32(o, x >>> 0, true),
      f = (o, x) => v.setFloat32(o, x, true);
    u16(4, 4);
    u16(6, 96);
    u16(8, Math.min(65535, state.sourceW));
    u16(10, Math.min(65535, state.sourceH));
    u16(12, n);
    u16(14, cfg.inner);
    u16(16, cfg.outer);
    out[18] = cfg.motion;
    out[19] = cfg.shape;
    u32(20, nf);
    u32(24, state.frames.length > 1 ? state.clipInterval : 0);
    u32(28, cfg.seed);
    for (const [o, k] of [
      [32, 'core'],
      [36, 'innerSize'],
      [40, 'outerSize'],
      [44, 'innerRad'],
      [48, 'outerRad'],
      [52, 'spread'],
      [56, 'amp'],
      [60, 'speed'],
      [64, 'pulse'],
      [68, 'turns'],
      [72, 'blurRadius'],
      [88, 'maxRadius'],
    ])
      f(o, cfg[k]);
    u16(76, state.frames.length && (gMax > gMin || gMin > 16) ? gMax : 0);
    out[78] = gray ? 1 : 0;
    out[79] = cfg.arms;
    u16(80, d.w);
    u16(82, d.h);
    u16(84, d.w);
    u16(86, d.h);
    u32(92, gMin);
    if (state.frames.length && state.frames.some((fr) => !fr.data || fr.data.length !== state.records.length))
      throw Error('Bake every frame before exporting');
    let off = 96;
    const list = state.frames.length ? state.frames.map((fr) => fr.data) : [state.records];
    for (let j = 0; j < list.length; j++) {
      const data = list[j];
      for (let i = 0; i < n; i++) {
        if (!app.stagger.scheduled(i, j, gMin, gMax, nf, n)) continue;
        const k = i * 4;
        u16(off, Math.round((data[k] * 4095) / 65535) | ((state.frames[j]?.flags?.[i] || 0) << 12));
        u16(off + 2, Math.round((data[k + 1] * 4095) / 65535));
        out[off + 4] = data[k + 2];
        if (gray) {
          out[off + 5] = app.images.gray8(data[k + 3]);
          off += 6;
        } else {
          u16(off + 5, app.images.rgb565(...app.images.unpackRGB(data[k + 3])));
          off += 7;
        }
      }
    }
    return out;
  }

  function download(blob, name) {
    const url = URL.createObjectURL(blob),
      a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function read(buffer) {
    const a = new Uint8Array(buffer),
      v = new DataView(buffer);
    const magic = String.fromCharCode(...a.subarray(0, 4)),
      legacy = magic === 'SWM1',
      v2 = magic === 'SWM2',
      v3 = magic === 'SWM3',
      v4 = magic === 'SWM4',
      gray = v4 && a[78] === 1;
    if (a.length < 96 || (!legacy && !v2 && !v3 && !v4)) throw Error('Not a SWM asset');
    const u16 = (o) => v.getUint16(o, true),
      u32 = (o) => v.getUint32(o, true),
      f = (o) => v.getFloat32(o, true);
    const nf = u32(20),
      dt = u32(24),
      groups = legacy ? 1 : u32(92);
    const rawMax = v4 && u16(76) > 0 ? u16(76) : groups;
    const maxGroups = v3 || v4 ? Math.max(groups, rawMax) : groups;
    if (
      groups < 1 ||
      groups > 31 ||
      maxGroups < groups ||
      maxGroups > 31 ||
      u16(4) !== (legacy ? 1 : v2 ? 2 : v3 ? 3 : 4) ||
      u16(6) !== 96 ||
      !nf ||
      nf > 2000 ||
      (nf > 1 && !dt)
    )
      throw Error('Invalid SWM keyframe header');
    let n = u16(12),
      w = u16(8),
      h = u16(10),
      rw = u16(80),
      rh = u16(82),
      bw = u16(84),
      bh = u16(86);
    const expectedStored = app.stagger.storedCount(n, nf, groups, maxGroups, v2);
    if (
      n < 1 ||
      n > 1024 ||
      u16(14) > 128 ||
      u16(16) > 256 ||
      a.length !== 96 + (legacy ? n * 8 * nf : (v4 ? (gray ? 6 : 7) : 10) * expectedStored) ||
      !w ||
      !h ||
      !rw ||
      !rh ||
      !bw ||
      !bh ||
      rw > 512 ||
      rh > 1024 ||
      bw > 512 ||
      bh > 1024 ||
      a[18] > 3 ||
      a[19] > 1 ||
      a[78] > (v4 ? 1 : 2) ||
      a[79] < 1 ||
      a[79] > 12
    )
      throw Error('Invalid or unsupported dimensions, particle counts or mode');
    let next = {
      count: n,
      inner: u16(14),
      outer: u16(16),
      motion: a[18],
      shape: a[19],
      seed: u32(28),
      background: '#000000',
      blurMode: 0,
      arms: a[79],
      renderW: rw,
      blurScale: 1,
    };
    for (const [o, k] of [
      [32, 'core'],
      [36, 'innerSize'],
      [40, 'outerSize'],
      [44, 'innerRad'],
      [48, 'outerRad'],
      [52, 'spread'],
      [56, 'amp'],
      [60, 'speed'],
      [64, 'pulse'],
      [68, 'turns'],
      [72, 'blurRadius'],
      [88, 'maxRadius'],
    ]) {
      const val = f(o),
        el = inputs[k];
      if (
        !Number.isFinite(val) ||
        (el && (val < Number(el.min) - 0.00001 || val > Number(el.max) + 0.00001)) ||
        (!el && (val < 0 || val > 8))
      )
        throw Error('Invalid ' + k);
      next[k] = k === 'blurRadius' ? 0 : val;
    }
    let off = 96;
    const decoded = [],
      decodedFlags = [];
    for (let j = 0; j < nf; j++) {
      const data = j ? decoded[j - 1].slice() : new Uint32Array(n * 4),
        flags = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (
          !(v3 || v4
            ? app.stagger.scheduled(i, j, groups, maxGroups, nf, n)
            : app.stagger.legacyScheduled(i, j, groups))
        )
          continue;
        const k = i * 4;
        let x, y, r, c;
        if (v4) {
          const xx = u16(off),
            yy = u16(off + 2);
          flags[i] = xx >> 12;
          if (flags[i] > 1 || yy >> 12) throw Error('Unsupported transition flags');
          x = Math.round(((xx & 4095) * 65535) / 4095);
          y = Math.round(((yy & 4095) * 65535) / 4095);
          r = a[off + 4];
          c = gray
            ? app.images.packRGB([a[off + 5], a[off + 5], a[off + 5]])
            : app.images.packRGB(app.images.from565(u16(off + 5)));
          off += gray ? 6 : 7;
        } else {
          let q;
          if (legacy) {
            x = a[off] * 257;
            y = a[off + 1] * 257;
            q = off + 2;
            off += 8;
          } else {
            const xx = u16(off),
              yy = u16(off + 2);
            if (v3) {
              flags[i] = xx >> 12;
              if (flags[i] > 1 || yy >> 12) throw Error('Unsupported transition flags');
              x = Math.round(((xx & 4095) * 65535) / 4095);
              y = Math.round(((yy & 4095) * 65535) / 4095);
            } else {
              x = app.stagger.q12(xx);
              y = app.stagger.q12(yy);
            }
            q = off + 4;
            off += 10;
          }
          r = Math.round((Math.sqrt(a[q] * a[q + 1]) * a[q + 5]) / 255);
          c = app.images.packRGB(app.images.from565(u16(q + 2)));
        }
        data.set([x, y, c ? r : 0, c], k);
      }
      decoded.push(data);
      decodedFlags.push(flags);
    }
    const frames = decoded.map((data, i) => ({
      at: (i * dt) / 1000,
      img: null,
      imgColor: null,
      imgGray: null,
      paint: null,
      data,
      flags: decodedFlags[i],
      error: null,
    }));
    return {
      frames,
      interval: dt,
      gray,
      config: next,
      width: w,
      height: h,
      renderHeight: rh,
      bakedGroups: v3 || v4 ? groups : 1,
      bakedMaxGroups: v3 || v4 ? maxGroups : 1,
      intervalCache: null,
    };
  }

  function decode(buffer) {
    const asset = read(buffer);
    const { frames, interval, gray, width: w, height: h, renderHeight: rh } = asset;
    const nf = frames.length;
    app.timeline.clearClip(true);
    state.bakedSWM = new Uint8Array(buffer);
    state.singleColorImg = state.singleGrayImg = state.singlePaintCanvas = null;
    state.bakedGroups = asset.bakedGroups;
    state.bakedMaxGroups = asset.bakedMaxGroups;
    Object.assign(cfg, asset.config, {
      updateGroups: clamp(state.bakedGroups, 3, 31),
      maxUpdateGroups: clamp(state.bakedMaxGroups, 3, 31),
    });
    state.budgetBaseBlobs = asset.config.count;
    state.source = null;
    state.sourceW = w;
    state.sourceH = h;
    state.sourcePixels = null;
    state.reference = null;
    state.weights = null;
    state.lossWeights = null;
    state.importance = null;
    state.priorityMap = null;
    state.bestResidual = null;
    state.importedDims = { h: rh, bw: asset.config.renderW, bh: rh };
    state.records = frames[0].data.slice();
    if (nf > 1) {
      state.clipInterval = interval;
      state.frames = frames;
      if (app.editorTimeline) state.playbackAsset = asset;
      app.timeline.updateClipUI();
    }
    state.grayMode = gray;
    $('grayModeToggle').checked = gray;
    app.controls.syncGrayInputs();
    state.hasFit = true;
    state.fitError = null;
    state.time = 0;
    app.controls.syncInputs();
    state.backend.upload(state.records);
    state.dirty = true;
    const c = $('sourceCanvas');
    c.width = Math.max(1, Math.round(640 * Math.min(1, w / h)));
    c.height = Math.max(1, Math.round((c.width * h) / w));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#10191d';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#9aabae';
    ctx.font = '16px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('SWM asset — original image not stored', c.width / 2, c.height / 2);
    if (app.editorTimeline) {
      $('clipInfo').textContent = nf > 1 ? `SWM clip · ${nf} keyframes` : 'SWM image';
      app.editorTimeline.renderTracks();
    } else $('frameGrid').replaceChildren();
    $('maskBar').hidden = true;
    $('refine').disabled = true;
    $('bake').disabled = true;
    app.controls.metrics();
    app.controls.status(
      `SWM loaded (${gray ? 'Grayscale 8-bit' : 'Color RGB565'}, stagger ${state.bakedGroups}${state.bakedMaxGroups > state.bakedGroups ? '–' + state.bakedMaxGroups : ''} steps).`,
    );
  }

  app.swm = {
    encode,
    download,
    decode,
    read,
  };
})(SwarmBaker);
