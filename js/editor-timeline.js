// V2 track presentation and source keyframe preview.

'use strict';

((app) => {
  const state = app.state;
  const { $, clamp } = app.util;
  let renderedFrames, renderedAsset, trackSignature, rulerDuration, displayedAspect;
  let frameButtons = [],
    maskButtons = [],
    priorityTrack,
    motionTrack;
  let paintFrame;

  function timeLabel(seconds) {
    return seconds >= 60
      ? `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`
      : `${seconds.toFixed(1)}s`;
  }

  function sourceTitle() {
    if (state.videoFile)
      return paintFrame === state.frames[state.selected] ? 'Frame paint' : 'Source keyframe';
    return state.source ? 'Source image' : 'Source unavailable';
  }

  function syncViewerSize() {
    const aspect = state.sourceW / state.sourceH;
    if (aspect === displayedAspect) return;
    displayedAspect = aspect;
    const width = Math.min(100, (aspect * 900) / 16);
    for (const screen of [$('sourceScreen'), $('view').parentElement]) {
      screen.style.setProperty('--editor-content-width', width + '%');
    }
  }

  function sourceSnapshot() {
    const frame = state.frames[state.selected];
    return frame !== paintFrame ? frame?.imgColor : null;
  }

  function syncMotion() {
    const toggle = $('play');
    toggle.textContent = state.playing ? 'Motion on' : 'Motion off';
    toggle.setAttribute('aria-pressed', state.playing);
    toggle.classList.toggle('active', state.playing);
  }

  function syncTransport() {
    syncViewerSize();
    const sheet = $('trackSheet');
    const duration = app.timeline.clipDuration();
    const fraction = duration ? clamp(state.clipPosition / duration, 0, 1) : 0;
    sheet.style.setProperty('--playhead-position', fraction);
    if (state.clipPlaying) {
      const scroller = sheet.parentElement;
      const labelWidth = sheet.querySelector('.editor-track-label').offsetWidth;
      const position = labelWidth + fraction * (sheet.clientWidth - labelWidth);
      if (position > scroller.scrollLeft + scroller.clientWidth - 10)
        scroller.scrollLeft = position - scroller.clientWidth + 30;
      else if (position < scroller.scrollLeft + labelWidth) scroller.scrollLeft = position - labelWidth;
    }
    if (duration === rulerDuration) return;
    rulerDuration = duration;
    const ticks = $('editorTicks');
    ticks.replaceChildren();
    if (!duration) return;
    const divisions = Math.min(6, Math.max(2, Math.ceil(duration)));
    for (let i = 0; i <= divisions; i++) {
      const tick = document.createElement('span');
      tick.style.left = (100 * i) / divisions + '%';
      tick.textContent = timeLabel((duration * i) / divisions);
      ticks.append(tick);
    }
  }

  function beginFramePaint() {
    if (!state.videoFile || state.activeMaskId || !state.frames[state.selected]) return;
    if (paintFrame === state.frames[state.selected]) return;
    state.clipPlaying = false;
    paintFrame = state.frames[state.selected];
    app.images.prepare(state.selected, true);
    app.controls.updateModeHeaders();
    app.timeline.updateClipUI();
  }

  function leavePaint() {
    paintFrame = null;
    state.activeMaskId = null;
    app.masks.updateMaskBarUI();
    if (state.source) app.masks.drawSourceDisplay();
    renderTracks();
  }

  function chooseSource(index) {
    if (state.baking || state.extracting) return;
    paintFrame = null;
    state.activeMaskId = null;
    app.masks.updateMaskBarUI();
    if (state.frames.length) app.timeline.selectFrame(index);
    else app.images.prepare(0, true);
    renderTracks();
  }

  function togglePriority() {
    if (state.baking || state.extracting || !state.source) return;
    state.showPriorityOverlay = !state.showPriorityOverlay;
    if (state.showPriorityOverlay) app.images.prepare(state.selected, false);
    app.masks.drawSourceDisplay();
    renderTracks();
  }

  function toggleMotionLayer() {
    if (state.baking || state.extracting || state.frames.length < 2 || !state.source) return;
    state.showMotionOverlay = !state.showMotionOverlay;
    app.masks.drawSourceDisplay();
    renderTracks();
  }

  function createTrack(label, action, videoTrack = false, toggleVisibility = null, openSettings = null) {
    const row = document.createElement('div');
    row.className = 'editor-track' + (videoTrack ? ' editor-video-track' : '');
    const header = document.createElement('div');
    header.className = 'editor-track-label';
    let visibility;
    if (toggleVisibility) {
      visibility = document.createElement('button');
      visibility.type = 'button';
      visibility.className = 'editor-vis-btn';
      visibility.setAttribute('aria-label', `${label} visibility`);
      visibility.title = `Toggle ${label.toLowerCase()} visibility`;
      visibility.onclick = toggleVisibility;
      header.append(visibility);
    }
    let settings;
    if (openSettings) {
      settings = document.createElement('button');
      settings.type = 'button';
      settings.className = 'editor-settings-btn';
      settings.setAttribute('aria-label', 'Base priority settings');
      settings.title = 'Base priority settings';
      settings.textContent = '⚙';
      settings.onclick = openSettings;
      header.append(settings);
    }
    const heading = document.createElement(action ? 'button' : 'span');
    if (action) heading.type = 'button';
    heading.className = 'editor-track-name';
    heading.textContent = label;
    heading.onclick = action;
    header.append(heading);
    const body = document.createElement('div');
    body.className = 'editor-track-body';
    row.append(header, body);
    $('frameGrid').append(row);
    return { heading, visibility, settings, body };
  }

  function createSpan(className, label, start, end, action) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.style.left = 100 * start + '%';
    button.style.width = 100 * (end - start) + '%';
    button.onclick = action;
    const text = document.createElement('span');
    text.textContent = label;
    button.append(text);
    return button;
  }

  function attachMaskHandle(handle, side, mask, body, update, position) {
    let drag;
    const last = state.frames.length - 1;
    const isStart = side === 'start';
    function rangeAt(boundary) {
      return isStart
        ? [Math.min(boundary, mask.end), mask.end]
        : [mask.start, Math.max(mask.start, boundary - 1)];
    }
    function move(event) {
      if (drag?.id !== event.pointerId) return;
      const rect = body.getBoundingClientRect();
      const fraction = clamp((event.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
      let boundary = isStart ? 0 : 1;
      for (let i = boundary + 1; i <= last + Number(!isStart); i++) {
        if (Math.abs(position(i) - fraction) < Math.abs(position(boundary) - fraction)) boundary = i;
      }
      drag.range = rangeAt(boundary);
      update(...drag.range);
      if (state.activeMaskId === mask.id) {
        $('maskStart').value = drag.range[0] + 1;
        $('maskEnd').value = drag.range[1] + 1;
      }
    }
    function finish(event, apply) {
      if (drag?.id !== event.pointerId) return;
      if (apply) move(event);
      const { range } = drag;
      drag = null;
      if (apply) app.masks.setMaskRange(mask.id, ...range);
      else update(mask.start, mask.end);
      app.masks.updateMaskBarUI();
    }
    handle.onpointerdown = (event) => {
      if (drag || state.baking || state.extracting || event.button !== 0) return;
      event.preventDefault();
      state.clipPlaying = false;
      app.timeline.updateClipUI();
      handle.setPointerCapture(event.pointerId);
      drag = { id: event.pointerId, range: [mask.start, mask.end] };
    };
    handle.onpointermove = move;
    handle.onpointerup = (event) => finish(event, true);
    handle.onpointercancel = handle.onlostpointercapture = (event) => finish(event, false);
    handle.onkeydown = (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const step = event.key === 'ArrowLeft' ? -1 : 1;
      const boundary = clamp(
        (isStart ? mask.start : mask.end + 1) + step,
        isStart ? 0 : 1,
        last + Number(!isStart),
      );
      app.masks.setMaskRange(mask.id, ...rangeAt(boundary));
      document.querySelector(`[data-mask-edge="${mask.id}-${side}"]`)?.focus();
    };
  }

  function rebuildTracks(frames, masks) {
    $('frameGrid').replaceChildren();
    $('trackSheet').style.setProperty('--keyframe-count', Math.max(1, frames.length));
    frameButtons = [];
    maskButtons = [];
    priorityTrack = null;
    motionTrack = null;
    if (frames.length < 2) app.editorSpeedTrack.clear();
    if (!frames.length && !state.singleColorImg) return;
    const label = frames.length ? (state.videoFile ? 'Source video' : 'Particle clip') : 'Source image';
    const track = createTrack(label, () => chooseSource(state.selected), true);
    const duration = app.timeline.clipDuration();
    const position = (index) => (duration ? app.timeline.frameTime(index) / duration : Number(index > 0));
    if (frames.length) {
      frameButtons = frames.map((frame, i) => {
        const button = createSpan('editor-keyframe', `F${i + 1}`, position(i), position(i + 1), () =>
          chooseSource(i),
        );
        button.dataset.frame = i;
        button.title = `Frame ${i + 1} · ${timeLabel(app.timeline.frameTime(i))}${frame.data ? ' · Baked' : ''}${frame.paint ? ' · Painted' : ''}`;
        button.classList.toggle('is-baked', !!frame.data);
        if (frame.thumb) button.prepend(frame.thumb);
        track.body.append(button);
        return button;
      });
    } else {
      const button = createSpan('editor-keyframe', 'Image', 0, 1, () => chooseSource(0));
      track.body.append(button);
      frameButtons = [button];
    }
    if (frames.length >= 2) {
      const { heading, body } = createTrack('Speed');
      heading.title =
        'Drag up to lengthen a frame. Shift-click to select a range, or Ctrl-click to select individual frames.';
      app.editorSpeedTrack.mount(body, frames, position);
    }
    if (state.source || state.singleColorImg || frames[0]?.imgColor) {
      const openSettings = (event) => app.controls.togglePriorityModal(undefined, event.currentTarget);
      const { heading, visibility, settings, body } = createTrack(
        'Base priority',
        openSettings,
        false,
        togglePriority,
        openSettings,
      );
      const span = createSpan('editor-priority-span', 'Heatmap settings', 0, 1, openSettings);
      body.append(span);
      priorityTrack = { heading, visibility, settings, span };
    }
    if (frames.length > 1 && frames[0]?.imgColor) {
      const { heading, visibility, body } = createTrack(
        'Motion flow',
        toggleMotionLayer,
        false,
        toggleMotionLayer,
      );
      const mSpan = createSpan('editor-motion-span', 'Optical flow + occlusion', 0, 1, toggleMotionLayer);
      mSpan.title = 'Toggle dense optical flow vectors & magenta occlusion overlay';
      body.append(mSpan);
      motionTrack = { heading, visibility, span: mSpan };
    }
    for (const mask of masks) {
      const select = () => app.masks.selectMask(mask.id);
      const { heading, visibility, body } = createTrack(mask.name, select, false, () =>
        app.masks.toggleMaskVisibility(mask.id),
      );
      const span = document.createElement('div');
      span.className = 'editor-mask-span';
      const selectSpan = document.createElement('button');
      selectSpan.type = 'button';
      selectSpan.className = 'editor-mask-select';
      selectSpan.onclick = select;
      span.append(selectSpan);
      function update(start, end) {
        span.style.left = 100 * position(start) + '%';
        span.style.width = 100 * (position(end + 1) - position(start)) + '%';
        selectSpan.textContent = frames.length ? `F${start + 1}–F${end + 1}` : 'Image';
        selectSpan.title = `${mask.name} · ${selectSpan.textContent}`;
      }
      if (frames.length > 1) {
        for (const side of ['start', 'end']) {
          const handle = document.createElement('button');
          handle.type = 'button';
          handle.className = `editor-mask-handle editor-mask-handle-${side === 'start' ? 'left' : 'right'}`;
          handle.dataset.maskEdge = `${mask.id}-${side}`;
          handle.setAttribute('aria-label', `Trim ${mask.name} ${side}`);
          span.append(handle);
          attachMaskHandle(handle, side, mask, body, update, position);
        }
      }
      update(mask.start, mask.end);
      body.append(span);
      maskButtons.push({ heading, visibility, span, selectSpan, id: mask.id });
    }
  }

  function renderTracks() {
    const frames = state.frames;
    const masks = state.masks;
    const signature = JSON.stringify([
      app.timeline.clipDuration(),
      !!state.singleColorImg,
      masks.map((m) => [m.id, m.start, m.end]),
      frames.map((f, i) => [!!f.thumb, !!f.data, !!f.paint, app.timeline.frameSpeed(i)]),
    ]);
    if (frames !== renderedFrames || state.playbackAsset !== renderedAsset || signature !== trackSignature) {
      renderedFrames = frames;
      renderedAsset = state.playbackAsset;
      trackSignature = signature;
      rebuildTracks(frames, masks);
    }
    frameButtons.forEach((button, i) =>
      button.setAttribute('aria-pressed', i === state.selected && !state.activeMaskId),
    );
    if (priorityTrack) {
      priorityTrack.visibility.setAttribute('aria-pressed', state.showPriorityOverlay);
      for (const button of [priorityTrack.heading, priorityTrack.settings, priorityTrack.span]) {
        button.setAttribute('aria-expanded', state.priorityModalOpen);
        button.setAttribute('aria-controls', 'priorityModal');
      }
      priorityTrack.span.classList.toggle('is-hidden-layer', !state.showPriorityOverlay);
    }
    if (motionTrack) {
      motionTrack.heading.setAttribute('aria-pressed', state.showMotionOverlay);
      motionTrack.visibility.setAttribute('aria-pressed', state.showMotionOverlay);
      motionTrack.span.setAttribute('aria-pressed', state.showMotionOverlay);
      motionTrack.span.classList.toggle('is-hidden-layer', !state.showMotionOverlay);
    }
    for (const { heading, visibility, span, selectSpan, id } of maskButtons) {
      const active = id === state.activeMaskId;
      const visible = masks.find((mask) => mask.id === id)?.visible !== false;
      heading.setAttribute('aria-pressed', active);
      selectSpan.setAttribute('aria-pressed', active);
      visibility.setAttribute('aria-pressed', visible);
      span.classList.toggle('is-active', active);
      span.classList.toggle('is-hidden-layer', !visible);
    }
    syncTransport();
  }

  app.editorTimeline = {
    renderTracks,
    syncTransport,
    syncMotion,
    sourceTitle,
    sourceSnapshot,
    beginFramePaint,
    leavePaint,
  };
})(SwarmBaker);
