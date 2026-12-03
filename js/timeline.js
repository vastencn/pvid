// Frame selection, clip playback, and batch baking.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $, clamp, yieldUI } = app.util;
  let sourceTiming;

  function timing() {
    const asset = state.playbackAsset;
    if (asset?.interval) return asset;
    const { frames, clipInterval } = state;
    if (frames.length < 2) return null;
    if (
      sourceTiming?.frames !== frames ||
      sourceTiming.interval !== clipInterval ||
      sourceTiming.speed !== cfg.playSpeed
    ) {
      const speeds = Uint8Array.from(frames, (frame) => frame.speedByte ?? 10);
      const edited = cfg.playSpeed !== 1 || speeds.some((speed) => speed !== 10);
      sourceTiming = {
        frames,
        interval: clipInterval,
        speed: cfg.playSpeed,
        value: edited ? { frames, ...SWMPlayer.timingFor(speeds, clipInterval, cfg.playSpeed) } : null,
      };
    }
    return sourceTiming.value;
  }

  function frameSpeed(i) {
    return state.playbackAsset?.frameSpeeds[i] ?? state.frames[i]?.speedByte ?? 10;
  }

  function setFrameSpeeds(changes) {
    if (state.baking || state.extracting || state.frames.length < 2) return;
    const previous = timing();
    const duration = clipDuration();
    const index = Math.min(
      state.frames.length - 1,
      Math.floor(
        previous
          ? SWMPlayer.cursorAt(previous, state.clipPosition)
          : (state.clipPosition * 1000) / state.clipInterval,
      ),
    );
    const start = frameTime(index);
    const span = frameTime(index + 1) - start;
    const fraction = span > 0 ? clamp((state.clipPosition - start) / span, 0, 1) : 0;

    const speeds = Uint8Array.from(state.frames, (_, i) => frameSpeed(i));
    let changed = false;
    for (const [i, speed] of changes) {
      if (!state.frames[i] || !Number.isInteger(speed) || speed < 1 || speed > 255 || speeds[i] === speed)
        continue;
      speeds[i] = state.frames[i].speedByte = speed;
      changed = true;
    }
    if (!changed) return;
    app.swm.updateBakedTiming(speeds);
    sourceTiming = null;
    const nextStart = frameTime(index);
    state.clipPosition =
      duration > 0 && state.clipPosition >= duration
        ? clipDuration()
        : nextStart + (frameTime(index + 1) - nextStart) * fraction;
    state.lastClock = 0;
    state.dirty = true;
    updateClipUI();
    app.editorTimeline?.renderTracks();
  }

  function clearClip(resetMasks = false) {
    sourceTiming = null;
    state.intervalCache = null;
    app.swm.setBaked(null);
    state.bakedGroups = cfg.updateGroups;
    state.bakedMaxGroups = cfg.maxUpdateGroups;
    state.motionExtractedCount = -1;
    state.clipPersistMap = state.clipTempVarMap = null;
    state.spatioTemporalTubes = 0;
    state.frames = [];
    state.selected = 0;
    state.clipPosition = 0;
    state.clipPlaying = false;
    state.videoFile = null;
    state.videoStream = null;
    state.nativeFlow = null;
    app.motionField.clearSliceCache();
    state.videoDuration = 0;
    state.videoCrop = null;
    app.crop.syncPreview();
    if (app.editorTimeline) $('clipInfo').textContent = 'No video loaded.';
    state.previewPair = null;
    state.temporalAnchor = null;
    if (resetMasks) {
      state.masks = [];
      state.priorityModifiers = [];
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
    const playback = timing();
    if (playback) return playback.totalDuration;
    if (app.editorTimeline && state.videoDuration) return state.videoDuration;
    return (state.frames.length * state.clipInterval) / 1000;
  }

  function syncTimelinePosition() {
    $('clipSeek').value = state.clipPosition;
    $('clipTime').textContent = state.clipPosition.toFixed(2) + ' / ' + clipDuration().toFixed(2) + ' s';
    app.editorTimeline?.syncTransport();
  }

  function updateClipUI() {
    const multi = state.frames.length > 0;
    const seekable = multi && (app.editorTimeline || state.frames.every((f) => f.data));
    const playable = state.frames.length >= 2 && (app.editorTimeline ? !!state.playbackAsset : seekable);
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
    $('clipPlay').textContent = state.clipPlaying ? 'Pause clip' : 'Play clip';
    $('clipPlay').disabled = state.baking || state.extracting || !playable;
    if (app.editorTimeline)
      $('clipPlay').title = playable ? 'Play the baked SWM animation' : 'Bake all frames to play';
    $('clipReset').disabled = state.baking || state.extracting || !multi;
    $('loopClip').disabled = $('clipPlay').disabled;
    $('cropVideo').disabled = state.baking || state.extracting || !state.videoFile;
    syncTimelinePosition();
  }

  function frameTime(i) {
    if (i >= state.frames.length) return clipDuration();
    return timing()?.frameTimes[i] ?? state.frames[i]?.at ?? clipDuration();
  }

  function selectFrame(i, position = frameTime(i), keepPlaying = false) {
    if (!state.frames[i]) return;
    if (!keepPlaying) state.clipPlaying = false;
    state.selected = i;
    state.clipPosition = position;
    state.previewPair = null;
    if (app.editorTimeline) state.time = 0;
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
      if (!state.playbackAsset) state.backend.upload(state.records);
      state.hasFit = true;
      if (!state.playbackAsset && !app.editorTimeline && state.frames.every((frame) => frame.data))
        state.previewPair = pairAt(i, 0);
    } else app.candidates.initQuick();
    state.fitError = f.error;
    state.dirty = true;
    app.controls.metrics();
    app.controls.setSourceButtons();
    updateClipUI();
  }

  function pairAt(i, mix) {
    const playback = state.playbackAsset ? app.swm.editorPlayback(state.playbackAsset) : state;
    if (i < playback.frames.length - 1) return { ...app.stagger.intervalPair(i, playback), mix };
    const records = playback.frames[i].data;
    return { a: records, b: records, mix: 0 };
  }

  function centerRecords() {
    if (state.baking) return state.records;
    const asset = state.playbackAsset;
    if (asset) {
      if (!asset.interval) return app.swm.unpackAssetFrames(asset)[0].data;
      const cursor = SWMPlayer.cursorAt(asset, state.clipPosition);
      const frame = Math.min(asset.frames.length - 1, cursor | 0);
      return app.stagger.playbackRecords(pairAt(frame, cursor - frame));
    }
    return state.previewPair ? app.stagger.playbackRecords(state.previewPair) : state.records;
  }

  function capturePlayback() {
    if (state.frames.every((frame) => frame.data)) app.swm.setBaked(app.swm.encode(state.grayMode));
  }

  function applyTimeline() {
    if (!state.frames.length) return;
    const playback = timing();
    const q = playback
      ? SWMPlayer.cursorAt(playback, state.clipPosition)
      : (state.clipPosition * 1000) / state.clipInterval;
    const i = Math.min(state.frames.length - 1, q | 0);
    if (app.editorTimeline ? !state.playbackAsset : state.frames.some((f) => !f.data)) {
      if (!app.editorTimeline) return;
      if (i !== state.selected) {
        selectFrame(i, state.clipPosition, true);
        app.masks.renderGrid();
      }
      syncTimelinePosition();
      return;
    }
    if (!state.playbackAsset) state.previewPair = pairAt(i, q - i);
    if (i !== state.selected) {
      state.selected = i;
      const f = state.frames[i];
      state.source = app.images.activeFrameImg(f);
      state.records = f.data.slice();
      state.fitError = f.error;
      if (state.showPriorityOverlay && state.source) app.images.prepare(i, false);
      if (app.editorTimeline && state.source) app.masks.drawSourceDisplay();
      else if (!state.activeMaskId && f.thumb) {
        const c = $('sourceCanvas');
        c.width = f.thumb.width;
        c.height = f.thumb.height;
        c.getContext('2d').drawImage(f.thumb, 0, 0);
      }
      app.masks.renderGrid();
      app.controls.metrics();
    }
    syncTimelinePosition();
    if (!state.clipPlaying) state.dirty = true;
  }

  async function finishBake() {
    if (state.stop) return;
    const { evicted, reallocated } = await app.contamination.runContaminationPasses();
    state.contaminationEvicted = evicted;
    state.contaminationReallocated = reallocated;
    if (!state.stop && cfg.makeHoles) state.holesCleared = await app.holes.runMakeHolesClip();
    if (!state.stop) capturePlayback();
  }

  function postProcessingSummary() {
    return (
      `${state.contaminationEvicted} evicted · ${state.contaminationReallocated} reallocated` +
      (cfg.makeHoles ? ` · ${state.holesCleared} adjusted by Make holes` : '')
    );
  }

  async function bakeAll() {
    if (state.videoFile && state.motionExtractedCount !== cfg.motionSampleCount) {
      state.stop = false;
      if (!(await app.video.loadVideo(state.videoFile, null, { interval: state.clipInterval }))) return;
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
    app.swm.setBaked(null);
    state.batch = true;
    state.stop = false;
    state.spatioTemporalTubes = 0;
    state.motionRejected =
      state.motionBorn =
      state.motionChecked =
      state.motionDistanceRejected =
      state.motionEvidenceRejected =
      state.motionFlowTracked =
      state.contaminationEvicted =
      state.contaminationReallocated =
      state.holesCleared =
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
      app.controls.status('Scanning clip spatiotemporal persistence & optical flow…');
      await yieldUI();
      await app.motion.analyzeClipSpatiotemporal();
      if (cfg.flowTrack || state.showMotionOverlay) await app.motionField.computeAllFrameFlows();
      const sweep = await app.spatiotemporal.runSpatioTemporalPrePass();
      state.spatioTemporalTubes = sweep?.tubes || 0;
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
        await app.optimizer.bake(i > 0, sweep?.seeds[i]);
        f.data = state.records.slice();
        f.error = state.fitError;
        completed++;
        app.masks.renderGrid();
        $('clipInfo').textContent =
          `Baked ${completed}/${state.frames.length} (${state.grayMode ? 'gray' : 'color'}, ${state.masks.length} mask(s) preserved)`;
        if (state.stop) break;
      }
      await finishBake();
      app.controls.status(
        `${state.grayMode ? '[GRAY]' : '[COLOR]'} ${state.stop ? 'Stopped' : 'Bake complete'} · ${completed}/${state.frames.length} snapshots · stagger ${state.bakedGroups}–${state.bakedMaxGroups}f · ${state.motionFlowTracked} flow-tracked · ${state.motionRejected} rejected / ${state.motionChecked} moving · ${postProcessingSummary()}` +
          (cfg.spatioTemporalSweep && state.frames.length > 1
            ? ` · ${state.spatioTemporalTubes} pre-swept tubes`
            : ''),
      );
    } catch (e) {
      app.controls.status('Clip baking failed: ' + e.message);
    } finally {
      state.temporalAnchor = null;
      state.batch = false;
      app.controls.setBusy(false);
      selectFrame(state.playbackAsset ? 0 : Math.max(0, completed - 1));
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
    const first = state.selected;
    if (!state.frames[first].data || (first && !state.frames[first - 1].data)) {
      app.controls.status('Bake all frames before refining the clip.');
      return;
    }
    state.intervalCache = null;
    app.swm.setBaked(null);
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
      state.contaminationEvicted =
      state.contaminationReallocated =
      state.holesCleared =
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
      if (cfg.flowTrack || state.showMotionOverlay) await app.motionField.computeAllFrameFlows();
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
      await finishBake();
      app.controls.status(
        `${state.grayMode ? '[GRAY]' : '[COLOR]'} ${state.stop ? 'Stopped' : 'Refine complete'} · stagger ${state.bakedGroups}–${state.bakedMaxGroups}f · ${state.motionFlowTracked} flow-tracked · ${state.motionRejected} rejected · ${postProcessingSummary()}`,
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
    frameTime,
    frameSpeed,
    setFrameSpeeds,
    updateClipUI,
    selectFrame,
    applyTimeline,
    centerRecords,
    bakeAll,
    refineSelected,
  };
})(SwarmBaker);
