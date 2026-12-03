// Video decoding and snapshot extraction.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $, clamp, yieldUI } = app.util;

  function eventOnce(el, name, trigger) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(Error('Timed out waiting for ' + name)), 15000);
      const cancellation = setInterval(() => {
        if (state.stop) finish(Error('Cancelled'));
      }, 100);
      function finish(err) {
        clearTimeout(timer);
        clearInterval(cancellation);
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

  function frameSize(region, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(region.width, region.height));
    return {
      width: Math.max(1, Math.round(region.width * scale)),
      height: Math.max(1, Math.round(region.height * scale)),
    };
  }

  function captureFrame(video, region, { width, height }) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas
      .getContext('2d')
      .drawImage(video, region.x, region.y, region.width, region.height, 0, 0, width, height);
    return canvas;
  }

  const maxStreamBytes = 256 * 1024 * 1024;

  function updateLoader(stage, fraction, detail) {
    $('progress').value = (stage + fraction) / 4;
    const dialog = $('videoLoaderModal');
    if (!dialog) {
      app.controls.status(detail);
      return;
    }
    if (!dialog.open) {
      const cancel = () => {
        state.stop = true;
        $('loaderDetail').textContent = 'Cancelling…';
      };
      $('loaderCancelBtn').onclick = cancel;
      dialog.oncancel = (event) => {
        event.preventDefault();
        cancel();
      };
      dialog.showModal();
    }
    $('loaderProgress').value = fraction;
    $('loaderDetail').textContent = detail;
    for (const [i, step] of Array.from($('loaderSteps').children).entries()) {
      step.classList.toggle('is-done', i < stage);
      if (i === stage) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    }
  }

  function checkCancelled() {
    if (state.stop) throw Error('Cancelled');
  }

  async function runVideoTask(title, work) {
    state.stop = false;
    state.extracting = true;
    state.clipPlaying = false;
    app.controls.setBusy(true);
    const heading = $('loaderTitle');
    if (heading) heading.textContent = title;
    try {
      await work();
      return true;
    } catch (error) {
      app.controls.status(state.stop ? 'Video operation cancelled.' : title + ' failed. ' + error.message);
      return false;
    } finally {
      $('videoLoaderModal')?.close();
      state.extracting = false;
      state.stop = false;
      app.controls.setBusy(false);
      app.controls.setSourceButtons();
    }
  }

  function currentVideoFrame(video) {
    try {
      return typeof VideoFrame === 'function' ? new VideoFrame(video) : null;
    } catch {
      return null;
    }
  }

  function decodeStream(video, region, size) {
    if (!video.requestVideoFrameCallback)
      throw Error('This browser cannot read video frame timestamps. Open the editor in a current browser.');
    const frames = [];
    const pending = new Set();
    let bytes = 0;
    let encodedError;
    let callback;
    let lastProgress = performance.now();
    let previousTime = video.currentTime;
    let finished = false;
    let lastReport = 0;
    let lastPresented = 0;
    let missed = 0;

    // Slow presentation to give the decoder and frame callback time to deliver distinct frames.
    video.playbackRate = 0.5;
    return new Promise((resolve, reject) => {
      function finish(error) {
        if (finished) return;
        finished = true;
        clearInterval(watchdog);
        if (callback !== undefined) video.cancelVideoFrameCallback(callback);
        video.removeEventListener('ended', onEnded);
        video.removeEventListener('error', onError);
        video.pause();
        if (error) reject(error);
        else
          resolve({
            frames,
            missed: Math.max(missed, video.getVideoPlaybackQuality?.().droppedVideoFrames ?? 0),
          });
      }

      const watchdog = setInterval(() => {
        if (state.stop) return finish(Error('Cancelled'));
        if (encodedError) return finish(encodedError);
        if (video.currentTime > previousTime) {
          previousTime = video.currentTime;
          lastProgress = performance.now();
        } else if (performance.now() - lastProgress > 15000) {
          finish(Error('Timed out decoding video frames. Keep the editor tab visible during import.'));
        }
      }, 100);

      function capture(mediaTime, source = video) {
        if (!Number.isFinite(mediaTime) || mediaTime <= (frames.at(-1)?.at ?? -Infinity)) return;
        const frame = { at: mediaTime };
        frames.push(frame);
        // Keep a lossless compressed copy and release the canvas after encoding.
        const canvas = captureFrame(source, region, size);
        const encoded = new Promise((done) => canvas.toBlob(done, 'image/png'))
          .then((blob) => {
            canvas.width = canvas.height = 0;
            if (!blob) encodedError = Error('Could not cache a video frame');
            else {
              frame.image = blob;
              bytes += blob.size;
              if (bytes > maxStreamBytes)
                encodedError = Error('The decoded frame cache exceeds 256 MiB. Import a shorter clip.');
            }
          })
          .catch((error) => {
            encodedError = error;
          })
          .finally(() => pending.delete(encoded));
        pending.add(encoded);
      }

      function captureCurrentFrame(fallbackTime) {
        const decoded = currentVideoFrame(video);
        try {
          capture(decoded ? decoded.timestamp / 1e6 : fallbackTime, decoded || video);
        } finally {
          decoded?.close();
        }
      }

      async function onEnded() {
        try {
          captureCurrentFrame();
          await Promise.all(pending);
          finish(encodedError || (!frames.length && Error('No video frames were delivered')));
        } catch (error) {
          finish(error);
        }
      }

      function onError() {
        finish(Error(video.error?.message || 'Video decoding failed'));
      }

      function onFrame(now, { mediaTime, presentedFrames }) {
        try {
          checkCancelled();
          lastProgress = now;
          if (lastPresented) missed += Math.max(0, presentedFrames - lastPresented - 1);
          lastPresented = presentedFrames;
          captureCurrentFrame(mediaTime);
          if (now - lastReport >= 100) {
            lastReport = now;
            updateLoader(
              1,
              clamp(mediaTime / video.duration, 0, 1),
              'Decoded ' +
                frames.length +
                ' frames · ' +
                mediaTime.toFixed(2) +
                ' / ' +
                video.duration.toFixed(2) +
                ' s',
            );
          }
          if (pending.size < 8) {
            callback = video.requestVideoFrameCallback(onFrame);
            return;
          }
          video.pause();
          Promise.all(pending).then(() => {
            if (finished) return;
            if (encodedError) finish(encodedError);
            else {
              lastProgress = performance.now();
              callback = video.requestVideoFrameCallback(onFrame);
              video.play().catch(finish);
            }
          });
        } catch (error) {
          finish(error);
        }
      }

      video.addEventListener('ended', onEnded);
      video.addEventListener('error', onError);
      try {
        captureCurrentFrame();
        callback = video.requestVideoFrameCallback(onFrame);
        video.play().catch(finish);
      } catch (error) {
        finish(error);
      }
    });
  }

  const maxSnapshots = 240;

  function frameCount(duration, interval) {
    const count = Math.max(1, Math.ceil((duration * 1000) / interval - 1e-7));
    if (count > maxSnapshots) throw Error('More than 240 snapshots. Increase the interval.');
    return count;
  }

  function indexAt(stream, time) {
    let low = 0,
      high = stream.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (stream[mid].at <= time + 1e-6) low = mid + 1;
      else high = mid;
    }
    return Math.max(0, low - 1);
  }

  async function frameCanvases(frame, size, key) {
    const cached = frame[key]?.map((ref) => ref.deref());
    if (cached?.every(Boolean)) return cached;
    const bitmap = await createImageBitmap(frame.image);
    try {
      const color = captureFrame(bitmap, { x: 0, y: 0, width: bitmap.width, height: bitmap.height }, size);
      const gray = app.images.makeGrayCanvas(color, size.width, size.height);
      frame[key] = [new WeakRef(color), new WeakRef(gray)];
      return [color, gray];
    } finally {
      bitmap.close();
    }
  }

  async function sliceFrames(stream, size, interval, n, grayMode) {
    const sampleSize = frameSize(size, 256),
      next = [];
    let previousIndex = 0;
    for (let i = 0; i < n; i++) {
      checkCancelled();
      const at = (i * interval) / 1000;
      const index = indexAt(stream, at);
      const [imgColor, imgGray] = await frameCanvases(stream[index], size, 'keyframe');
      const motionSamples = [];
      if (i && cfg.motionSampleCount) {
        const previousAt = ((i - 1) * interval) / 1000;
        let first = previousIndex + 1;
        while (first < index && stream[first].at <= previousAt) first++;
        const available = Math.max(0, index - first);
        const count = Math.min(cfg.motionSampleCount, available);
        for (let j = 0; j < count; j++) {
          const sample = stream[first + Math.floor(((j + 0.5) * available) / count)];
          const [color, gray] = await frameCanvases(sample, sampleSize, 'sample');
          motionSamples.push({
            t: (sample.at - previousAt) / (at - previousAt),
            img: grayMode ? gray : color,
            imgColor: color,
            imgGray: gray,
          });
        }
      }
      next.push({
        at,
        nativeAt: stream[index].at,
        img: grayMode ? imgGray : imgColor,
        imgColor,
        imgGray,
        paint: null,
        motionSamples,
        data: null,
        error: null,
      });
      previousIndex = index;
      if (i % 10 === 0 || i === n - 1) {
        updateLoader(3, (i + 1) / n, 'Built ' + (i + 1) + ' / ' + n + ' snapshots');
        await yieldUI();
      }
    }
    checkCancelled();
    return next;
  }

  function commitVideo(clip, next, interval, grayMode, sameClip, crop = null) {
    const n = next.length,
      oldLen = state.frames.length;
    const selected = sameClip
      ? Math.min(n - 1, Math.round(((state.frames[state.selected]?.at || 0) * 1000) / interval))
      : 0;
    const masks = sameClip
      ? state.masks.map((mask) => ({
          ...mask,
          start: oldLen > 1 ? Math.round((mask.start * (n - 1)) / (oldLen - 1)) : 0,
          end: oldLen > 1 ? Math.round((mask.end * (n - 1)) / (oldLen - 1)) : n - 1,
        }))
      : [];
    if (sameClip) {
      // Retain paint when editing sampling or cropping, including equivalent snapshot grids.
      const frameByTime = new Map(state.frames.map((frame) => [frame.at, frame]));
      const sameGridSize = oldLen === n;
      next.forEach((frame, i) => {
        frame.paint = (sameGridSize ? state.frames[i] : frameByTime.get(frame.at))?.paint || null;
        frame.speedByte = frameByTime.get(frame.at)?.speedByte;
      });
    }
    if (crop) {
      const reframe = (layer) =>
        app.masks.reframeLayer(
          layer,
          crop.previous,
          crop.region,
          crop.full,
          clip.size,
          frameSize(crop.full, 1000),
        );
      for (const frame of next) if (frame.paint) frame.paint = reframe(frame.paint);
      for (const mask of masks) mask.canvas = reframe(mask.canvas);
    }

    app.timeline.clearClip(!sameClip);
    state.singleColorImg = state.singleGrayImg = state.singlePaintCanvas = null;
    const cap = Math.min(31, Math.max(1, n - 1));
    Object.assign(state, {
      grayMode,
      videoFile: clip.file,
      videoDuration: clip.duration,
      videoCrop: clip.region,
      videoStream: clip.stream,
      nativeFlow: clip.flow,
      clipInterval: interval,
      motionExtractedCount: cfg.motionSampleCount,
      bakedGroups: Math.min(clamp(cfg.updateGroups, 3, 31), cap),
      bakedMaxGroups: Math.min(clamp(Math.max(cfg.updateGroups, cfg.maxUpdateGroups), 3, 31), cap),
      frames: next,
      sourceW: clip.size.width,
      sourceH: clip.size.height,
      importedDims: null,
      masks,
      activeMaskId: null,
      selected,
    });
    $('grayModeToggle').checked = grayMode;
    $('interval').value = interval / 1000;
    app.controls.syncGrayInputs();
    app.masks.ensureDefaultMask(state.sourceW, state.sourceH, n);
    app.crop.syncPreview();
    app.masks.updateMaskBarUI();
    app.masks.rebuildThumbnailsAndSource(0, n - 1);
    app.timeline.selectFrame(selected);
    app.masks.renderGrid();
    const nativeCount = clip.stream.length;
    const elapsed = clip.stream.at(-1).at - clip.stream[0].at;
    const fps = elapsed > 0 ? ' · ' + ((nativeCount - 1) / elapsed).toFixed(1) + ' fps average' : '';
    $('clipInfo').textContent =
      clip.file.name +
      ' · ' +
      clip.duration.toFixed(2) +
      ' s · ' +
      n +
      ' keyframes · ' +
      nativeCount +
      ' decoded frames' +
      fps +
      (clip.region ? ' · Crop ' + clip.region.width + ' × ' + clip.region.height : '');
    $('progress').value = 1;
    app.controls.status(n + ' snapshots ready. Paint on Mask 1 / frames or click Bake all frames.');
  }

  async function buildMotionField(stream, size) {
    updateLoader(2, 0, 'Preparing optical flow…');
    await yieldUI();
    checkCancelled();
    return app.motionField.buildStreamMotionField(stream, size, (done, total, w, h) => {
      updateLoader(2, done / total, w + ' × ' + h + ' · computed ' + done + ' / ' + total + ' frame pairs');
    });
  }

  async function recomputeMotionField() {
    if (!state.videoStream || state.baking || state.extracting) return false;
    const previous = state.nativeFlow;
    const updated = await runVideoTask('Update motion field', async () => {
      const size = { width: state.sourceW, height: state.sourceH };
      state.nativeFlow = await buildMotionField(state.videoStream, size);
      if (state.showMotionOverlay) app.masks.drawSourceDisplay();
      $('progress').value = 1;
      app.controls.status('Motion field updated. Rebake to apply it to the particles.');
    });
    if (!updated && previous) {
      cfg.flowRes = previous.resolution;
      cfg.flowFrameStep = previous.step;
      app.controls.syncInputs();
    }
    return updated;
  }

  async function resliceFromStream(interval, grayMode = state.grayMode) {
    if (!state.videoStream || state.baking || state.extracting) return false;
    return runVideoTask('Update timeline', async () => {
      const clip = {
        file: state.videoFile,
        duration: state.videoDuration,
        region: state.videoCrop,
        size: { width: state.sourceW, height: state.sourceH },
        stream: state.videoStream,
        flow: state.nativeFlow,
      };
      const n = frameCount(clip.duration, interval);
      const next = await sliceFrames(clip.stream, clip.size, interval, n, grayMode);
      commitVideo(clip, next, interval, grayMode, true);
    });
  }

  async function loadVideo(file, forceGray = null, options = {}) {
    if (!file || state.baking || state.extracting) return false;
    let interval = options.interval ?? Math.round(Number($('interval').value) * 1000);
    if (!Number.isFinite(interval) || interval < 50 || interval > 3600000) {
      app.controls.status('Snapshot interval must be 0.05–3600 seconds.');
      return false;
    }
    const gray = forceGray ?? state.grayMode;
    const sameClip = state.videoFile === file && state.frames.length > 0;
    if (sameClip && state.videoStream && options.crop === undefined) return resliceFromStream(interval, gray);

    return runVideoTask('Load video', async () => {
      updateLoader(0, 0, 'Opening ' + (file.name || 'video') + '…');
      const video = document.createElement('video');
      const url = URL.createObjectURL(file);
      video.muted = true;
      video.playsInline = true;
      video.preload = 'auto';
      try {
        await eventOnce(video, 'loadeddata', () => {
          video.src = url;
          video.load();
        });
        checkCancelled();
        if (
          !Number.isFinite(video.duration) ||
          video.duration <= 0 ||
          !video.videoWidth ||
          !video.videoHeight
        )
          throw Error('Video duration or dimensions unavailable');
        if (options.fitSnapshotLimit)
          interval = Math.max(interval, Math.ceil((video.duration * 1000) / maxSnapshots));
        const n = frameCount(video.duration, interval);
        const full = app.crop.fullRegion(video.videoWidth, video.videoHeight);
        const previous = (sameClip && state.videoCrop) || full;
        const region = app.crop.constrainRegion(options.crop ?? previous, full);
        const size = frameSize(region, 1000);
        updateLoader(
          0,
          1,
          video.videoWidth + ' × ' + video.videoHeight + ' · ' + video.duration.toFixed(2) + ' s',
        );
        await yieldUI();
        updateLoader(1, 0, 'Reading native frame timestamps…');
        const { frames: stream, missed } = await decodeStream(video, region, size);
        checkCancelled();
        const flow = await buildMotionField(stream, size);
        const next = await sliceFrames(stream, size, interval, n, gray);
        const crop = sameClip && !app.crop.sameRegion(previous, region) ? { previous, region, full } : null;
        commitVideo(
          {
            file,
            duration: video.duration,
            size,
            region: app.crop.sameRegion(region, full) ? null : region,
            stream,
            flow,
          },
          next,
          interval,
          gray,
          sameClip,
          crop,
        );
        if (missed) app.controls.log('The browser skipped ' + missed + ' source frames during import.');
      } finally {
        video.removeAttribute('src');
        video.load();
        URL.revokeObjectURL(url);
      }
    });
  }

  app.video = { loadVideo, resliceFromStream, recomputeMotionField };
})(SwarmBaker);
