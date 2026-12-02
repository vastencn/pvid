// Application startup and event wiring.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $ } = app.util;

  app.controls.initializeControls();
  app.masks.bindMaskControls();
  app.crop.bindControls();
  app.camera.bindControls();
  app.project?.bindControls();

  $('openImage').onclick = () => $('imageFile').click();

  $('imageFile').onchange = async (e) => {
    await app.images.loadImage(e.target.files[0]);
    e.target.value = '';
    app.controls.setSourceButtons();
  };

  $('sample').onclick = () => {
    app.images.sampleImage();
    app.controls.setSourceButtons();
  };

  $('import').onclick = () => $('swmFile').click();

  $('swmFile').onchange = async (e) => {
    try {
      if (e.target.files[0]) app.swm.decode(await e.target.files[0].arrayBuffer());
    } catch (err) {
      app.controls.status('Import failed: ' + err.message);
    }
    e.target.value = '';
  };

  $('export').onclick = () => {
    try {
      app.swm.download(
        new Blob([app.swm.exportBytes(false)], { type: 'application/octet-stream' }),
        'memory-color.swm',
      );
    } catch (e) {
      app.controls.status(e.message);
    }
  };

  $('exportGray').onclick = () => {
    try {
      app.swm.download(
        new Blob([app.swm.exportBytes(true)], { type: 'application/octet-stream' }),
        'memory-grayscale.swm',
      );
    } catch (e) {
      app.controls.status(e.message);
    }
  };

  $('grayModeToggle').onchange = async (e) => {
    state.grayMode = e.target.checked;
    await app.controls.applyGrayModeSwitch(!app.editorTimeline || !state.bakedSWM);
  };

  $('bake').onclick = () => app.timeline.bakeAll();

  $('refine').onclick = () => app.timeline.refineSelected();

  $('stop').onclick = () => {
    state.stop = true;
    app.controls.status('Stopping after current candidate…');
  };

  $('play').onclick = () => {
    state.playing = !state.playing;
    if (app.editorTimeline) app.editorTimeline.syncMotion();
    else $('play').textContent = state.playing ? 'Pause motion' : 'Play motion';
    state.lastClock = 0;
    state.dirty = true;
  };

  if ($('resetTime'))
    $('resetTime').onclick = () => {
      state.time = 0;
      state.dirty = true;
    };

  if ($('phase'))
    $('phase').oninput = (e) => {
      state.playing = false;
      $('play').textContent = 'Play motion';
      state.time = Number(e.target.value);
      state.dirty = true;
    };

  if ($('showCenters'))
    $('showCenters').onclick = () => {
      state.showCenters = !state.showCenters;
      $('showCenters').textContent = state.showCenters ? 'Hide blob centers' : 'Show blob centers';
      app.renderer.drawCenters();
    };

  $('savePNG').onclick = () => {
    app.renderer.redraw();
    $('view').toBlob((b) => app.swm.download(b, 'memory-preview.png'), 'image/png');
  };

  const drop = $('drop');

  drop.ondragover = (e) => {
    e.preventDefault();
    drop.classList.add('drag');
  };

  drop.ondragleave = () => drop.classList.remove('drag');

  window.addEventListener('resize', () => {
    state.dirty = true;
  });

  if (window.ResizeObserver)
    new ResizeObserver(() => {
      state.dirty = true;
    }).observe($('view').parentElement);

  $('openVideo').onclick = () => $('videoFile').click();

  $('videoFile').onchange = async (e) => {
    state.stop = false;
    await app.video.loadVideo(e.target.files[0]);
    e.target.value = '';
  };

  $('extract').onclick = () => {
    state.stop = false;
    app.video.loadVideo(state.videoFile);
  };

  $('extractGray').onclick = async () => {
    state.stop = false;
    if (await app.video.loadVideo(state.videoFile, true)) await app.timeline.bakeAll();
  };

  $('clipPlay').onclick = () => {
    if ($('clipPlay').disabled) return;
    if (app.editorTimeline) state.time = 0;
    if (state.clipPlaying) {
      state.clipPlaying = false;
    } else {
      if (state.clipPosition >= app.timeline.clipDuration()) state.clipPosition = 0;
      app.editorTimeline?.leavePaint();
      state.clipPlaying = true;
      state.lastClock = 0;
      app.timeline.applyTimeline();
    }
    app.timeline.updateClipUI();
  };

  $('clipReset').onclick = () => {
    app.editorTimeline?.leavePaint();
    state.activeMaskId = null;
    app.masks.updateMaskBarUI();
    app.timeline.selectFrame(0);
    app.masks.renderGrid();
  };

  $('clipSeek').oninput = (e) => {
    state.clipPlaying = false;
    if (app.editorTimeline) state.time = 0;
    state.clipPosition = Number(e.target.value);
    app.timeline.applyTimeline();
    app.timeline.updateClipUI();
  };

  $('drop').ondrop = async (e) => {
    e.preventDefault();
    $('drop').classList.remove('drag');
    if (state.baking || state.extracting) return;
    const f = e.dataTransfer.files[0];
    if (!f) return;
    if (f.type.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv)$/i.test(f.name)) {
      state.stop = false;
      await app.video.loadVideo(f);
    } else {
      await app.images.loadImage(f);
      app.controls.setSourceButtons();
    }
  };

  async function start() {
    try {
      let T = null;
      if (!new URLSearchParams(location.search).has('native')) {
        try {
          T = await Promise.race([
            import('https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js'),
            new Promise((_, reject) => setTimeout(() => reject(Error('CDN timeout')), 1800)),
          ]);
        } catch (e) {
          app.controls.log('Three.js unavailable; using standalone WebGL2.');
        }
      }
      state.backend = T
        ? new app.renderer.ThreeBackend($('view'), T)
        : new app.renderer.NativeBackend($('view'));
      $('backend').textContent = state.backend.backend;
      app.images.sampleImage();
      app.controls.setSourceButtons();
      requestAnimationFrame(app.renderer.tick);
      window.swmDemo = {
        get backend() {
          return state.backend.backend;
        },
        get grayMode() {
          return state.grayMode;
        },
        get masks() {
          return state.masks;
        },
        get config() {
          return { ...cfg };
        },
        get records() {
          return state.records.slice();
        },
        get error() {
          return state.fitError;
        },
        encode: app.swm.encode,
        decode: app.swm.decode,
        bake: app.optimizer.bake,
        setSource: app.images.setSource,
        score: app.optimizer.score,
        motionEvidence: app.motion.motionEvidence,
        validateTransitions: app.motion.validateTransitions,
        voronoiRelax: app.candidates.voronoiRelax,
        sortRecordsWithinTiers: app.candidates.sortRecordsWithinTiers,
        advectBlobAlongSamples: app.motion.advectBlobAlongSamples,
        blobSpan: app.stagger.blobSpan,
        get gl() {
          return state.backend.gl;
        },
        scheduled: app.stagger.scheduled,
        startOfTarget: app.stagger.startOfTarget,
        intervalPair: app.stagger.intervalPair,
        playbackRecords: app.stagger.playbackRecords,
        priority: app.priority,
        motionField: app.motionField,
        resetCamera: app.camera.reset,
        SWMPlayer,
        SWMContainer,
        spatiotemporal: app.spatiotemporal,
        runContaminationPasses: app.contamination.runContaminationPasses,
        holes: app.holes,
        project: app.project,
      };
      app.project?.syncButtons();
    } catch (e) {
      console.error(e);
      app.controls.status('Renderer failed: ' + e.message);
      $('backend').textContent = 'ERROR';
    }
  }

  start();
})(SwarmBaker);
