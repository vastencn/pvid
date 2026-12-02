// Timeline masks, per-frame painting, and their preview controls.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $, clamp, TAU } = app.util;

  // A selected mask receives brush strokes. Otherwise strokes apply to the selected frame.
  let maskSeq = 1;
  const fullLayers = new WeakMap();

  let paintTool = 'brush',
    brushRadius = 26,
    isPainting = false,
    paintEraseNow = false,
    lastPt = null;

  function createWhiteLayer(w, h) {
    const c = document.createElement('canvas');
    c.width = Math.max(1, w);
    c.height = Math.max(1, h);
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, c.width, c.height);
    return c;
  }

  function reframeLayer(layer, previous, next, full, size, fullSize) {
    const original = fullLayers.get(layer) || createWhiteLayer(fullSize.width, fullSize.height);
    const scaleX = original.width / full.width;
    const scaleY = original.height / full.height;
    original
      .getContext('2d')
      .drawImage(
        layer,
        previous.x * scaleX,
        previous.y * scaleY,
        previous.width * scaleX,
        previous.height * scaleY,
      );
    if (app.crop.sameRegion(next, full)) return original;

    const cropped = createWhiteLayer(size.width, size.height);
    cropped
      .getContext('2d')
      .drawImage(
        original,
        next.x * scaleX,
        next.y * scaleY,
        next.width * scaleX,
        next.height * scaleY,
        0,
        0,
        size.width,
        size.height,
      );
    // Keep strokes outside the visible crop available when the crop expands.
    fullLayers.set(cropped, original);
    return cropped;
  }

  function ensureDefaultMask(w, h, nf = 1) {
    if (!state.masks.length) {
      maskSeq = 1;
      state.masks = [
        {
          id: maskSeq++,
          name: 'Mask 1',
          start: 0,
          end: Math.max(0, nf - 1),
          visible: true,
          canvas: createWhiteLayer(w, h),
        },
      ];
    } else {
      for (const m of state.masks) {
        m.start = clamp(m.start, 0, Math.max(0, nf - 1));
        m.end = clamp(Math.max(m.start, m.end), 0, Math.max(0, nf - 1));
        if (m.canvas.width !== w || m.canvas.height !== h) {
          const nc = createWhiteLayer(w, h);
          nc.getContext('2d').drawImage(m.canvas, 0, 0, w, h);
          m.canvas = nc;
        }
      }
    }
  }

  function getActiveMask() {
    return state.masks.find((m) => m.id === state.activeMaskId) || null;
  }

  function framePaintLayer(frameIdx, create = false) {
    if (state.frames.length) {
      const f = state.frames[frameIdx];
      if (!f) return null;
      if (!f.paint && create) f.paint = createWhiteLayer(state.sourceW, state.sourceH);
      return f.paint || null;
    }
    if (!state.singlePaintCanvas && create)
      state.singlePaintCanvas = createWhiteLayer(state.sourceW, state.sourceH);
    return state.singlePaintCanvas;
  }

  function masksForFrame(frameIdx) {
    const idx = state.frames.length ? frameIdx : 0;
    return state.masks.filter((m) => m.visible !== false && idx >= m.start && idx <= m.end);
  }

  const compScratch = document.createElement('canvas');

  // Multiply the source by the masks covering this frame and its optional paint layer.
  function compositeMaskedSource(
    rawImg,
    frameIdx,
    w = rawImg.width,
    h = rawImg.height,
    includeFramePaint = true,
  ) {
    if (!rawImg) return null;
    const activeMasks = masksForFrame(frameIdx);
    const fPaint = includeFramePaint ? framePaintLayer(frameIdx, false) : null;
    if (!activeMasks.length && !fPaint) return rawImg;
    if (compScratch.width !== w || compScratch.height !== h) {
      compScratch.width = w;
      compScratch.height = h;
    }
    const ctx = compScratch.getContext('2d');
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(rawImg, 0, 0, w, h);
    ctx.globalCompositeOperation = 'multiply';
    for (const m of activeMasks) ctx.drawImage(m.canvas, 0, 0, w, h);
    if (fPaint) ctx.drawImage(fPaint, 0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
    return compScratch;
  }

  // Display the active mask and optional reference image, or the prepared frame.
  function drawSourceDisplay(showOverlay = true) {
    const s = $('sourceCanvas');
    const scale = Math.min(1, 1000 / Math.max(state.sourceW, state.sourceH)),
      sw = Math.max(1, Math.round(state.sourceW * scale)),
      sh = Math.max(1, Math.round(state.sourceH * scale));
    if (s.width !== sw || s.height !== sh) {
      s.width = sw;
      s.height = sh;
    }
    const sc = s.getContext('2d');
    function drawOverlay() {
      if (!showOverlay || !state.source) return;
      if (state.showPriorityOverlay) {
        const heatmap = app.priority.renderHeatmap();
        if (heatmap) {
          sc.save();
          sc.globalAlpha = cfg.priorityOpacity;
          sc.drawImage(heatmap, 0, 0, sw, sh);
          sc.restore();
        }
      }
      if (state.showMotionOverlay && state.frames.length > 1) {
        const flowCanvas = app.motionField.renderMotionOverlay(state.selected);
        if (flowCanvas) {
          sc.save();
          sc.globalAlpha = 0.78;
          sc.drawImage(flowCanvas, 0, 0, sw, sh);
          sc.restore();
        }
      }
    }
    const m = getActiveMask();
    if (m && m.visible !== false) {
      sc.fillStyle = '#ffffff';
      sc.fillRect(0, 0, sw, sh);
      if ($('maskGhost').checked) {
        const refIdx = state.frames.length ? clamp(state.selected, m.start, m.end) : 0;
        const ghostSrc = state.frames.length
          ? app.images.activeFrameImg(state.frames[refIdx])
          : state.grayMode
            ? state.singleGrayImg
            : state.singleColorImg;
        if (ghostSrc) {
          sc.save();
          sc.globalAlpha = 0.24;
          sc.drawImage(ghostSrc, 0, 0, sw, sh);
          sc.restore();
        }
      }
      sc.save();
      sc.globalCompositeOperation = 'multiply';
      sc.drawImage(m.canvas, 0, 0, sw, sh);
      sc.restore();
      drawOverlay();
      return;
    }
    const snapshot = app.editorTimeline?.sourceSnapshot();
    if (snapshot) {
      sc.clearRect(0, 0, sw, sh);
      sc.drawImage(snapshot, 0, 0, sw, sh);
      drawOverlay();
      return;
    }
    if (!state.source || !state.foreground) return;
    const w = state.refW,
      h = state.refH,
      sat = state.grayMode ? 0 : cfg.saturation;
    const maskedSrc = compositeMaskedSource(state.source, state.selected, state.sourceW, state.sourceH, true);
    sc.fillStyle = '#000000';
    sc.fillRect(0, 0, sw, sh);
    sc.filter = `blur(${(cfg.sourceBlur * sw) / w}px) saturate(${sat}) contrast(${cfg.contrast})`;
    sc.drawImage(maskedSrc, 0, 0, sw, sh);
    sc.filter = 'none';
    const preview = sc.getImageData(0, 0, sw, sh);
    for (let y = 0; y < sh; y++)
      for (let x = 0; x < sw; x++) {
        const xx = Math.min(w - 1, Math.floor((x * w) / sw)),
          yy = Math.min(h - 1, Math.floor((y * h) / sh)),
          k = (y * sw + x) * 4;
        if (!state.foreground[(h - 1 - yy) * w + xx]) {
          preview.data[k] = preview.data[k + 1] = preview.data[k + 2] = 0;
        } else if (state.grayMode) {
          const gy = app.images.luma(preview.data[k], preview.data[k + 1], preview.data[k + 2]);
          preview.data[k] = preview.data[k + 1] = preview.data[k + 2] = gy;
        }
      }
    sc.putImageData(preview, 0, 0);
    drawOverlay();
  }

  function buildMaskThumb(m) {
    const tw = Math.min(180, state.sourceW),
      th = Math.max(1, Math.round((tw * state.sourceH) / state.sourceW));
    const c = m.thumb || document.createElement('canvas');
    c.width = tw;
    c.height = th;
    const x = c.getContext('2d');
    x.fillStyle = '#ffffff';
    x.fillRect(0, 0, tw, th);
    x.drawImage(m.canvas, 0, 0, tw, th);
    m.thumb = c;
    return c;
  }

  function refreshFrameThumb(idx) {
    if (!state.frames[idx]) return;
    const f = state.frames[idx],
      prevSource = state.source,
      prevSel = state.selected,
      prevMask = state.activeMaskId;
    state.activeMaskId = null;
    state.selected = idx;
    state.source = app.images.activeFrameImg(f);
    if (!state.source) {
      state.activeMaskId = prevMask;
      state.selected = prevSel;
      state.source = prevSource;
      return;
    }
    app.images.prepare(idx, false);
    const tw = Math.min(180, state.sourceW),
      th = Math.max(1, Math.round((tw * state.sourceH) / state.sourceW));
    const c = f.thumb || document.createElement('canvas');
    c.width = tw;
    c.height = th;
    drawSourceDisplay(false);
    c.getContext('2d').drawImage($('sourceCanvas'), 0, 0, tw, th);
    f.thumb = c;
    state.activeMaskId = prevMask;
    state.selected = prevSel;
    state.source = prevSource;
  }

  function rebuildThumbnailsAndSource(rangeStart = 0, rangeEnd = state.frames.length - 1) {
    for (const m of state.masks) buildMaskThumb(m);
    if (state.frames.length && state.frames[0].imgColor) {
      const lo = clamp(rangeStart, 0, state.frames.length - 1),
        hi = clamp(rangeEnd, 0, state.frames.length - 1);
      for (let i = lo; i <= hi; i++) {
        state.frames[i].img = app.images.activeFrameImg(state.frames[i]);
        refreshFrameThumb(i);
      }
      state.source = app.images.activeFrameImg(state.frames[state.selected]);
      app.images.prepare(state.selected, true);
      renderGrid();
    } else if (state.singleColorImg) {
      state.source = state.grayMode ? state.singleGrayImg : state.singleColorImg;
      app.images.prepare(0, true);
      renderGrid();
    }
  }

  function updateMaskBarUI() {
    const m = getActiveMask(),
      nf = Math.max(1, state.frames.length || 1);
    $('maskBar').hidden = !m;
    if (m) {
      $('maskNameLabel').textContent = m.name;
      $('maskStart').max = nf;
      $('maskEnd').max = nf;
      $('maskStart').value = m.start + 1;
      $('maskEnd').value = m.end + 1;
    }
    app.controls.updateModeHeaders();
  }

  // Build the mask and frame cards, highlighting the frames covered by a mask.
  function renderGrid() {
    if (app.editorTimeline) {
      if (state.source) ensureDefaultMask(state.sourceW, state.sourceH, Math.max(1, state.frames.length));
      app.editorTimeline.renderTracks();
      return;
    }
    const grid = $('frameGrid');
    grid.replaceChildren();
    if (!state.source && !state.frames.length && !state.singleColorImg) return;
    const nf = Math.max(1, state.frames.length || 1);
    ensureDefaultMask(state.sourceW, state.sourceH, nf);
    const focusMask = getActiveMask();

    // 1. Mask cards (first item is Mask 1, plus any stacked masks)
    for (const m of state.masks) {
      const slot = document.createElement('div');
      slot.className = 'frameslot' + (focusMask?.id === m.id ? ' masked-focus' : '');
      const b = document.createElement('button');
      b.className = 'framecard maskcard' + (focusMask?.id === m.id ? ' active' : '');
      buildMaskThumb(m);
      const c = document.createElement('canvas');
      c.width = m.thumb.width;
      c.height = m.thumb.height;
      c.getContext('2d').drawImage(m.thumb, 0, 0);
      b.append(c);
      const label = document.createElement('small');
      const spanTxt =
        nf === 1
          ? 'Image'
          : m.start === 0 && m.end === nf - 1
            ? `All (1–${nf})`
            : `Frames ${m.start + 1}–${m.end + 1}`;
      label.textContent = `${m.name} · ${spanTxt}`;
      b.append(label);
      b.onclick = () => selectMask(m.id);
      slot.append(b);
      grid.append(slot);
    }

    // 2. + Add Mask quick card
    const addSlot = document.createElement('div');
    addSlot.className = 'addmaskslot';
    const addBtn = document.createElement('button');
    addBtn.className = 'addmaskbtn';
    addBtn.textContent = state.frames.length > 1 ? `+ Mask\n(from F${state.selected + 1})` : '+ Add Mask';
    addBtn.onclick = () => insertNewMask();
    addSlot.append(addBtn);
    grid.append(addSlot);

    // 3. Single-image card OR Timeline Frame cards (with white mask highlight behind covered frames!)
    if (!state.frames.length && state.singleColorImg) {
      const coveredFocus = focusMask ? true : false;
      const coveredAny = state.masks.length > 0;
      const slot = document.createElement('div');
      slot.className = 'frameslot' + (coveredFocus ? ' masked-focus' : coveredAny ? ' masked-other' : '');
      const b = document.createElement('button');
      b.className = 'framecard' + (!focusMask ? ' active' : '');
      const tw = Math.min(180, state.sourceW),
        th = Math.max(1, Math.round((tw * state.sourceH) / state.sourceW));
      const c = document.createElement('canvas');
      c.width = tw;
      c.height = th;
      const prevMask = state.activeMaskId;
      state.activeMaskId = null;
      drawSourceDisplay();
      c.getContext('2d').drawImage($('sourceCanvas'), 0, 0, tw, th);
      state.activeMaskId = prevMask;
      if (prevMask) drawSourceDisplay();
      b.append(c);
      const label = document.createElement('small');
      label.textContent = `Image · ${state.hasFit ? 'baked' : 'source'}`;
      b.append(label);
      b.onclick = () => {
        if (!state.baking && !state.extracting) {
          state.activeMaskId = null;
          updateMaskBarUI();
          app.images.prepare(0, true);
          renderGrid();
        }
      };
      slot.append(b);
      grid.append(slot);
      return;
    }

    state.frames.forEach((f, i) => {
      const inFocus = focusMask ? i >= focusMask.start && i <= focusMask.end : false;
      const inAny = state.masks.some((m) => i >= m.start && i <= m.end);
      const slot = document.createElement('div');
      // White background behind frames covered by mask!
      slot.className =
        'frameslot' + ((focusMask ? inFocus : inAny) ? ' masked-focus' : inAny ? ' masked-other' : '');
      const b = document.createElement('button');
      b.className = 'framecard' + (!focusMask && i === state.selected ? ' active' : '');
      b.dataset.frame = i;
      if (f.thumb) {
        const c = document.createElement('canvas');
        c.width = f.thumb.width;
        c.height = f.thumb.height;
        c.getContext('2d').drawImage(f.thumb, 0, 0);
        b.append(c);
      }
      const label = document.createElement('small');
      const maskCount = state.masks.filter((m) => i >= m.start && i <= m.end).length;
      label.textContent = `F${i + 1} · ${f.at.toFixed(1)}s · ${f.data ? 'baked' : 'pend'}${f.paint ? ' · ✎' : ''}${maskCount > 1 ? ` · ${maskCount}M` : ''}`;
      b.append(label);
      b.onclick = () => {
        if (!state.baking && !state.extracting) {
          state.activeMaskId = null;
          updateMaskBarUI();
          app.timeline.selectFrame(i);
          renderGrid();
        }
      };
      slot.append(b);
      grid.append(slot);
    });
  }

  function selectMask(id) {
    if (state.baking || state.extracting) return;
    if (app.editorTimeline) {
      state.clipPlaying = false;
      app.timeline.updateClipUI();
    }
    state.activeMaskId = id;
    updateMaskBarUI();
    drawSourceDisplay();
    renderGrid();
  }

  function toggleMaskVisibility(id) {
    const mask = state.masks.find((item) => item.id === id);
    if (!mask || state.baking || state.extracting) return;
    mask.visible = mask.visible === false;
    state.editRevision++;
    rebuildThumbnailsAndSource(mask.start, mask.end);
  }

  function setMaskRange(id, start, end) {
    const mask = state.masks.find((item) => item.id === id);
    if (!mask || state.baking || state.extracting || !Number.isFinite(start) || !Number.isFinite(end)) return;
    const last = Math.max(0, state.frames.length - 1);
    const nextStart = clamp(start, 0, last);
    const nextEnd = clamp(end, nextStart, last);
    const { start: oldStart, end: oldEnd } = mask;
    if (nextStart === oldStart && nextEnd === oldEnd) return;
    mask.start = nextStart;
    mask.end = nextEnd;
    state.editRevision++;
    updateMaskBarUI();
    rebuildThumbnailsAndSource(Math.min(oldStart, nextStart), Math.max(oldEnd, nextEnd));
  }

  function insertNewMask() {
    if (state.baking || state.extracting || (!state.source && !state.frames.length)) return;
    const nf = Math.max(1, state.frames.length || 1);
    const startIdx = state.frames.length ? clamp(state.selected, 0, nf - 1) : 0;
    const m = {
      id: maskSeq++,
      name: `Mask ${maskSeq - 1}`,
      start: startIdx,
      end: nf - 1,
      visible: true,
      canvas: createWhiteLayer(state.sourceW, state.sourceH),
    };
    state.masks.push(m);
    state.editRevision++;
    selectMask(m.id);
    app.controls.status(
      `Inserted ${m.name} covering frames ${m.start + 1}–${m.end + 1}. Paint black on the white canvas or adjust Start/End.`,
    );
  }

  // Brush and eraser coordinates are normalized to the source canvas.
  function canvasPoint(e) {
    const s = $('sourceCanvas'),
      r = s.getBoundingClientRect();
    if (!r.width || !r.height) return [0, 0];
    return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp((e.clientY - r.top) / r.height, 0, 1)];
  }

  function drawBrushCursor(e) {
    const ov = $('brushOverlay'),
      s = $('sourceCanvas');
    if (!e || state.baking || state.extracting || (!state.source && !getActiveMask())) {
      ov.getContext('2d').clearRect(0, 0, ov.width, ov.height);
      return;
    }
    if (ov.width !== s.width || ov.height !== s.height) {
      ov.width = s.width;
      ov.height = s.height;
    }
    const ctx = ov.getContext('2d');
    ctx.clearRect(0, 0, ov.width, ov.height);
    const [nx, ny] = canvasPoint(e);
    const radPx = brushRadius * (s.width / Math.max(1, state.sourceW));
    const x = nx * s.width,
      y = ny * s.height;
    const erasing = paintEraseNow || paintTool === 'erase';
    ctx.save();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = erasing ? '#8ed0bc' : '#ff6b6b';
    if (erasing) ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.arc(x, y, Math.max(2, radPx), 0, TAU);
    ctx.stroke();
    ctx.restore();
  }

  function applyStrokeSegment(p0, p1, erase) {
    const m = getActiveMask();
    const layer = m ? m.canvas : framePaintLayer(state.selected, true);
    if (!layer) return;
    const ctx = layer.getContext('2d');
    ctx.save();
    ctx.strokeStyle = erase ? '#ffffff' : '#000000';
    ctx.fillStyle = erase ? '#ffffff' : '#000000';
    ctx.lineWidth = brushRadius * 2;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const x0 = p0[0] * layer.width,
      y0 = p0[1] * layer.height,
      x1 = p1[0] * layer.width,
      y1 = p1[1] * layer.height;
    ctx.beginPath();
    ctx.moveTo(x0, y0);
    ctx.lineTo(x1, y1);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x1, y1, brushRadius, 0, TAU);
    ctx.fill();
    ctx.restore();
    state.editRevision++;
    if (m) {
      drawSourceDisplay();
    } else {
      // Fast live preview while painting directly on a frame
      app.images.prepare(state.selected, true);
    }
  }

  function finishStroke() {
    if (!isPainting) return;
    isPainting = false;
    paintEraseNow = false;
    lastPt = null;
    const m = getActiveMask();
    if (m) {
      buildMaskThumb(m);
      if (state.frames.length) rebuildThumbnailsAndSource(m.start, m.end);
      else {
        app.images.prepare(0, false);
        renderGrid();
        drawSourceDisplay();
      }
    } else {
      if (state.frames.length) {
        refreshFrameThumb(state.selected);
        app.images.prepare(state.selected, true);
        renderGrid();
      } else {
        app.images.prepare(0, true);
        renderGrid();
      }
    }
  }

  function bindMaskControls() {
    const srcScreen = $('sourceScreen');
    srcScreen.addEventListener('contextmenu', (e) => e.preventDefault());
    srcScreen.addEventListener('pointerdown', (e) => {
      if (state.baking || state.extracting || (!state.source && !getActiveMask())) return;
      if (getActiveMask()?.visible === false) return;
      if (!state.frames.length && !state.singleColorImg && !getActiveMask()) return;
      if (state.videoCrop || app.editorTimeline) {
        const bounds = $('sourceCanvas').getBoundingClientRect();
        if (
          e.clientX < bounds.left ||
          e.clientX > bounds.right ||
          e.clientY < bounds.top ||
          e.clientY > bounds.bottom
        )
          return;
      }
      app.editorTimeline?.beginFramePaint();
      srcScreen.setPointerCapture(e.pointerId);
      isPainting = true;
      paintEraseNow = e.button === 2 || e.altKey || paintTool === 'erase';
      lastPt = canvasPoint(e);
      applyStrokeSegment(lastPt, lastPt, paintEraseNow);
      drawBrushCursor(e);
    });
    srcScreen.addEventListener('pointermove', (e) => {
      drawBrushCursor(e);
      if (!isPainting) return;
      const pt = canvasPoint(e);
      applyStrokeSegment(lastPt || pt, pt, paintEraseNow);
      lastPt = pt;
    });
    srcScreen.addEventListener('pointerup', finishStroke);
    srcScreen.addEventListener('pointercancel', finishStroke);
    srcScreen.addEventListener('pointerleave', () => drawBrushCursor(null));
    $('toolBrush').onclick = () => {
      paintTool = 'brush';
      $('toolBrush').classList.add('active');
      $('toolErase').classList.remove('active');
    };
    $('toolErase').onclick = () => {
      paintTool = 'erase';
      $('toolErase').classList.add('active');
      $('toolBrush').classList.remove('active');
    };
    $('brushSize').oninput = (e) => {
      brushRadius = Number(e.target.value);
      $('brushSizeVal').textContent = brushRadius;
    };
    $('addMaskTop').onclick = () => insertNewMask();
    $('maskGhost').onchange = () => drawSourceDisplay();
    $('clearLayer').onclick = () => {
      if (state.baking || state.extracting) return;
      const m = getActiveMask();
      state.editRevision++;
      if (m) {
        fullLayers.delete(m.canvas);
        const ctx = m.canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, m.canvas.width, m.canvas.height);
        buildMaskThumb(m);
        if (state.frames.length) rebuildThumbnailsAndSource(m.start, m.end);
        else {
          app.images.prepare(0, false);
          renderGrid();
        }
        drawSourceDisplay();
        app.controls.status(`Cleared strokes on ${m.name}.`);
      } else {
        if (state.frames.length && state.frames[state.selected]) {
          state.frames[state.selected].paint = null;
          refreshFrameThumb(state.selected);
          app.images.prepare(state.selected, true);
          renderGrid();
        } else {
          state.singlePaintCanvas = null;
          app.images.prepare(0, true);
          renderGrid();
        }
        app.controls.status('Cleared painted strokes on current frame.');
      }
    };
    $('maskStart').onchange = () => {
      const m = getActiveMask();
      if (!m) return;
      const start = Math.round(Number($('maskStart').value)) - 1;
      setMaskRange(m.id, start, Math.max(start, m.end));
      updateMaskBarUI();
    };
    $('maskEnd').onchange = () => {
      const m = getActiveMask();
      if (!m) return;
      const end = Math.round(Number($('maskEnd').value)) - 1;
      setMaskRange(m.id, Math.min(m.start, end), end);
      updateMaskBarUI();
    };
    $('deleteMask').onclick = () => {
      const m = getActiveMask();
      if (!m || state.baking) return;
      const oldLo = m.start,
        oldHi = m.end;
      state.masks = state.masks.filter((x) => x.id !== m.id);
      state.activeMaskId = state.masks.length ? state.masks[state.masks.length - 1].id : null;
      state.editRevision++;
      updateMaskBarUI();
      if (state.frames.length) rebuildThumbnailsAndSource(oldLo, oldHi);
      else if (state.singleColorImg) {
        app.images.prepare(0, true);
        renderGrid();
      }
      drawSourceDisplay();
      app.controls.status(`Deleted ${m.name}. Rebake anytime to apply updated masks.`);
    };
  }

  app.masks = {
    getBrush: () => ({ tool: paintTool, radius: brushRadius }),
    restoreBrush({ tool, radius }) {
      paintTool = tool;
      brushRadius = radius;
      $('toolBrush').classList.toggle('active', tool === 'brush');
      $('toolErase').classList.toggle('active', tool === 'erase');
      $('brushSize').value = radius;
      $('brushSizeVal').textContent = radius;
    },
    getFullLayer: (layer) => fullLayers.get(layer),
    restoreFullLayer: (layer, original) => fullLayers.set(layer, original),
    restoreMaskSequence: () => {
      maskSeq = 1 + state.masks.reduce((max, mask) => Math.max(max, mask.id), 0);
    },
    bindMaskControls,
    selectMask,
    toggleMaskVisibility,
    setMaskRange,
    reframeLayer,
    ensureDefaultMask,
    getActiveMask,
    compositeMaskedSource,
    drawSourceDisplay,
    rebuildThumbnailsAndSource,
    updateMaskBarUI,
    renderGrid,
  };
})(SwarmBaker);
