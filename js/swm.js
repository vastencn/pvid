// SWM encoding, decoding, and downloads.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $, clamp } = app.util;

  function encode(gray = false) {
    const d = app.renderer.dimensions(),
      nf = state.frames.length || 1,
      n = state.records.length / 4;
    const gMin = state.frames.length ? state.bakedGroups : 1,
      gMax = state.frames.length ? state.bakedMaxGroups : 1;
    const totalStored = app.stagger.storedCount(n, nf, gMin, gMax);
    const out = new Uint8Array(100 + nf + (gray ? 6 : 7) * totalStored),
      v = new DataView(out.buffer);
    out.set([83, 87, 77, 54]);
    const u16 = (o, x) => v.setUint16(o, x, true),
      u32 = (o, x) => v.setUint32(o, x >>> 0, true),
      f = (o, x) => v.setFloat32(o, x, true);
    u16(4, 6);
    u16(6, 100);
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
      [88, 'maxRadius'],
    ])
      f(o, cfg[k]);
    // Older exports used positive zero for this field. Negative zero records an explicit flat stage.
    f(72, cfg.depthSpread === 0 ? -0 : clamp(cfg.depthSpread, 0, 10));
    u16(76, state.frames.length && (gMax > gMin || gMin > 16) ? gMax : 0);
    out[78] = gray ? 1 : 0;
    out[79] = cfg.arms;
    u16(80, d.w);
    u16(82, d.h);
    u16(84, d.w);
    u16(86, d.h);
    u32(92, gMin);
    if (!Number.isFinite(cfg.playSpeed) || cfg.playSpeed < 0.01 || cfg.playSpeed > 100)
      throw Error('Playback speed must be between 0.01× and 100×');
    f(96, cfg.playSpeed);
    if (state.frames.length && state.frames.some((fr) => !fr.data || fr.data.length !== state.records.length))
      throw Error('Bake every frame before exporting');
    for (let j = 0; j < nf; j++) {
      const speed = state.frames[j]?.speedByte ?? state.playbackAsset?.frameSpeeds[j] ?? 10;
      if (!Number.isInteger(speed) || speed < 1 || speed > 255) throw Error('Invalid frame speed');
      out[100 + j] = speed;
    }
    let off = 100 + nf;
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

  const read = SWMPlayer.parseSWM;
  const editorPlaybacks = new WeakMap();

  function unpackAssetFrames(asset) {
    const cached = editorPlaybacks.get(asset);
    if (cached) return cached.frames;
    const n = asset.config.count,
      gray = asset.gray;
    const frames = asset.frames.map((packed, i) => {
      const data = new Uint32Array(n * 4),
        flags = new Uint8Array(n);
      for (let id = 0; id < n; id++) {
        const p = id * 2,
          k = id * 4,
          w0 = packed[p],
          w1 = packed[p + 1],
          r = w1 & 255,
          c = (w1 >>> 8) & 65535;
        data[k] = w0 & 65535;
        data[k + 1] = w0 >>> 16;
        data[k + 2] = r;
        data[k + 3] = gray ? c * 0x010101 : app.images.packRGB(app.images.from565(c));
        flags[id] = w1 >>> 24;
      }
      return {
        at: asset.frameTimes[i],
        speedByte: asset.frameSpeeds[i],
        img: null,
        imgColor: null,
        imgGray: null,
        paint: null,
        data,
        flags,
        error: null,
      };
    });
    editorPlaybacks.set(asset, {
      frames,
      bakedGroups: asset.bakedGroups,
      bakedMaxGroups: asset.bakedMaxGroups,
      intervalCache: null,
    });
    return frames;
  }

  function editorPlayback(asset) {
    unpackAssetFrames(asset);
    return editorPlaybacks.get(asset);
  }

  function setBaked(bytes, asset = bytes ? read(bytes) : null) {
    state.bakedSWM = bytes;
    state.playbackAsset = asset;
    if (!asset) state.backend?.clearSWM?.();
    state.dirty = true;
    app.project?.syncButtons();
  }

  function exportBytes(gray) {
    return state.bakedSWM && state.playbackAsset?.gray === gray ? state.bakedSWM : encode(gray);
  }

  function updateBakedTiming(frameSpeeds) {
    const asset = state.playbackAsset;
    if (!asset) return;
    const bytes = state.bakedSWM.slice();
    bytes.set(frameSpeeds, 100);
    Object.assign(asset, SWMPlayer.timingFor(frameSpeeds, asset.interval, asset.config.playSpeed));
    asset.frameSpeeds = frameSpeeds;
    state.bakedSWM = bytes;
  }

  function decode(buffer, asset = read(buffer)) {
    const frames = unpackAssetFrames(asset);
    const { interval, gray, width: w, height: h, renderHeight: rh } = asset;
    const nf = frames.length;
    app.timeline.clearClip(true);
    setBaked(new Uint8Array(buffer), asset);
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
      app.timeline.updateClipUI();
    }
    state.grayMode = gray;
    $('grayModeToggle').checked = gray;
    app.controls.syncGrayInputs();
    state.hasFit = true;
    state.fitError = null;
    state.time = 0;
    app.controls.syncInputs();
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
    unpackAssetFrames,
    editorPlayback,
    setBaked,
    exportBytes,
    updateBakedTiming,
  };
})(SwarmBaker);
