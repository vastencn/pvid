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

  // Same-clip extraction reuses the mask and per-frame paint layers.
  async function loadVideo(file, forceGray = null) {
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
    const interval = Math.round(Number($('interval').value) * 1000);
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
      const scale = Math.min(1, 1000 / Math.max(v.videoWidth, v.videoHeight)),
        w = Math.max(1, Math.round(v.videoWidth * scale)),
        h = Math.max(1, Math.round(v.videoHeight * scale));
      for (let i = 0; i < n; i++) {
        if (state.stop) break;
        const at = (i * interval) / 1000,
          motionSamples = [];
        if (i > 0) {
          const mw = Math.max(1, Math.round(w * Math.min(1, 256 / Math.max(w, h)))),
            mh = Math.max(1, Math.round(h * Math.min(1, 256 / Math.max(w, h))));
          for (let si = 1; si <= sampleCount; si++) {
            if (state.stop) throw Error('Extraction cancelled');
            const t = si / (sampleCount + 1),
              mt = at - (interval / 1000) * (1 - t);
            if (Math.abs(v.currentTime - mt) > 1e-5)
              await eventOnce(v, 'seeked', () => {
                v.currentTime = mt;
              });
            const imColor = document.createElement('canvas');
            imColor.width = mw;
            imColor.height = mh;
            imColor.getContext('2d').drawImage(v, 0, 0, mw, mh);
            const imGray = app.images.makeGrayCanvas(imColor, mw, mh);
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
        const imgColor = document.createElement('canvas');
        imgColor.width = w;
        imgColor.height = h;
        imgColor.getContext('2d').drawImage(v, 0, 0, w, h);
        const imgGray = app.images.makeGrayCanvas(imgColor, w, h);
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
      app.timeline.clearClip(!sameClip);
      state.singleColorImg = state.singleGrayImg = state.singlePaintCanvas = null;
      const cap = Math.min(31, Math.max(1, next.length - 1));
      state.bakedGroups = Math.min(clamp(cfg.updateGroups, 3, 31), cap);
      state.bakedMaxGroups = Math.min(clamp(Math.max(cfg.updateGroups, cfg.maxUpdateGroups), 3, 31), cap);
      state.motionExtractedCount = sampleCount;
      state.videoFile = file;
      state.clipInterval = interval;
      state.frames = next;
      state.sourceW = w;
      state.sourceH = h;
      state.importedDims = null;
      if (sameClip && savedMasks.length) {
        state.masks = savedMasks.map((m) => ({
          ...m,
          start: oldLen > 1 ? Math.round((m.start * (n - 1)) / (oldLen - 1)) : 0,
          end: oldLen > 1 ? Math.round((m.end * (n - 1)) / (oldLen - 1)) : n - 1,
        }));
      }
      app.masks.ensureDefaultMask(w, h, n);
      state.activeMaskId = null;
      app.masks.updateMaskBarUI();
      app.masks.rebuildThumbnailsAndSource(0, n - 1);
      app.timeline.selectFrame(0);
      app.masks.renderGrid();
      $('clipInfo').textContent =
        `${file.name} · ${v.duration.toFixed(2)} s · ${state.frames.length} keyframes · ${state.masks.length} mask(s) active`;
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
