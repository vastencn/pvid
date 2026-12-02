// Video decoding and snapshot extraction.

'use strict';

((app) => {
  const state = app.state;

  const { cfg, inputs } = state;

  const { $, clamp, yieldUI } = app.util;

  function eventOnce(el, name, trigger) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(Error('Timed out waiting for ' + name)), 15000);
      function finish(err) {
        clearTimeout(timer);
        el.removeEventListener(name, ok);
        el.removeEventListener('error', bad);
        err ? reject(err) : resolve();
      }
      function ok() {
        finish();
      }
      function bad() {
        finish(Error(el.error?.message || 'Video decoding failed'));
      }
      el.addEventListener(name, ok, { once: true });
      el.addEventListener('error', bad, { once: true });
      try {
        trigger();
      } catch (e) {
        finish(e);
      }
    });
  }

  function frameSize(region, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(region.width, region.height));
    return {
      width: Math.max(1, Math.round(region.width * scale)),
      height: Math.max(1, Math.round(region.height * scale)),
    };
  }

  function captureFrame(video, region, { width, height }) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas
      .getContext('2d')
      .drawImage(video, region.x, region.y, region.width, region.height, 0, 0, width, height);
    return canvas;
  }

  // Same-clip extraction reuses the mask and per-frame paint layers.
  async function loadVideo(file, forceGray = null, options = {}) {
    if (!file || state.baking || state.extracting) return;
    const sameClip = state.videoFile === file && state.frames.length > 0;
    const savedMasks = sameClip ? state.masks.slice() : [];
    const savedPaints = sameClip ? state.frames.map((f) => f.paint || null) : [];
    const oldLen = state.frames.length;

    if (forceGray !== null) {
      state.grayMode = forceGray;
      $('grayModeToggle').checked = state.grayMode;
      inputs.saturation.disabled = state.grayMode;
    }
    const interval = options.interval ?? Math.round(Number($('interval').value) * 1000);
    if (!Number.isFinite(interval) || interval < 50 || interval > 3600000) {
      app.controls.status('Snapshot interval must be 0.05–3600 seconds.');
      return;
    }
    state.extracting = true;
    state.clipPlaying = false;
    app.controls.setBusy(true);
    const url = URL.createObjectURL(file),
      v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.preload = 'auto';
    const next = [],
      sampleCount = cfg.motionSampleCount;
    try {
      await eventOnce(v, 'loadeddata', () => {
        v.src = url;
        v.load();
      });
      if (!Number.isFinite(v.duration) || !v.videoWidth || !v.videoHeight)
        throw Error('Video duration or dimensions unavailable');
      const n = Math.max(1, Math.ceil((v.duration * 1000) / interval - 1e-7));
      if (n > 240) throw Error('More than 240 snapshots. Increase the interval.');
      const full = app.crop.fullRegion(v.videoWidth, v.videoHeight);
      const previous = sameClip && state.videoCrop ? state.videoCrop : full;
      const region = app.crop.constrainRegion(options.crop ?? previous, full);
      const isCropped = !app.crop.sameRegion(region, full);
      const cropChanged = sameClip && !app.crop.sameRegion(previous, region);
      const size = frameSize(region, 1000);
      const motionSize = frameSize(size, 256);
      const selected = cropChanged ? Math.min(state.selected, n - 1) : 0;
      for (let i = 0; i < n; i++) {
        if (state.stop) break;
        const at = (i * interval) / 1000,
          motionSamples = [];
        if (i > 0) {
          for (let si = 1; si <= sampleCount; si++) {
            if (state.stop) throw Error('Extraction cancelled');
            const t = si / (sampleCount + 1),
              mt = at - (interval / 1000) * (1 - t);
            if (Math.abs(v.currentTime - mt) > 1e-5)
              await eventOnce(v, 'seeked', () => {
                v.currentTime = mt;
              });
            const imColor = captureFrame(v, region, motionSize);
            const imGray = app.images.makeGrayCanvas(imColor, motionSize.width, motionSize.height);
            motionSamples.push({
              t,
              img: state.grayMode ? imGray : imColor,
              imgColor: imColor,
              imgGray: imGray,
            });
          }
        }
        if (Math.abs(v.currentTime - at) > 1e-5)
          await eventOnce(v, 'seeked', () => {
            v.currentTime = at;
          });
        const imgColor = captureFrame(v, region, size);
        const imgGray = app.images.makeGrayCanvas(imgColor, size.width, size.height);
        const paint = sameClip && oldLen === n ? savedPaints[i] : null;
        next.push({
          at,
          img: state.grayMode ? imgGray : imgColor,
          imgColor,
          imgGray,
          paint,
          motionSamples,
          data: null,
          error: null,
        });
        $('progress').value = (i + 1) / n;
        app.controls.status(`Extracting color + grayscale snapshot ${i + 1}/${n} · ${at.toFixed(2)} s`);
        await yieldUI();
      }
      if (state.stop) throw Error('Extraction cancelled');
      if (!next.length) throw Error('No frames extracted');
      const masks = savedMasks.map((m) => ({
        ...m,
        start: oldLen > 1 ? Math.round((m.start * (n - 1)) / (oldLen - 1)) : 0,
        end: oldLen > 1 ? Math.round((m.end * (n - 1)) / (oldLen - 1)) : n - 1,
      }));
      if (cropChanged) {
        const fullSize = frameSize(full, 1000);
        const reframe = (layer) => app.masks.reframeLayer(layer, previous, region, full, size, fullSize);
        for (const frame of next) {
          if (frame.paint) frame.paint = reframe(frame.paint);
        }
        for (const mask of masks) mask.canvas = reframe(mask.canvas);
      }
      app.timeline.clearClip(!sameClip);
      state.singleColorImg = state.singleGrayImg = state.singlePaintCanvas = null;
      const cap = Math.min(31, Math.max(1, next.length - 1));
      state.bakedGroups = Math.min(clamp(cfg.updateGroups, 3, 31), cap);
      state.bakedMaxGroups = Math.min(clamp(Math.max(cfg.updateGroups, cfg.maxUpdateGroups), 3, 31), cap);
      state.motionExtractedCount = sampleCount;
      state.videoFile = file;
      state.videoDuration = v.duration;
      state.videoCrop = isCropped ? region : null;
      state.clipInterval = interval;
      state.frames = next;
      state.sourceW = size.width;
      state.sourceH = size.height;
      state.importedDims = null;
      if (masks.length) state.masks = masks;
      app.masks.ensureDefaultMask(size.width, size.height, n);
      app.crop.syncPreview();
      state.activeMaskId = null;
      state.selected = selected;
      app.masks.updateMaskBarUI();
      app.masks.rebuildThumbnailsAndSource(0, n - 1);
      app.timeline.selectFrame(selected);
      app.masks.renderGrid();
      $('clipInfo').textContent =
        `${file.name} · ${v.duration.toFixed(2)} s · ${state.frames.length} keyframes` +
        (app.editorTimeline ? '' : ` · ${state.masks.length} mask(s) active`) +
        (isCropped ? ` · Crop ${region.width} × ${region.height}` : '');
      app.controls.status(
        `${state.frames.length} snapshots ready. Paint on Mask 1 / frames or click Bake all frames.`,
      );
      return true;
    } catch (e) {
      app.controls.status('Video load failed: ' + e.message);
      return false;
    } finally {
      v.removeAttribute('src');
      v.load();
      URL.revokeObjectURL(url);
      state.extracting = false;
      app.controls.setBusy(false);
      app.controls.setSourceButtons();
      app.timeline.updateClipUI();
      state.stop = false;
    }
  }

  app.video = {
    loadVideo,
  };
})(SwarmBaker);
