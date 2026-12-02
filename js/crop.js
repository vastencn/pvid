// Whole-clip crop selection in original video pixels.

'use strict';

((app) => {
  const state = app.state;
  const { $, clamp } = app.util;
  const fields = { x: 'cropX', y: 'cropY', width: 'cropWidth', height: 'cropHeight' };

  function fullRegion(width, height) {
    return { x: 0, y: 0, width, height };
  }

  function sameRegion(a, b) {
    return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  }

  function constrainRegion(crop, full) {
    if (!crop) return full;
    const x = clamp(crop.x, 0, full.width - 1);
    const y = clamp(crop.y, 0, full.height - 1);
    return {
      x,
      y,
      width: clamp(crop.width, 1, full.width - x),
      height: clamp(crop.height, 1, full.height - y),
    };
  }

  function syncPreview() {
    const cropped = !!state.videoCrop;
    $('cropVideo').classList.toggle('active', cropped);
    const widthPercent = Math.min(100, (state.sourceW / state.sourceH) * (9 / 16) * 100);
    for (const screen of [$('sourceScreen'), $('view').parentElement]) {
      screen.classList.toggle('cropped-screen', cropped);
      if (cropped) screen.style.setProperty('--crop-content-width', widthPercent + '%');
      else screen.style.removeProperty('--crop-content-width');
    }
  }

  function bindControls() {
    const dialog = $('cropDialog');
    const stage = $('cropStage');
    const preview = $('cropPreview');
    const selection = $('cropSelection');
    const status = $('cropStatus');
    let url, full, draft, drag, previewTime;

    function updateSelection() {
      for (const [key, id] of Object.entries(fields)) $(id).value = draft[key];
      $(fields.x).max = full.width - 1;
      $(fields.y).max = full.height - 1;
      $(fields.width).max = full.width - draft.x;
      $(fields.height).max = full.height - draft.y;
      selection.style.left = (100 * draft.x) / full.width + '%';
      selection.style.top = (100 * draft.y) / full.height + '%';
      selection.style.width = (100 * draft.width) / full.width + '%';
      selection.style.height = (100 * draft.height) / full.height + '%';
    }

    function setReady(ready) {
      stage.hidden = !ready;
      $('cropFields').disabled = !ready;
      $('cropFullFrame').disabled = !ready;
      $('cropApply').disabled = !ready;
    }

    function releasePreview() {
      if (!url) return;
      draft = full = drag = null;
      preview.removeAttribute('src');
      preview.load();
      URL.revokeObjectURL(url);
      url = null;
    }

    $('cropVideo').onclick = () => {
      if (!state.videoFile || state.baking || state.extracting || dialog.open) return;
      releasePreview();
      state.clipPlaying = false;
      app.timeline.updateClipUI();
      previewTime = state.frames[state.selected]?.at || 0;
      status.textContent = 'Loading video preview…';
      setReady(false);
      dialog.showModal();
      url = URL.createObjectURL(state.videoFile);
      preview.src = url;
    };

    preview.onloadeddata = () => {
      if (!dialog.open || draft) return;
      full = fullRegion(preview.videoWidth, preview.videoHeight);
      draft = constrainRegion(state.videoCrop, full);
      stage.style.setProperty('--crop-aspect', full.width / full.height);
      if (previewTime > 0) preview.currentTime = previewTime;
      status.textContent = '';
      updateSelection();
      setReady(true);
    };
    preview.onerror = () => {
      if (!dialog.open) return;
      status.textContent = 'Video preview could not be decoded.';
      setReady(false);
    };

    function point(event) {
      const bounds = stage.getBoundingClientRect();
      return {
        x: clamp(Math.round(((event.clientX - bounds.left) * full.width) / bounds.width), 0, full.width),
        y: clamp(Math.round(((event.clientY - bounds.top) * full.height) / bounds.height), 0, full.height),
      };
    }

    stage.onpointerdown = (event) => {
      if (!draft || drag || event.button !== 0) return;
      drag = { ...point(event), id: event.pointerId };
      stage.setPointerCapture(event.pointerId);
    };
    function dragSelection(event) {
      if (drag?.id !== event.pointerId) return;
      const { x, y } = point(event);
      const width = Math.abs(x - drag.x);
      const height = Math.abs(y - drag.y);
      if (!width || !height) return;
      draft = { x: Math.min(x, drag.x), y: Math.min(y, drag.y), width, height };
      updateSelection();
    }
    stage.onpointermove = dragSelection;
    stage.onpointerup = (event) => {
      dragSelection(event);
      if (drag?.id === event.pointerId) drag = null;
    };
    stage.onlostpointercapture = (event) => {
      if (drag?.id === event.pointerId) drag = null;
    };

    for (const [key, id] of Object.entries(fields)) {
      $(id).onchange = (event) => {
        if (!draft) return;
        const value = event.target.valueAsNumber;
        if (Number.isFinite(value)) draft = constrainRegion({ ...draft, [key]: Math.round(value) }, full);
        updateSelection();
      };
    }

    $('cropFullFrame').onclick = () => {
      draft = full;
      updateSelection();
    };
    $('cropCancel').onclick = () => dialog.close();
    dialog.querySelector('form').onsubmit = async (event) => {
      event.preventDefault();
      if (!draft || $('cropApply').disabled) return;
      const values = Object.fromEntries(
        Object.entries(fields).map(([key, id]) => [key, $(id).valueAsNumber]),
      );
      const next = constrainRegion(values, full);
      dialog.close();
      if (sameRegion(next, state.videoCrop || full)) return;
      state.stop = false;
      await app.video.loadVideo(state.videoFile, null, { crop: next, interval: state.clipInterval });
    };
    dialog.onclose = () => {
      if (!dialog.open) releasePreview();
    };
  }

  app.crop = { fullRegion, sameRegion, constrainRegion, syncPreview, bindControls };
})(SwarmBaker);
