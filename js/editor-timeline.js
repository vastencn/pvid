// V2 track presentation and synchronized source video.

'use strict';

((app) => {
  const state = app.state;
  const { $, clamp } = app.util;
  let renderedFrames, trackSignature, rulerDuration, displayedAspect;
  let frameButtons = [],
    maskButtons = [];
  let loadedFile, sourceUrl, sourceReady, paintFrame;

  function timeLabel(seconds) {
    return seconds >= 60
      ? `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`
      : `${seconds.toFixed(1)}s`;
  }

  function sourceTitle() {
    if (state.videoFile) return paintFrame === state.frames[state.selected] ? 'Frame paint' : 'Source video';
    return state.source ? 'Source image' : 'Source unavailable';
  }

  function syncViewerSize() {
    const aspect = state.sourceW / state.sourceH;
    if (aspect === displayedAspect) return;
    displayedAspect = aspect;
    const width = Math.min(100, (aspect * 900) / 16);
    for (const screen of [$('sourceScreen'), $('view').parentElement]) {
      screen.style.setProperty('--editor-content-width', width + '%');
      screen.style.setProperty('--editor-source-aspect', aspect);
    }
  }

  function syncSource() {
    const original = $('originalVideo');
    if (loadedFile !== state.videoFile) {
      loadedFile = state.videoFile;
      sourceReady = false;
      if (sourceUrl) URL.revokeObjectURL(sourceUrl);
      sourceUrl = loadedFile ? URL.createObjectURL(loadedFile) : null;
      if (sourceUrl) original.src = sourceUrl;
      else {
        original.removeAttribute('src');
        original.load();
      }
    }
    const visible =
      sourceReady && !!state.videoFile && !state.activeMaskId && paintFrame !== state.frames[state.selected];
    $('originalWindow').hidden = !visible;
    if (!visible) {
      if (!original.paused) original.pause();
      return;
    }

    const crop = state.videoCrop;
    original.style.width = crop ? (100 * original.videoWidth) / crop.width + '%' : '100%';
    original.style.height = crop ? (100 * original.videoHeight) / crop.height + '%' : '100%';
    original.style.left = crop ? (-100 * crop.x) / crop.width + '%' : '0';
    original.style.top = crop ? (-100 * crop.y) / crop.height + '%' : '0';
    const playing = state.clipPlaying && !state.baking && !state.extracting;
    const time = clamp(state.clipPosition, 0, Math.max(0, original.duration - 0.001));
    if (!original.seeking && Math.abs(original.currentTime - time) > (playing ? 0.16 : 0.003))
      original.currentTime = time;
    if (playing && original.paused) original.play().catch(() => {});
    if (!playing && !original.paused) original.pause();
  }

  function syncMotion() {
    const toggle = $('play');
    toggle.textContent = state.playing ? 'Motion on' : 'Motion off';
    toggle.setAttribute('aria-pressed', state.playing);
    toggle.classList.toggle('active', state.playing);
  }

  function syncTransport() {
    syncViewerSize();
    syncSource();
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

  function createTrack(label, action, videoTrack = false) {
    const row = document.createElement('div');
    row.className = 'editor-track' + (videoTrack ? ' editor-video-track' : '');
    const heading = document.createElement('button');
    heading.type = 'button';
    heading.className = 'editor-track-label';
    heading.textContent = label;
    heading.onclick = action;
    const body = document.createElement('div');
    body.className = 'editor-track-body';
    row.append(heading, body);
    $('frameGrid').append(row);
    return { heading, body };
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

  function rebuildTracks(frames, masks) {
    $('frameGrid').replaceChildren();
    $('trackSheet').style.setProperty('--keyframe-count', Math.max(1, frames.length));
    frameButtons = [];
    maskButtons = [];
    if (!frames.length && !state.singleColorImg) return;
    const label = frames.length ? (state.videoFile ? 'Source video' : 'Particle clip') : 'Source image';
    const track = createTrack(label, () => chooseSource(state.selected), true);
    const duration = app.timeline.clipDuration();
    const position = (index) => (duration ? (frames[index]?.at ?? duration) / duration : Number(index > 0));
    if (frames.length) {
      frameButtons = frames.map((frame, i) => {
        const button = createSpan('editor-keyframe', `F${i + 1}`, position(i), position(i + 1), () =>
          chooseSource(i),
        );
        button.dataset.frame = i;
        button.title = `Frame ${i + 1} · ${timeLabel(frame.at)}${frame.data ? ' · Baked' : ''}${frame.paint ? ' · Painted' : ''}`;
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
    for (const mask of masks) {
      const select = () => app.masks.selectMask(mask.id);
      const { heading, body } = createTrack(mask.name, select);
      const label = frames.length ? `F${mask.start + 1}–F${mask.end + 1}` : 'Image';
      const span = createSpan(
        'editor-mask-span',
        label,
        position(mask.start),
        position(mask.end + 1),
        select,
      );
      span.title = `${mask.name} · ${label}`;
      body.append(span);
      maskButtons.push({ heading, span, id: mask.id });
    }
  }

  function renderTracks() {
    const frames = state.frames;
    const masks = state.masks;
    const signature = JSON.stringify([
      !!state.singleColorImg,
      masks.map((m) => [m.id, m.start, m.end]),
      frames.map((f) => [!!f.thumb, !!f.data, !!f.paint]),
    ]);
    if (frames !== renderedFrames || signature !== trackSignature) {
      renderedFrames = frames;
      trackSignature = signature;
      rebuildTracks(frames, masks);
    }
    frameButtons.forEach((button, i) =>
      button.setAttribute('aria-pressed', i === state.selected && !state.activeMaskId),
    );
    for (const { heading, span, id } of maskButtons) {
      heading.setAttribute('aria-pressed', id === state.activeMaskId);
      span.setAttribute('aria-pressed', id === state.activeMaskId);
    }
    syncTransport();
  }

  function bindControls() {
    const original = $('originalVideo');
    original.onloadeddata = () => {
      sourceReady = true;
      syncSource();
    };
    original.onseeked = syncSource;
    original.onerror = () => {
      sourceReady = false;
      syncSource();
    };
    syncMotion();
  }

  app.editorTimeline = {
    bindControls,
    renderTracks,
    syncTransport,
    syncMotion,
    sourceTitle,
    beginFramePaint,
    leavePaint,
  };
})(SwarmBaker);
