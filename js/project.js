// SWMP projects keep editable media and paint alongside the exact baked SWM.
'use strict';

((app) => {
  const state = app.state;
  const { $, clamp } = app.util;
  const magic = 'SWMP';
  const mime = 'application/octet-stream';

  function requireProject(condition, message) {
    if (!condition) throw Error('Invalid project: ' + message);
  }

  function png(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(Error('Could not save a project canvas'))),
        'image/png',
      );
    });
  }

  function isBusy() {
    return !state.backend || state.baking || state.extracting;
  }

  async function locked(action) {
    if (isBusy()) throw Error('Wait for the current operation to finish');
    app.controls.setBusy(true);
    $('stop').disabled = true;
    try {
      return await action();
    } finally {
      app.controls.setBusy(false);
    }
  }

  async function save() {
    return locked(async () => {
      const assets = [];
      const add = (value) => assets.push(value instanceof Blob ? value : new Blob([value])) - 1;
      const addCanvas = async (canvas) => (canvas ? add(await png(canvas)) : null);
      async function addLayer(canvas) {
        if (!canvas) return null;
        return { canvas: await addCanvas(canvas), full: await addCanvas(app.masks.getFullLayer(canvas)) };
      }

      const baked = state.bakedSWM ? add(state.bakedSWM) : null;
      const source = { width: state.sourceW, height: state.sourceH };
      if (state.videoFile) {
        Object.assign(source, {
          type: 'video',
          file: add(state.videoFile),
          name: state.videoFile.name,
          mime: state.videoFile.type,
          duration: state.videoDuration,
          crop: state.videoCrop,
          interval: state.clipInterval,
          motionSampleCount: state.motionExtractedCount,
          bakedGroups: state.bakedGroups,
          bakedMaxGroups: state.bakedMaxGroups,
          recordLayout: 6,
          frames: [],
        });
        for (const frame of state.frames) {
          const samples = [];
          for (const sample of frame.motionSamples || [])
            samples.push({ t: sample.t, color: await addCanvas(sample.imgColor || sample.img) });
          source.frames.push({
            at: frame.at,
            speedByte: frame.speedByte ?? state.playbackAsset?.frameSpeeds[source.frames.length] ?? 10,
            color: await addCanvas(frame.imgColor),
            paint: await addLayer(frame.paint),
            samples,
            error: frame.error ?? null,
            records: !state.bakedSWM && frame.data ? add(frame.data) : null,
            flags: !state.bakedSWM && frame.data && frame.flags ? add(frame.flags) : null,
          });
        }
      } else if (state.singleColorImg) {
        Object.assign(source, {
          type: 'image',
          color: await addCanvas(state.singleColorImg),
          paint: await addLayer(state.singlePaintCanvas),
          records: add(state.records),
        });
      } else if (baked !== null) source.type = 'swm';
      else throw Error('Load media before saving a project');

      const masks = [];
      for (const mask of state.masks) {
        const { id, name, start, end, visible } = mask;
        masks.push({ id, name, start, end, visible: visible !== false, layer: await addLayer(mask.canvas) });
      }

      const manifest = {
        version: 1,
        settings: { ...state.cfg },
        source,
        baked,
        masks,
        modifiers: state.priorityModifiers.map(({ start, end, weights }) => ({
          start,
          end,
          weights: add(Float32Array.from(weights)),
        })),
        view: {
          selected: state.selected,
          position: state.clipPosition,
          time: state.time,
          gray: state.grayMode,
          motion: state.playing,
          centers: state.showCenters,
          priority: state.showPriorityOverlay,
          motionFlow: state.showMotionOverlay,
          activeMask: state.activeMaskId,
          loop: $('loopClip').checked,
          ghost: $('maskGhost').checked,
          interval: $('interval').value,
          baseBlobs: state.budgetBaseBlobs,
          brush: app.masks.getBrush(),
          error: state.fitError,
        },
      };
      // Modifier arrays are also binary assets.
      manifest.lengths = assets.map((asset) => asset.size);
      const encoded = new TextEncoder().encode(JSON.stringify(manifest));
      const header = new Uint8Array(8);
      header.set(new TextEncoder().encode(magic));
      new DataView(header.buffer).setUint32(4, encoded.length, true);
      return new Blob([header, encoded, ...assets], { type: mime });
    });
  }

  function readSettings(values) {
    const settings = { ...state.defaults };
    for (const [key, fallback] of Object.entries(state.defaults)) {
      const value = values[key];
      if (value === undefined) continue;
      const control = state.inputs[key];
      requireProject(typeof value === typeof fallback, 'invalid setting ' + key);
      if (typeof value === 'number') {
        requireProject(Number.isFinite(value), 'invalid setting ' + key);
        if (key === 'playSpeed') requireProject(value >= 0.01 && value <= 100, 'playback speed');
        if (control?.type === 'number' || control?.type === 'range')
          requireProject(
            value >= Number(control.min) - 1e-5 && value <= Number(control.max) + 1e-5,
            'out-of-range setting ' + key,
          );
      }
      if (control?.tagName === 'SELECT')
        requireProject(
          [...control.options].some((option) => option.value === String(value)),
          'invalid option ' + key,
        );
      settings[key] = value;
    }
    // Older projects used zero passes to turn off both cleanup and reallocation.
    if (settings.contaminationPasses === 0 && values.postContamFill === undefined)
      settings.postContamFill = false;
    if (settings.contaminationPasses === 0 && values.contaminationCleanup === undefined)
      settings.contaminationCleanup = false;
    return settings;
  }

  async function restoreData(file) {
    const header = await file.slice(0, 8).arrayBuffer();
    requireProject(
      header.byteLength === 8 && new TextDecoder().decode(header.slice(0, 4)) === magic,
      'file header',
    );
    const size = new DataView(header).getUint32(4, true);
    requireProject(size > 0 && size <= 8 * 1024 * 1024 && size <= file.size - 8, 'manifest size');
    let manifest;
    try {
      manifest = JSON.parse(await file.slice(8, 8 + size).text());
    } catch {
      throw Error('Invalid project: manifest');
    }
    requireProject(manifest?.version === 1 && Array.isArray(manifest.lengths), 'unsupported version');
    const offsets = [8 + size];
    for (const length of manifest.lengths) {
      const next = offsets.at(-1) + length;
      requireProject(Number.isSafeInteger(length) && length >= 0 && next <= file.size, 'asset length');
      offsets.push(next);
    }
    requireProject(offsets.at(-1) === file.size, 'asset data length');

    function asset(index, type = mime) {
      requireProject(
        Number.isInteger(index) && index >= 0 && index < manifest.lengths.length,
        'asset reference',
      );
      return file.slice(offsets[index], offsets[index + 1], type);
    }

    async function canvas(index, width, height) {
      const bitmap = await createImageBitmap(asset(index, 'image/png'));
      try {
        requireProject(
          (!width || bitmap.width === width) && (!height || bitmap.height === height),
          'canvas dimensions',
        );
        const result = document.createElement('canvas');
        result.width = bitmap.width;
        result.height = bitmap.height;
        result.getContext('2d').drawImage(bitmap, 0, 0);
        return result;
      } finally {
        bitmap.close();
      }
    }

    async function records(index) {
      const buffer = await asset(index).arrayBuffer();
      requireProject(
        buffer.byteLength > 0 && buffer.byteLength % 16 === 0 && buffer.byteLength <= 16384,
        'blob records',
      );
      return new Uint32Array(buffer);
    }

    const { source, view } = manifest;
    requireProject(
      manifest.settings && view && source?.width > 0 && source.height > 0,
      'missing project settings or media',
    );
    requireProject(
      ['gray', 'motion', 'centers', 'priority', 'loop', 'ghost'].every(
        (key) => typeof view[key] === 'boolean',
      ) &&
        [view.selected, view.position, view.time, view.baseBlobs, view.brush?.radius].every(
          Number.isFinite,
        ) &&
        typeof view.interval === 'string' &&
        ['brush', 'erase'].includes(view.brush.tool) &&
        view.brush.radius >= 2 &&
        view.brush.radius <= 140 &&
        (view.error === null || Number.isFinite(view.error)),
      'preview settings',
    );

    const settings = readSettings(manifest.settings);
    const width = source.width,
      height = source.height;
    requireProject(Number.isInteger(width) && Number.isInteger(height), 'media dimensions');
    let baked = null,
      playback = null,
      unpackedFrames = null,
      bakeWarning = '';
    if (manifest.baked != null) {
      try {
        const bytes = new Uint8Array(await asset(manifest.baked).arrayBuffer());
        const decoded = app.swm.read(bytes);
        const matches = decoded.width === width && decoded.height === height;
        if (source.type === 'video') {
          requireProject(
            matches &&
              decoded.frames.length === source.frames?.length &&
              (decoded.frames.length === 1 || decoded.interval === source.interval),
            'baked SWM does not match the video',
          );
        } else if (source.type === 'image') {
          requireProject(matches && decoded.frames.length === 1, 'baked SWM does not match the image');
        }
        if (source.type === 'video') unpackedFrames = app.swm.unpackAssetFrames(decoded);
        baked = bytes;
        playback = decoded;
        if (manifest.settings.playSpeed === undefined) settings.playSpeed = decoded.config.playSpeed;
      } catch (error) {
        if (source.type === 'swm')
          throw Error('Could not open the baked SWM. This project has no editable source.');
        bakeWarning = error.message;
      }
    }
    const fullLayers = [];
    async function layer(description) {
      if (description === null) return null;
      requireProject(description && typeof description === 'object', 'paint layer');
      const visible = await canvas(description.canvas, width, height);
      if (description.full !== null) fullLayers.push([visible, await canvas(description.full)]);
      return visible;
    }

    const project = {
      source,
      view,
      settings,
      baked,
      playback,
      bakeWarning,
      fullLayers,
      masks: [],
      modifiers: [],
      frames: [],
    };
    if (source.type === 'video') {
      requireProject(
        source.frames?.length > 0 && source.frames.length <= 240 && Array.isArray(source.frames),
        'keyframe count',
      );
      requireProject(
        Number.isFinite(source.duration) &&
          source.duration > 0 &&
          Number.isInteger(source.interval) &&
          source.interval >= 50 &&
          source.interval <= 3600000,
        'video timing',
      );
      requireProject(
        Number.isInteger(source.motionSampleCount) &&
          source.motionSampleCount >= 0 &&
          source.motionSampleCount <= 32,
        'motion sample count',
      );
      requireProject(
        Number.isInteger(source.bakedGroups) &&
          Number.isInteger(source.bakedMaxGroups) &&
          source.bakedGroups >= 1 &&
          source.bakedMaxGroups >= source.bakedGroups &&
          source.bakedMaxGroups <= 31,
        'stagger settings',
      );
      if (source.crop)
        requireProject(
          ['x', 'y', 'width', 'height'].every((key) => Number.isInteger(source.crop[key])) &&
            source.crop.x >= 0 &&
            source.crop.y >= 0 &&
            source.crop.width > 0 &&
            source.crop.height > 0,
          'crop rectangle',
        );
      // Raw records from projects saved before SWM6 use an older layout.
      const restoreRecords = !bakeWarning && source.recordLayout === 6;
      project.video = new File([asset(source.file)], source.name || 'source-video', {
        type: source.mime || '',
      });
      for (const [index, item] of source.frames.entries()) {
        requireProject(
          item.at === (index * source.interval) / 1000 &&
            Array.isArray(item.samples) &&
            item.samples.length <= source.motionSampleCount,
          'frame timing',
        );
        const imgColor = await canvas(item.color, width, height);
        const imgGray = app.images.makeGrayCanvas(imgColor, width, height);
        const motionSamples = [];
        for (const sample of item.samples) {
          requireProject(sample.t > 0 && sample.t < 1, 'motion sample timing');
          const imgColor = await canvas(sample.color);
          const imgGray = app.images.makeGrayCanvas(imgColor, imgColor.width, imgColor.height);
          motionSamples.push({ t: sample.t, imgColor, imgGray, img: view.gray ? imgGray : imgColor });
        }
        const data =
          unpackedFrames?.[index].data ||
          (restoreRecords && item.records != null ? await records(item.records) : null);
        const flags =
          unpackedFrames?.[index].flags ||
          (restoreRecords && item.flags != null
            ? new Uint8Array(await asset(item.flags).arrayBuffer())
            : null);
        requireProject(!flags || (data && flags.length === data.length / 4), 'transition flags');
        project.frames.push({
          at: item.at,
          speedByte:
            Number.isInteger(item.speedByte) && item.speedByte >= 1 && item.speedByte <= 255
              ? item.speedByte
              : (playback?.frameSpeeds[index] ?? 10),
          imgColor,
          imgGray,
          img: view.gray ? imgGray : imgColor,
          motionSamples,
          paint: await layer(item.paint),
          data,
          flags,
          error: data ? item.error : null,
        });
      }
    } else if (source.type === 'image') {
      project.image = await canvas(source.color, width, height);
      project.paint = await layer(source.paint);
      if (!bakeWarning) project.records = await records(source.records);
    } else requireProject(source.type === 'swm' && playback, 'unsupported media');

    const last = Math.max(0, project.frames.length - 1);
    const validRange = ({ start, end }) =>
      Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start <= end && end <= last;
    requireProject(Array.isArray(manifest.masks) && Array.isArray(manifest.modifiers), 'layer lists');
    for (const mask of manifest.masks) {
      requireProject(
        Number.isSafeInteger(mask.id) &&
          mask.id > 0 &&
          typeof mask.name === 'string' &&
          validRange(mask) &&
          !project.masks.some((saved) => saved.id === mask.id),
        'mask metadata',
      );
      const image = await layer(mask.layer);
      requireProject(image, 'missing mask pixels');
      project.masks.push({
        id: mask.id,
        name: mask.name,
        start: mask.start,
        end: mask.end,
        visible: mask.visible !== false,
        canvas: image,
      });
    }
    for (const modifier of manifest.modifiers) {
      requireProject(validRange(modifier), 'priority modifier range');
      const buffer = await asset(modifier.weights).arrayBuffer();
      requireProject(buffer.byteLength % 4 === 0, 'priority modifier weights');
      project.modifiers.push({ start: modifier.start, end: modifier.end, weights: new Float32Array(buffer) });
    }
    return project;
  }

  function applyProject(project) {
    const { source, view, settings, baked, playback, masks, modifiers, frames } = project;
    if (source.type === 'swm') {
      app.swm.decode(baked.buffer, playback);
    } else {
      Object.assign(state.cfg, settings);
      state.grayMode = view.gray;
      if (source.type === 'image') {
        app.images.setSource(project.image, source.width, source.height);
        state.singlePaintCanvas = project.paint;
        if (project.records) state.records = project.records;
        state.hasFit = !!baked;
      } else {
        app.timeline.clearClip(true);
        state.singleColorImg = state.singleGrayImg = state.singlePaintCanvas = null;
        Object.assign(state, {
          videoFile: project.video,
          videoCrop: source.crop,
          videoDuration: source.duration,
          clipInterval: source.interval,
          motionExtractedCount: source.motionSampleCount,
          sourceW: source.width,
          sourceH: source.height,
          frames,
          source: frames[0].img,
          importedDims: null,
          bakedGroups: source.bakedGroups,
          bakedMaxGroups: source.bakedMaxGroups,
          playbackAsset: playback,
        });
        $('clipInfo').textContent =
          `${project.video.name} · ${source.duration.toFixed(2)} s · ${frames.length} keyframes`;
        app.crop.syncPreview();
      }
    }

    Object.assign(state.cfg, settings);
    Object.assign(state, {
      masks,
      priorityModifiers: modifiers,
      activeMaskId: masks.some((mask) => mask.id === view.activeMask) ? view.activeMask : null,
      grayMode: view.gray,
      playing: view.motion,
      showCenters: view.centers,
      showPriorityOverlay: view.priority,
      showMotionOverlay: view.motionFlow === true,
      budgetBaseBlobs: view.baseBlobs,
      fitError: view.error,
      clipPlaying: false,
      time: view.time,
      lastClock: 0,
    });
    app.swm.setBaked(baked, playback);
    state.editRevision++;
    for (const [layer, original] of project.fullLayers) app.masks.restoreFullLayer(layer, original);
    app.masks.restoreMaskSequence();
    app.masks.restoreBrush(view.brush);
    $('interval').value = view.interval;
    $('loopClip').checked = view.loop;
    $('maskGhost').checked = view.ghost;
    $('grayModeToggle').checked = view.gray;
    app.controls.syncInputs();
    app.controls.syncGrayInputs();
    app.editorTimeline.syncMotion();
    app.masks.updateMaskBarUI();

    if (state.frames.length) {
      const selected = clamp(view.selected, 0, state.frames.length - 1);
      state.selected = selected;
      app.masks.rebuildThumbnailsAndSource();
      app.timeline.selectFrame(selected, clamp(view.position, 0, app.timeline.clipDuration()));
      app.timeline.applyTimeline();
      state.time = view.time;
    } else {
      if (state.source) app.images.prepare(0, true);
      state.backend.upload(state.records);
    }
    state.fitError = project.bakeWarning ? null : view.error;
    state.dirty = true;
    app.controls.setSourceButtons();
    app.controls.metrics();
    app.masks.renderGrid();
    app.timeline.updateClipUI();
    $('progress').value = baked ? 1 : 0;
  }

  async function open(file) {
    return locked(async () => {
      const project = await restoreData(file);
      app.controls.togglePriorityModal(false);
      applyProject(project);
      const opened = `Opened ${file.name || 'project'}.`;
      if (project.bakeWarning) app.controls.log('Embedded bake skipped: ' + project.bakeWarning);
      app.controls.status(
        project.bakeWarning ? opened + ' Baked data skipped. Re-bake to restore playback.' : opened,
      );
    });
  }

  async function load(file) {
    if (isBusy()) throw Error('Wait for the current operation to finish');
    if (!file) throw Error('Choose a project or media file');
    if (/\.swmp$/i.test(file.name)) return open(file);
    if (/\.swm$/i.test(file.name)) {
      return locked(async () => app.swm.decode(await file.arrayBuffer()));
    }
    state.stop = false;
    const video = file.type.startsWith('video/') || /\.(mp4|webm|mov|m4v|ogv)$/i.test(file.name);
    const loaded = video ? await app.video.loadVideo(file) : await app.images.loadImage(file);
    if (!loaded) throw Error($('status').textContent);
  }

  async function loadProfileVideo(file, profile) {
    if (isBusy()) throw Error('Wait for the current operation to finish');
    const { sampling, view = {}, modifiers } = profile ?? {};
    const speeds = sampling?.speedBytes;
    requireProject(
      profile?.version === 1 &&
        profile.settings &&
        Array.isArray(modifiers) &&
        Array.isArray(speeds) &&
        speeds.length > 0 &&
        speeds.every((value) => Number.isInteger(value) && value >= 1 && value <= 255),
      'video style profile',
    );
    Object.assign(state.cfg, readSettings(profile.settings));
    state.stop = false;
    if (
      !(await app.video.loadVideo(file, !!view.gray, {
        interval: sampling.interval,
        crop: sampling.crop,
        fitSnapshotLimit: true,
      }))
    )
      throw Error($('status').textContent);

    const n = state.frames.length;
    const { w, h, bw, bh } = app.renderer.dimensions();
    const [width, height] = state.cfg.blurMode ? [bw, bh] : [w, h];
    const priority = [];
    for (const modifier of modifiers) {
      const { start, end, width: oldW, height: oldH, gzipBase64 } = modifier;
      requireProject(
        Number.isInteger(start) &&
          Number.isInteger(end) &&
          start >= 0 &&
          start <= end &&
          end < speeds.length &&
          Number.isInteger(oldW) &&
          Number.isInteger(oldH) &&
          oldW > 0 &&
          oldH > 0 &&
          oldW * oldH <= 1048576,
        'style priority map',
      );
      const first = Math.round((start * n) / speeds.length);
      const last = Math.round(((end + 1) * n) / speeds.length) - 1;
      if (first > last) continue;
      const compressed = Uint8Array.from(atob(gzipBase64), (character) => character.charCodeAt(0));
      const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'));
      const buffer = await new Response(stream).arrayBuffer();
      requireProject(buffer.byteLength === oldW * oldH * 4, 'style priority map size');
      const original = new Float32Array(buffer);
      const weights = new Float32Array(width * height);
      for (let y = 0; y < height; y++) {
        const row = Math.floor(((y + 0.5) * oldH) / height) * oldW;
        for (let x = 0; x < width; x++) {
          weights[y * width + x] = original[row + Math.floor(((x + 0.5) * oldW) / width)];
        }
      }
      priority.push({ start: first, end: last, weights });
    }
    state.frames.forEach((frame, i) => {
      frame.speedByte = speeds[Math.floor((i * speeds.length) / n)];
    });
    Object.assign(state, {
      masks: [],
      activeMaskId: null,
      priorityModifiers: priority,
      playing: view.motion ?? state.playing,
      showCenters: !!view.centers,
      showPriorityOverlay: !!view.priority,
      showMotionOverlay: !!view.motionFlow,
      budgetBaseBlobs: view.baseBlobs ?? state.cfg.count,
    });
    if (view.brush) app.masks.restoreBrush(view.brush);
    $('loopClip').checked = !!view.loop;
    $('maskGhost').checked = !!view.ghost;
    app.controls.syncInputs();
    app.editorTimeline.syncMotion();
    app.masks.updateMaskBarUI();
    app.masks.rebuildThumbnailsAndSource();
    app.timeline.selectFrame(0);
  }

  async function bake(multipliers) {
    if (isBusy() || !state.source) throw Error('No editable source is available to bake');
    if (multipliers && Object.values(multipliers).some((value) => value !== 1)) {
      const { cfg } = state;
      const scaled = (value, factor, minimum, maximum) => clamp(Math.round(value * factor), minimum, maximum);
      cfg.count = scaled(cfg.count, multipliers.blobs, 1, 1024);
      cfg.updateGroups = scaled(cfg.updateGroups, multipliers.minStagger, 3, 31);
      cfg.maxUpdateGroups = scaled(cfg.maxUpdateGroups, multipliers.maxStagger, cfg.updateGroups, 31);
      state.budgetBaseBlobs = scaled(state.budgetBaseBlobs, multipliers.blobs, 1, 1024);
      app.controls.syncInputs();
    }
    const previous = state.bakedSWM;
    await app.timeline.bakeAll();
    if (!state.bakedSWM || state.bakedSWM === previous) throw Error($('status').textContent);
  }

  function exportBake() {
    if (!state.bakedSWM) throw Error('Bake the project before exporting SWM');
    return new Blob([state.bakedSWM], { type: mime });
  }

  function syncButtons() {
    $('openProject').disabled = $('saveProject').disabled = isBusy();
    $('exportProjectSWM').disabled = isBusy() || !state.bakedSWM;
  }

  function bindControls() {
    const input = $('projectFile');
    const menu = $('projectMenu');
    $('openProject').onclick = () => {
      menu.open = false;
      input.click();
    };
    input.onchange = async () => {
      const file = input.files[0];
      input.value = '';
      if (!file) return;
      try {
        await open(file);
      } catch (error) {
        app.controls.status('Open project failed: ' + error.message);
      }
    };
    $('saveProject').onclick = async () => {
      menu.open = false;
      try {
        const blob = await save();
        const stem = state.videoFile?.name.replace(/\.[^.]+$/, '') || 'swarm-project';
        app.swm.download(blob, stem + '.swmp');
        app.controls.status('Project saved.');
      } catch (error) {
        app.controls.status('Save project failed: ' + error.message);
      }
    };
    $('exportProjectSWM').onclick = () => {
      menu.open = false;
      const stem = state.videoFile?.name.replace(/\.[^.]+$/, '') || 'swarm-project';
      app.swm.download(exportBake(), stem + '.swm');
      app.controls.status('Exported baked SWM.');
    };
    syncButtons();
  }

  app.project = { save, open, load, loadProfileVideo, bake, exportBake, bindControls, syncButtons };
})(SwarmBaker);
