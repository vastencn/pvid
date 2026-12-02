// Frame selection, clip playback, and batch baking.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $, clamp, yieldUI } = app.util;

  function clearClip(resetMasks = false) {
    state.intervalCache = null;
    state.bakedGroups = cfg.updateGroups;
    state.bakedMaxGroups = cfg.maxUpdateGroups;
    state.motionExtractedCount = -1;
    state.clipPersistMap = state.clipTempVarMap = null;
    state.frames = [];
    state.selected = 0;
    state.clipPosition = 0;
    state.clipPlaying = false;
    state.videoFile = null;
    state.videoDuration = 0;
    state.videoCrop = null;
    app.crop.syncPreview();
    state.previewPair = null;
    state.temporalAnchor = null;
    if (resetMasks) {
      state.masks = [];
      state.activeMaskId = null;
      $('maskBar').hidden = true;
    }
    $('frameGrid').replaceChildren();
    $('clipBar').hidden = true;
    $('extract').disabled = true;
    $('extractGray').disabled = true;
    updateClipUI();
  }

  function clipDuration() {
    if (app.editorTimeline && state.videoDuration) return state.videoDuration;
    return (state.frames.length * state.clipInterval) / 1000;
  }

  function updateClipUI() {
    const multi = state.frames.length > 0;
    const seekable = multi && (app.editorTimeline || state.frames.every((f) => f.data));
    $('bake').textContent = multi
      ? state.grayMode
        ? 'Bake all (Grayscale)'
        : 'Bake all frames'
      : state.grayMode
        ? 'Bake image (Grayscale)'
        : 'Bake image';
    $('clipBar').hidden = !multi && !app.editorTimeline;
    $('clipSeek').max = clipDuration() || 1;
    $('clipSeek').disabled = state.baking || state.extracting || !seekable;
    $('clipSeek').value = state.clipPosition;
    $('clipTime').textContent = state.clipPosition.toFixed(2) + ' / ' + clipDuration().toFixed(2) + ' s';
    $('clipPlay').textContent = state.clipPlaying ? 'Pause clip' : 'Play clip';
    $('clipPlay').disabled = state.baking || state.extracting || !seekable || (!app.editorTimeline && state.frames.length < 2);
    $('clipReset').disabled = state.baking || state.extracting || !multi;
    $('loopClip').disabled = $('clipPlay').disabled;
    $('cropVideo').disabled = state.baking || state.extracting || !state.videoFile;
    app.editorTimeline?.syncTransport();
  }

  function selectFrame(i, position = state.frames[i]?.at, keepPlaying = false) {
    if (!state.frames[i]) return;
    if (!keepPlaying) state.clipPlaying = false;
    state.selected = i;
    state.clipPosition = position;
    state.previewPair = null;
    const f = state.frames[i];
    f.img = app.images.activeFrameImg(f);
    state.source = f.img;
    if (state.source) {
      state.importedDims = null;
      state.sourceW = state.source.width;
      state.sourceH = state.source.height;
      app.images.prepare(i, true);
    }
    if (f.data) {
      state.records = f.data.slice();
      state.backend.upload(state.records);
      state.hasFit = true;
      if (state.frames.length > 1 && state.frames.every((x) => x.data)) {
        const q = Math.min(i, state.frames.length - 1);
        if (q < state.frames.length - 1) state.previewPair = { ...app.stagger.intervalPair(q), mix: 0 };
      }
    } else app.candidates.initQuick();
    state.fitError = f.error;
    state.dirty = true;
    app.controls.metrics();
    app.controls.setSourceButtons();
    updateClipUI();
  }

  function applyTimeline() {
    if (!state.frames.length) return;
    const q = (state.clipPosition * 1000) / state.clipInterval,
      i = Math.min(state.frames.length - 1, Math.floor(q)),
      j = Math.min(i + 1, state.frames.length - 1);
    if (state.frames.some((f) => !f.data)) {
      if (!app.editorTimeline) return;
      if (i !== state.selected) {
        selectFrame(i, state.clipPosition, true);
        app.masks.renderGrid();
      }
      updateClipUI();
      return;
    }
    state.previewPair =
      i === j
        ? { a: state.frames[i].data, b: state.frames[i].data, mix: 0 }
        : { ...app.stagger.intervalPair(i), mix: q - i };
    if (i !== state.selected) {
      state.selected = i;
      const f = state.frames[i];
      state.source = app.images.activeFrameImg(f);
      state.records = f.data.slice();
      state.fitError = f.error;
      if (!state.activeMaskId && f.thumb) {
        const c = $('sourceCanvas');
        c.width = f.thumb.width;
        c.height = f.thumb.height;
        c.getContext('2d').drawImage(f.thumb, 0, 0);
      }
      if (state.activeMaskId && app.editorTimeline) app.masks.drawSourceDisplay();
      app.masks.renderGrid();
      app.controls.metrics();
    }
    $('clipSeek').value = state.clipPosition;
    $('clipTime').textContent = state.clipPosition.toFixed(2) + ' / ' + clipDuration().toFixed(2) + ' s';
    app.editorTimeline?.syncTransport();
    if (!state.clipPlaying) state.dirty = true;
  }

  async function bakeAll() {
    if (state.videoFile && state.motionExtractedCount !== cfg.motionSampleCount) {
      state.stop = false;
      if (!(await app.video.loadVideo(state.videoFile))) return;
    }
    if (!state.frames.length) {
      await app.optimizer.bake(false);
      return;
    }
    if (state.baking || state.extracting || !app.images.activeFrameImg(state.frames[0])) return;
    const cap = Math.min(31, Math.max(1, state.frames.length - 1));
    state.bakedGroups = Math.min(clamp(cfg.updateGroups, 3, 31), cap);
    state.bakedMaxGroups = Math.min(clamp(Math.max(cfg.updateGroups, cfg.maxUpdateGroups), 3, 31), cap);
    state.intervalCache = null;
    state.batch = true;
    state.stop = false;
    state.motionRejected =
      state.motionBorn =
      state.motionChecked =
      state.motionDistanceRejected =
      state.motionEvidenceRejected =
      state.motionFlowTracked =
        0;
    state.clipPlaying = false;
    state.previewPair = null;
    for (const f of state.frames) {
      f.img = app.images.activeFrameImg(f);
      f.data = null;
      f.error = null;
      f.flags = null;
    }
    app.masks.renderGrid();
    app.controls.setBusy(true);
    let completed = 0;
    try {
      app.controls.status('Scanning clip spatiotemporal persistence & masks…');
      await yieldUI();
      await app.motion.analyzeClipSpatiotemporal();
      for (let i = 0; i < state.frames.length; i++) {
        if (state.stop) break;
        state.selected = i;
        const f = state.frames[i];
        state.source = app.images.activeFrameImg(f);
        state.sourceW = state.source.width;
        state.sourceH = state.source.height;
        state.importedDims = null;
        app.masks.renderGrid();
        state.temporalAnchor = i ? state.frames[i - 1].data : null;
        if (state.temporalAnchor) {
          state.records = state.temporalAnchor.slice();
          app.images.prepare(i, true);
          state.backend.upload(state.records);
        }
        await app.optimizer.bake(i > 0);
        f.data = state.records.slice();
        f.error = state.fitError;
        completed++;
        app.masks.renderGrid();
        $('clipInfo').textContent =
          `Baked ${completed}/${state.frames.length} (${state.grayMode ? 'gray' : 'color'}, ${state.masks.length} mask(s) preserved)`;
        if (state.stop) break;
      }
      app.controls.status(
        `${state.grayMode ? '[GRAY]' : '[COLOR]'} ${state.stop ? 'Stopped' : 'Bake complete'} · ${completed}/${state.frames.length} snapshots · stagger ${state.bakedGroups}–${state.bakedMaxGroups}f · ${state.motionFlowTracked} flow-tracked · ${state.motionRejected} rejected / ${state.motionChecked} moving`,
      );
    } catch (e) {
      app.controls.status('Clip baking failed: ' + e.message);
    } finally {
      state.temporalAnchor = null;
      state.batch = false;
      app.controls.setBusy(false);
      selectFrame(Math.max(0, completed - 1));
      app.masks.renderGrid();
      updateClipUI();
    }
  }

  async function refineSelected() {
    if (state.videoFile && state.motionExtractedCount !== cfg.motionSampleCount) {
      await bakeAll();
      return;
    }
    if (!state.frames.length) {
      await app.optimizer.bake(true);
      return;
    }
    if (state.baking || !state.source) return;
    const cap = Math.min(31, Math.max(1, state.frames.length - 1));
    const wantMin = Math.min(clamp(cfg.updateGroups, 3, 31), cap),
      wantMax = Math.min(clamp(Math.max(cfg.updateGroups, cfg.maxUpdateGroups), 3, 31), cap);
    if (state.bakedGroups !== wantMin || state.bakedMaxGroups !== wantMax) {
      await bakeAll();
      return;
    }
    state.intervalCache = null;
    const first = state.selected;
    if (!state.frames[first].data || (first && !state.frames[first - 1].data)) {
      app.controls.status('Bake all frames before refining the clip.');
      return;
    }
    state.clipPlaying = false;
    state.previewPair = null;
    state.batch = true;
    state.stop = false;
    state.motionRejected =
      state.motionBorn =
      state.motionChecked =
      state.motionDistanceRejected =
      state.motionEvidenceRejected =
      state.motionFlowTracked =
        0;
    app.controls.setBusy(true);
    let completed = first - 1;
    const initial = state.frames[first].data.slice();
    for (let i = first; i < state.frames.length; i++) {
      state.frames[i].data = null;
      state.frames[i].error = null;
      state.frames[i].flags = null;
    }
    try {
      await app.motion.analyzeClipSpatiotemporal();
      for (let i = first; i < state.frames.length && !state.stop; i++) {
        state.selected = i;
        state.source = app.images.activeFrameImg(state.frames[i]);
        state.sourceW = state.source.width;
        state.sourceH = state.source.height;
        state.importedDims = null;
        state.temporalAnchor = i ? state.frames[i - 1].data : null;
        state.records = state.temporalAnchor ? state.temporalAnchor.slice() : initial.slice();
        await app.optimizer.bake(true);
        state.frames[i].data = state.records.slice();
        state.frames[i].error = state.fitError;
        completed = i;
        app.masks.renderGrid();
      }
      app.controls.status(
        `${state.grayMode ? '[GRAY]' : '[COLOR]'} ${state.stop ? 'Stopped' : 'Refine complete'} · stagger ${state.bakedGroups}–${state.bakedMaxGroups}f · ${state.motionFlowTracked} flow-tracked · ${state.motionRejected} rejected`,
      );
    } catch (e) {
      app.controls.status('Refine failed: ' + e.message);
    } finally {
      state.temporalAnchor = null;
      state.batch = false;
      app.controls.setBusy(false);
      selectFrame(Math.max(0, completed));
      app.masks.renderGrid();
      updateClipUI();
    }
  }

  app.timeline = {
    clearClip,
    clipDuration,
    updateClipUI,
    selectFrame,
    applyTimeline,
    bakeAll,
    refineSelected,
  };
})(SwarmBaker);
