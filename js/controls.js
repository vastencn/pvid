// Settings inputs, status, metrics, and busy-state controls.

'use strict';

((app) => {
  const state = app.state;

  const { cfg, inputs, defaults } = state;

  const { $, clamp } = app.util;
  const modalInputs = {};
  const stageInputs = {};
  let previewPending = false;
  let modalOpener;

  const priorityDefs = [
    ['priorityThreshold', 'Non-black threshold', 'number', 0, 64, 1],
    ['edgeBlur', 'Edge region blur (px)', 'number', 0, 24, 1],
    ['edgeWeight', 'Edge / detail boost', 'number', 0, 8, 0.1],
    ['complexityBias', 'Complexity boost', 'number', 0, 2, 0.05],
    ['lumaWeight', 'Brightness priority', 'number', 0, 4, 0.1],
    ['chromaWeight', 'Color chroma priority', 'number', 0, 4, 0.1],
    ['uniformTolerance', 'Low-priority size spread', 'number', 0, 2, 0.05],
    ['priorityOpacity', 'Heatmap opacity', 'number', 0.05, 1, 0.05],
  ];

  function controls(container, defs) {
    for (const [key, label, type, a, b, step] of defs) {
      const row = document.createElement('div');
      row.className = 'control';
      const l = document.createElement('label');
      l.textContent = label;
      l.htmlFor = 'c_' + key;
      let el;
      if (type === 'select') {
        el = document.createElement('select');
        for (const [v, t] of a) {
          const o = document.createElement('option');
          o.value = v;
          o.textContent = t;
          el.append(o);
        }
      } else {
        el = document.createElement('input');
        el.type = type;
        if (type === 'number') {
          el.min = a;
          el.max = b;
          el.step = step ?? 1;
        }
      }
      el.id = 'c_' + key;
      el.dataset.key = key;
      inputs[key] = el;
      row.append(l, el);
      $(container).append(row);
      el.addEventListener('change', () => {
        if (type === 'checkbox') cfg[key] = el.checked;
        else if (type === 'number') {
          const v = Number(el.value);
          cfg[key] = Number.isFinite(v) ? clamp(v, Number(el.min), Number(el.max)) : defaults[key];
          if (Number(el.step) === 1) cfg[key] = Math.round(cfg[key]);
          el.value = cfg[key];
        } else cfg[key] = typeof defaults[key] === 'number' ? Number(el.value) : el.value;
        onSetting(key);
      });
    }
  }

  function syncInputs() {
    for (const [k, e] of Object.entries(inputs)) {
      if (e.type === 'checkbox') e.checked = cfg[k];
      else e.value = cfg[k];
    }
    for (const [k, el] of Object.entries(stageInputs)) el.checked = !!cfg[k];
    for (const key of Object.keys(modalInputs)) syncModalInput(key);
    for (const key of ['depthSpread', 'depthWobble']) {
      const value = $(key + 'Val');
      if (value) value.textContent = cfg[key].toFixed(2);
    }
  }

  function syncModalInput(key) {
    const input = modalInputs[key];
    if (!input) return;
    input.range.value = cfg[key];
    input.value.textContent = cfg[key];
  }

  function syncGrayInputs() {
    for (const input of [inputs.saturation, inputs.chromaWeight, modalInputs.chromaWeight?.range]) {
      if (input) input.disabled = state.baking || state.grayMode;
    }
  }

  function log(s) {
    const el = $('log');
    el.textContent = (s + '\n' + el.textContent).slice(0, 4000);
  }

  function status(s) {
    $('status').textContent = s;
  }

  function updateModeHeaders() {
    const m = app.masks.getActiveMask();
    $('sourceTitle').textContent = m
      ? `Editing ${m.name} (White = keep, Black = mask out)`
      : (app.editorTimeline?.sourceTitle() ??
        `Source / prepared (${state.grayMode ? 'Grayscale 8-bit' : 'Color'})`);
    $('reconTitle').textContent =
      `${app.editorTimeline ? 'Particle video' : 'Reconstructed memory'} · ${state.grayMode ? 'grayscale bake' : 'color bake'}`;
    $('bytesLabel').textContent = state.grayMode ? 'Grayscale size (vs Color)' : 'Color size (vs Grayscale)';
    $('editTargetLabel').textContent = m
      ? `Editing: ${m.name} [${m.start + 1}–${m.end + 1}]`
      : state.frames.length
        ? `Editing: Frame ${state.selected + 1}`
        : 'Editing: Image paint';
  }

  function computeIsoByteTarget() {
    const nf = state.frames.length > 1 ? state.frames.length : 18;
    const lo = clamp(cfg.updateGroups, 3, 31),
      hi = clamp(Math.max(lo, cfg.maxUpdateGroups), lo, 31);
    const baseStored = app.stagger.storedCount(state.budgetBaseBlobs, nf, 3, 3, false);
    let low = 1,
      high = 1024,
      best = state.budgetBaseBlobs;
    while (low <= high) {
      const mid = (low + high) >> 1;
      if (app.stagger.storedCount(mid, nf, lo, hi, false) <= baseStored) {
        best = mid;
        low = mid + 1;
      } else high = mid - 1;
    }
    return {
      nf,
      lo,
      hi,
      baseStored,
      best,
      curStored: app.stagger.storedCount(cfg.count, nf, lo, hi, false),
      ref3Stored: app.stagger.storedCount(cfg.count, nf, 3, 3, false),
    };
  }

  function updateStaggerBox() {
    const { nf, lo, hi, best, curStored, ref3Stored } = computeIsoByteTarget();
    let avgSpan = 0;
    for (let i = 0; i < cfg.count; i++) avgSpan += app.stagger.blobSpan(i, cfg.count, lo, hi, nf);
    avgSpan /= Math.max(1, cfg.count);
    const savedPct = ref3Stored > 0 ? Math.round((1 - curStored / ref3Stored) * 100) : 0;
    const estBytes = 96 + (state.grayMode ? 6 : 7) * curStored;
    const scopeLabel = state.frames.length > 1 ? `${nf} frames` : `est. ${nf}f clip`;
    $('staggerInfo').innerHTML =
      `<b>Span:</b> ${lo === hi ? `${lo}f uniform` : `${lo}→${hi}f spatiotemporal`} (avg ${avgSpan.toFixed(1)}f) · <b>${scopeLabel}:</b> ${curStored.toLocaleString()} recs (${savedPct >= 0 ? `-${savedPct}%` : `+${-savedPct}%`} vs 3f · ${(estBytes / 1024).toFixed(1)} KB)`;
    const btn = $('matchBudgetBtn');
    btn.textContent = `Same bytes as ${state.budgetBaseBlobs}@3f → Use ${best} blobs`;
    btn.disabled = state.baking || state.extracting || best === cfg.count;
  }

  function metrics() {
    updateModeHeaders();
    updateStaggerBox();
    const n = state.records.length / 4,
      nf = state.frames.length || 1;
    const gMin = state.frames.length ? state.bakedGroups : 1,
      gMax = state.frames.length ? state.bakedMaxGroups : 1;
    const stored = app.stagger.storedCount(n, nf, gMin, gMax, false);
    const colB = (96 + 7 * stored).toLocaleString(),
      grayB = (96 + 6 * stored).toLocaleString();
    $('bytes').textContent = state.grayMode ? `${grayB} B (${colB} B)` : `${colB} B / ${grayB} B`;
    let active = 0;
    for (let k = 0; k < state.records.length; k += 4)
      if (state.records[k + 2] && state.records[k + 3]) active++;
    $('blobMetric').textContent = active + ' / ' + n;
    $('pointMetric').textContent = (active * (1 + cfg.inner + cfg.outer)).toLocaleString();
    $('errorMetric').textContent =
      state.fitError == null ? '—' : (Math.sqrt(state.fitError) * 100).toFixed(1) + '%';
    $('evalCount').textContent = state.evaluations.toLocaleString() + ' evaluations';
    const d = app.renderer.previewDimensions();
    $('renderDim').textContent = `${d.w} × ${d.h} native · ${state.grayMode ? 'gray8' : 'rgb565'}`;
    $('sourceDim').textContent = state.source ? state.sourceW + ' × ' + state.sourceH : 'No source';
    let max = 0;
    for (let i = 0; i < state.records.length; i += 4)
      max = Math.max(
        max,
        (state.records[i + 2] / 255) *
          cfg.maxRadius *
          Math.min(d.w, d.h) *
          2 *
          Math.max(cfg.core, cfg.innerSize, cfg.outerSize) *
          (1 + cfg.pulse * 0.28),
      );
    $('warning').textContent =
      state.backend && max > state.backend.range[1]
        ? `Point diameter exceeds GPU limit (${state.backend.range[1]} px); larger dots will be clamped.`
        : cfg.count !== n
          ? `Blob count changed; bake to apply ${cfg.count} blobs.`
          : state.backend?.depthBits &&
              n * (1 + cfg.inner + cfg.outer) > Math.floor(0.9 * 2 ** state.backend.depthBits)
            ? `Depth buffer has ${state.backend.depthBits} bits; some adjacent priorities may quantize to the same depth.`
            : '';
  }

  async function applyGrayModeSwitch(rebakeNow = true) {
    if (state.baking || state.extracting) return;
    $('grayModeToggle').checked = state.grayMode;
    syncGrayInputs();
    state.editRevision++;
    app.masks.rebuildThumbnailsAndSource(0, Math.max(0, state.frames.length - 1));
    state.dirty = true;
    metrics();
    if (rebakeNow && (state.source || state.frames.length)) {
      log(
        `Switched to ${state.grayMode ? 'Grayscale (1-channel 8-bit luma)' : 'Color (3-channel RGB565)'} — rebaking with masks preserved…`,
      );
      await app.timeline.bakeAll();
    }
  }

  function onSetting(k) {
    if (state.baking) return;
    syncModalInput(k);
    if (stageInputs[k]) stageInputs[k].checked = !!cfg[k];
    if (k === 'contaminationCleanup' && cfg.contaminationCleanup && cfg.contaminationPasses === 0) {
      cfg.contaminationPasses = 1;
      if (inputs.contaminationPasses) inputs.contaminationPasses.value = 1;
    } else if (k === 'contaminationPasses') {
      cfg.contaminationCleanup = cfg.contaminationPasses > 0;
      if (inputs.contaminationCleanup) inputs.contaminationCleanup.checked = cfg.contaminationCleanup;
      if (stageInputs.contaminationCleanup)
        stageInputs.contaminationCleanup.checked = cfg.contaminationCleanup;
    }
    if (k === 'count') state.budgetBaseBlobs = cfg.count;
    if (k === 'updateGroups' && cfg.maxUpdateGroups < cfg.updateGroups) {
      cfg.maxUpdateGroups = cfg.updateGroups;
      inputs.maxUpdateGroups.value = cfg.maxUpdateGroups;
    }
    if (k === 'maxUpdateGroups' && cfg.maxUpdateGroups < cfg.updateGroups) {
      cfg.updateGroups = cfg.maxUpdateGroups;
      inputs.updateGroups.value = cfg.updateGroups;
    }
    if ((k === 'updateGroups' || k === 'maxUpdateGroups') && state.frames.length)
      status(
        `Stagger range set to ${cfg.updateGroups}–${cfg.maxUpdateGroups} steps. Rebake all frames to apply.`,
      );
    if (
      k === 'motionSampleCount' &&
      state.videoFile &&
      state.motionExtractedCount !== cfg.motionSampleCount
    ) {
      if (state.videoStream) void app.video.resliceFromStream(state.clipInterval);
      else status('Next bake will update the motion samples and keep your masks.');
      return;
    }
    if (k === 'flowRes' || k === 'flowFrameStep') {
      if (state.videoStream) void app.video.recomputeMotionField();
      else if (state.showMotionOverlay) app.masks.drawSourceDisplay();
      return;
    }
    if (k === 'flowArrowStep') {
      if (state.showMotionOverlay) app.masks.drawSourceDisplay();
      return;
    }
    if (state.frames.length && state.previewPair) app.timeline.selectFrame(state.selected);
    if (['renderW', 'blurScale'].includes(k)) state.importedDims = null;
    if (
      [
        'sourceBlur',
        'saturation',
        'contrast',
        'blackCutoff',
        'renderW',
        'blurScale',
        'blurMode',
        'priorityThreshold',
        'edgeBlur',
        'edgeWeight',
        'complexityBias',
        'lumaWeight',
        'chromaWeight',
      ].includes(k)
    ) {
      state.editRevision++;
      app.masks.rebuildThumbnailsAndSource(0, Math.max(0, state.frames.length - 1));
    } else if (k === 'priorityOpacity' && state.showPriorityOverlay) {
      app.masks.drawSourceDisplay();
    }
    state.fitError = null;
    state.dirty = true;
    metrics();
  }

  function setBusy(v) {
    state.baking = v;
    app.project?.syncButtons();
    for (const e of Object.values(inputs)) e.disabled = v;
    for (const el of Object.values(stageInputs)) el.disabled = v;
    for (const { range } of Object.values(modalInputs)) range.disabled = v;
    syncGrayInputs();
    for (const k of [
      'openImage',
      'openVideo',
      'extract',
      'extractGray',
      'interval',
      'sample',
      'import',
      'export',
      'exportGray',
      'bake',
      'refine',
      'savePNG',
      'clipPlay',
      'clipReset',
      'clipSeek',
      'grayModeToggle',
      'matchBudgetBtn',
      'toolBrush',
      'toolErase',
      'brushSize',
      'clearLayer',
      'addMaskTop',
      'maskStart',
      'maskEnd',
      'deleteMask',
    ])
      $(k).disabled = v;
    $('extract').disabled = v || !state.videoFile;
    $('extractGray').disabled = v || !state.videoFile;
    $('cropVideo').disabled = v || !state.videoFile;
    $('stop').disabled = !v;
    $('refine').disabled = v || !state.source;
    $('bake').disabled = v || !state.source;
    if (!v) {
      app.timeline.updateClipUI();
      updateStaggerBox();
    } else app.editorTimeline?.syncTransport();
  }

  function togglePriorityModal(open = !state.priorityModalOpen, opener) {
    const modal = $('priorityModal');
    if (!modal || (open && (state.baking || state.extracting || !state.source))) return;
    if (open === state.priorityModalOpen) return;
    state.priorityModalOpen = open;
    modal.hidden = !open;
    if (open) {
      modalOpener = opener;
      state.clipPlaying = false;
      state.showPriorityOverlay = true;
      app.timeline.updateClipUI();
      app.images.prepare(state.selected, true);
      modalInputs.priorityThreshold.range.focus();
    } else if (modalOpener?.isConnected) modalOpener.focus();
    app.editorTimeline.renderTracks();
  }

  function initializePriorityControls() {
    const grid = $('priorityModalControls');
    if (!grid) {
      controls(
        'optControls',
        priorityDefs.filter(([key]) => ['edgeWeight', 'complexityBias', 'uniformTolerance'].includes(key)),
      );
      return;
    }
    controls('priorityControls', priorityDefs);
    for (const [key, label, , min, max, step] of priorityDefs) {
      const row = document.createElement('label');
      row.className = 'priority-slider-row';
      const title = document.createElement('span');
      title.textContent = label;
      const range = document.createElement('input');
      range.type = 'range';
      range.min = min;
      range.max = max;
      range.step = step;
      range.dataset.priority = key;
      const value = document.createElement('output');
      modalInputs[key] = { range, value };
      range.oninput = () => {
        if (state.baking || state.extracting) return;
        cfg[key] = range.valueAsNumber;
        inputs[key].value = cfg[key];
        syncModalInput(key);
        if (key !== 'priorityOpacity') {
          if (previewPending) return;
          previewPending = true;
          requestAnimationFrame(() => {
            previewPending = false;
            if (state.source && !state.baking && !state.extracting) app.images.prepare(state.selected, true);
          });
        } else if (state.source) app.masks.drawSourceDisplay();
      };
      range.onchange = () => {
        if (state.baking || state.extracting) return;
        state.fitError = null;
        state.dirty = true;
        metrics();
      };
      row.append(title, range, value);
      grid.append(row);
    }
    $('closePriorityModal').onclick = () => togglePriorityModal(false);
    $('priorityModal').onkeydown = (event) => {
      if (event.key === 'Escape') togglePriorityModal(false);
    };
  }

  function setSourceButtons() {
    if (!state.baking) {
      $('bake').disabled = !state.source;
      $('refine').disabled = !state.source;
    }
  }

  function initializeControls() {
    controls('fitControls', [
      ['count', 'Maximum blobs', 'number', 1, 1024, 1],
      ['updateGroups', 'Min stagger steps (detail)', 'number', 3, 31, 1],
      ['maxUpdateGroups', 'Max stagger steps (large)', 'number', 3, 31, 1],
      [
        'radiusPolicy',
        'Radius policy',
        'select',
        [
          ['uniform', 'Uniform circular'],
          ['circle', 'Adaptive circular'],
        ],
      ],
      ['fitMin', 'Minimum radius (short side)', 'number', 0.004, 1, 0.005],
      ['fitMax', 'Maximum radius (short side)', 'number', 0.004, 1, 0.005],
      [
        'init',
        'Initial placement',
        'select',
        [
          ['residual', 'Residual guided'],
          ['importance', 'Importance map'],
          ['uniform', 'Uniform grid'],
        ],
      ],
    ]);
    controls('swarmControls', [
      ['inner', 'Inner dots / blob', 'number', 0, 128, 1],
      ['outer', 'Outer dots / blob', 'number', 0, 256, 1],
      ['core', 'Core diameter ratio', 'number', 0, 2, 0.02],
      ['innerSize', 'Inner diameter ratio', 'number', 0, 1, 0.01],
      ['outerSize', 'Outer diameter ratio', 'number', 0, 1, 0.005],
      ['innerRad', 'Inner distribution radius', 'number', 0, 2, 0.02],
      ['outerRad', 'Outer distribution radius', 'number', 0, 3, 0.02],
      ['spread', 'Swarm radius multiplier', 'number', 0, 3, 0.05],
      [
        'shape',
        'Dot shape',
        'select',
        [
          [0, 'Square'],
          [1, 'Circle'],
        ],
      ],
      ['seed', 'Global seed', 'number', 0, 4294967295, 1],
    ]);
    controls('motionControls', [
      [
        'motion',
        'Motion mode',
        'select',
        [
          [0, 'Stable shimmer'],
          [1, 'Galactic spiral'],
          [2, 'Breathing / pulse'],
          [3, 'Turbulent drift'],
        ],
      ],
      ['speed', 'Motion speed', 'number', 0, 10, 0.05],
      ['amp', 'Motion amplitude', 'number', 0, 1, 0.01],
      ['pulse', 'Pulse intensity', 'number', 0, 1, 0.01],
      ['turns', 'Spiral turns', 'number', 0, 8, 0.1],
      ['arms', 'Spiral arms', 'number', 1, 12, 1],
    ]);
    controls('flowControls', [
      ['flowRes', 'Motion field long side (px)', 'number', 128, 640, 1],
      ['flowFrameStep', 'Motion time step (frames)', 'number', 1, 8, 1],
      ['flowArrowStep', 'Overlay arrow spacing (px)', 'number', 8, 64, 1],
    ]);
    controls('renderControls', [
      ['renderW', 'Baker analysis width (px)', 'number', 16, 512, 1],
      ['maxRadius', 'Encoded max radius', 'number', 0.01, 2, 0.01],
      ['previewFPS', 'Preview FPS', 'number', 1, 60, 1],
    ]);
    controls('sourceControls', [
      ['blackCutoff', 'Black cutoff (0–255)', 'number', 0, 64, 1],
      ['sourceBlur', 'Source pre-blur (px)', 'number', 0, 20, 0.5],
      ['saturation', 'Saturation', 'number', 0, 2, 0.05],
      ['contrast', 'Contrast', 'number', 0, 2, 0.05],
    ]);
    initializePriorityControls();
    controls('optControls', [
      ['spatioTemporalSweep', '3D spatiotemporal pre-sweep', 'checkbox'],
      ['multiPass', '3-pass spatiotemporal coarse→fine', 'checkbox'],
      ['voronoiPasses', 'Voronoi Lloyd passes (0 = off)', 'number', 0, 20, 1],
      ['zSort', 'Tier-locked Z-sort large→small', 'checkbox'],
      ['flowTrack', 'Scale+flow advect moving blobs', 'checkbox'],
      ['reclaimOccluded', 'Reclaim occluded blobs', 'checkbox'],
      ['initTrials', 'Candidates / new blob', 'number', 1, 12, 1],
      ['iterations', 'Refinement passes', 'number', 0, 50, 1],
      ['mutation', 'Mutation scale', 'number', 0.05, 2, 0.05],
      ['relocate', 'Relocation probability', 'number', 0, 1, 0.01],
      ['phaseSamples', 'Animation phases / score', 'number', 1, 4, 1],
      ['temporal', 'Temporal coherence', 'number', 0, 2, 0.01],
      ['motionSensitivity', 'Motion-path sensitivity (0 = off)', 'number', 0, 1, 0.05],
      ['maxTravel', 'Base max travel (% diag / 3f)', 'number', 0, 100, 1],
      ['motionSampleCount', 'Intermediate video frames / interval', 'number', 0, 32, 1],
      ['contaminationCleanup', 'Contamination cleanup pass', 'checkbox'],
      ['postContamFill', 'Post-contamination fill-in', 'checkbox'],
      ['contaminationPasses', 'Contamination cleanup passes', 'number', 0, 5, 1],
      ['contaminationThreshold', 'Vicinity contamination cutoff', 'number', 0.1, 0.85, 0.02],
      ['makeHoles', 'Make holes (clean black areas)', 'checkbox'],
      ['holeTolerance', 'Make holes bleed tolerance', 'number', 0, 1, 0.05],
    ]);
    const stageBox = $('postStageToggles');
    if (stageBox) {
      for (const [key, label] of [
        ['spatioTemporalSweep', '3D spatiotemporal pre-sweep'],
        ['flowTrack', 'Flow tracking'],
        ['reclaimOccluded', 'Occluded reclaim'],
        ['contaminationCleanup', 'Contamination cleanup'],
        ['postContamFill', 'Post-contamination fill-in'],
        ['makeHoles', 'Make holes (black areas)'],
      ]) {
        const row = document.createElement('label');
        row.className = 'post-stage-item';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.dataset.stage = key;
        cb.onchange = () => {
          if (state.baking || state.extracting) return;
          cfg[key] = cb.checked;
          if (inputs[key]) inputs[key].checked = cb.checked;
          onSetting(key);
        };
        stageInputs[key] = cb;
        const txt = document.createElement('span');
        txt.textContent = label;
        row.append(cb, txt);
        stageBox.append(row);
      }
    }
    const depth = $('depthSpreadSlider');
    if (depth) {
      const wobble = $('depthWobbleSlider');
      const fov = $('camFovInput');
      const frustum = $('showFrustumToggle');
      Object.assign(inputs, { fov, showFrustum: frustum });
      for (const [key, slider] of [
        ['depthSpread', depth],
        ['depthWobble', wobble],
      ]) {
        inputs[key] = slider;
        const value = $(key + 'Val');
        slider.oninput = () => {
          cfg[key] = slider.valueAsNumber;
          value.textContent = cfg[key].toFixed(2);
          state.dirty = true;
        };
      }
      fov.onchange = () => {
        const value = fov.valueAsNumber;
        cfg.fov = Number.isFinite(value)
          ? clamp(Math.round(value), Number(fov.min), Number(fov.max))
          : defaults.fov;
        fov.value = cfg.fov;
        state.dirty = true;
      };
      frustum.onchange = () => {
        cfg.showFrustum = frustum.checked;
        state.dirty = true;
      };
    }
    syncInputs();
    $('matchBudgetBtn').onclick = () => {
      if (state.baking || state.extracting) return;
      const { best } = computeIsoByteTarget();
      cfg.count = best;
      inputs.count.value = best;
      state.fitError = null;
      state.dirty = true;
      metrics();
      status(
        `Scaled Maximum blobs to ${best} to match ${state.budgetBaseBlobs}-blob 3-step byte size. Click Bake to optimize.`,
      );
    };
  }

  app.controls = {
    initializeControls,
    syncInputs,
    syncGrayInputs,
    log,
    status,
    updateModeHeaders,
    metrics,
    applyGrayModeSwitch,
    setBusy,
    setSourceButtons,
    togglePriorityModal,
  };
})(SwarmBaker);
