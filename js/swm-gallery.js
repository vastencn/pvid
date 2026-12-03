// Browse the local Vite gallery and play selected SWM files.
import './swm-player.js';
import './swm-stage3d.js';
import { galleryRequest } from './gallery-client.js';
import { mountSettings } from './swm-gallery-settings.js';
import { mountTimeline } from './gallery-timeline.js';
import { mountSourceEditor } from './gallery-source.js';

(() => {
  const gallery = document.getElementById('gallery');
  const status = document.getElementById('gallery-status');
  const template = document.getElementById('clip-template');
  const choice = document.getElementById('gallery-choice');
  const sourceEditor = mountSourceEditor(initialize);
  let active = [];
  let groups = [];
  let loadId = 0;
  const formatNumber = new Intl.NumberFormat();
  const formatSeconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });

  async function fetchFile(url) {
    const response = await fetch(url);
    if (!response.ok) throw Error('HTTP ' + response.status);
    return response;
  }

  async function fetchAsset(clip) {
    const query = new URLSearchParams({ clip });
    const response = await fetchFile('/api/gallery/asset?' + query);
    return { bytes: await response.arrayBuffer(), revision: response.headers.get('ETag') };
  }

  function compileProgram(gl) {
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, SWMPlayer.INSTANCED_VERTEX],
      [gl.FRAGMENT_SHADER, SWMPlayer.POINT_FRAG],
    ]) {
      const shader = gl.createShader(type);
      gl.shaderSource(shader, '#version 300 es\n' + source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
    return program;
  }

  function mountClip({ title, clip, asset, size, revision, error }, index) {
    const tile = template.content.firstElementChild.cloneNode(true);
    const preview = tile.querySelector('.preview');
    const canvas = tile.querySelector('canvas');
    const message = tile.querySelector('.clip-status');
    const button = tile.querySelector('.clip-play');
    const loopButton = tile.querySelector('.clip-loop');
    loopButton.setAttribute('aria-label', 'Loop ' + title);
    const home = tile.querySelector('.clip-home');
    tile.querySelector('h2').textContent = title;
    canvas.setAttribute('aria-label', title + ' particle preview');
    canvas.title = 'Hold right mouse button to look around. Use WASD to move.';
    home.setAttribute('aria-label', 'Reset camera for ' + title);
    gallery.append(tile);

    let gl, observer, raf, camera, timeline;
    function dispose() {
      cancelAnimationFrame(raf);
      observer?.disconnect();
      timeline?.dispose();
      camera?.dispose();
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
    }
    try {
      if (error) throw error;
      gl = canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: true });
      if (!gl) throw Error('WebGL2 is required.');
      const program = compileProgram(gl);
      const range = Array.from(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE));
      const swarm = SWMPlayer.createNativeSwarm(gl, program, range);
      gl.enable(gl.DEPTH_TEST);
      gl.clearColor(0, 0, 0, 1);
      preview.style.aspectRatio = asset.width + ' / ' + asset.height;

      const style = { fov: 50, ...asset.config };
      const dims = { w: canvas.width, h: canvas.height };
      let time = 0;
      let start;
      let looping = false;
      let ended = false;
      let endFrame = asset.frames.length;
      const previewEnd = () => asset.frameTimes[endFrame];
      let savedTiming = { frameSpeeds: asset.frameSpeeds, playSpeed: asset.config.playSpeed };
      const dots = tile.querySelector('[data-spec="dots"]');
      const length = tile.querySelector('[data-spec="length"]');
      let dotCount;
      camera = SWMContainer.createCamera({
        cfg: style,
        getCanvas: () => canvas,
        getHome: () => home,
        onChange: () => {
          if (raf === undefined) render();
        },
        scopedKeys: true,
        rightDrag: true,
      });
      function setButton(action) {
        button.textContent = action;
        button.setAttribute('aria-label', action + ' ' + title);
      }
      function render() {
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        const projection = camera.matrices(dims.w, dims.h, true);
        const cursor = Math.min(endFrame - 1, SWMPlayer.cursorAt(asset, time));
        swarm.draw(asset, cursor, style, dims, asset.gray, time, projection);
        const totalDots = asset.config.count * (1 + style.inner + style.outer);
        if (totalDots !== dotCount) {
          dotCount = totalDots;
          dots.textContent = formatNumber.format(dotCount);
        }
        timeline?.sync(time, raf !== undefined);
      }
      function resize() {
        const scale = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, Math.round(preview.clientWidth * scale));
        const h = Math.max(1, Math.round(preview.clientHeight * scale));
        dims.w = w;
        dims.h = h;
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        gl.viewport(0, 0, w, h);
        render();
      }
      function draw(now) {
        const elapsed = Math.max(0, (now - start) / 1000);
        const duration = previewEnd();
        time = looping ? elapsed % duration : duration ? Math.min(duration, elapsed) : elapsed;
        render();
        if (!looping && duration && time >= duration) {
          ended = true;
          raf = undefined;
          setButton('Replay');
        } else raf = requestAnimationFrame(draw);
      }
      function seek(value) {
        time = Math.min(previewEnd(), Math.max(0, value));
        ended = false;
        if (raf === undefined) setButton('Play');
        else start = performance.now() - time * 1000;
        render();
      }

      function setSpeeds(changes) {
        const frameSpeeds = asset.frameSpeeds.slice();
        for (const [frame, speed] of changes) frameSpeeds[frame] = speed;
        setTiming(frameSpeeds, asset.config.playSpeed);
      }

      function setTiming(frameSpeeds, playSpeed) {
        if (
          playSpeed === asset.config.playSpeed &&
          frameSpeeds.every((speed, i) => speed === asset.frameSpeeds[i])
        )
          return;
        const frame = Math.min(endFrame - 1, Math.floor(SWMPlayer.cursorAt(asset, time)));
        const frameStart = asset.frameTimes[frame];
        const frameEnd = asset.frameTimes[frame + 1];
        const fraction = (time - frameStart) / (frameEnd - frameStart);
        Object.assign(asset, SWMPlayer.timingFor(frameSpeeds, asset.interval, playSpeed));
        asset.frameSpeeds = frameSpeeds;
        asset.config.playSpeed = playSpeed;
        const nextStart = asset.frameTimes[frame];
        seek(nextStart + fraction * (asset.frameTimes[frame + 1] - nextStart));
        length.textContent = formatSeconds.format(asset.totalDuration) + ' s';
        timeline.refreshTiming();
      }

      button.onclick = () => {
        if (raf !== undefined) {
          cancelAnimationFrame(raf);
          raf = undefined;
          setButton('Play');
          return;
        }
        if (ended || (previewEnd() && time >= previewEnd())) time = 0;
        ended = false;
        start = performance.now() - time * 1000;
        setButton('Pause');
        raf = requestAnimationFrame(draw);
      };
      loopButton.onclick = () => {
        looping = !looping;
        start = performance.now() - time * 1000;
        loopButton.setAttribute('aria-pressed', String(looping));
      };

      resize();
      camera.bindControls();
      observer = new ResizeObserver(resize);
      observer.observe(preview);
      const profile = mountSettings(
        tile,
        title,
        asset.config,
        style,
        render,
        'swarm-settings-' + index,
        clip,
        revision,
        {
          snapshot: () => ({
            frameSpeeds: Array.from(asset.frameSpeeds),
            playSpeed: asset.config.playSpeed,
            trimFrames: endFrame < asset.frames.length ? endFrame : undefined,
          }),
          async accept({ frameSpeeds, playSpeed }, saved) {
            if (saved.frameCount < asset.frames.length) {
              const { bytes } = await fetchAsset(clip);
              const updated = SWMPlayer.parseSWM(bytes);
              Object.assign(asset.config, updated.config);
              Object.assign(asset, { ...updated, config: asset.config });
              delete asset.sched;
              swarm.clear();
              endFrame = asset.frames.length;
              tile.querySelector('[data-spec="size"]').textContent =
                formatNumber.format(bytes.byteLength) + ' B';
              tile.querySelector('[data-spec="frames"]').textContent = formatNumber.format(endFrame);
              length.textContent = formatSeconds.format(asset.totalDuration) + ' s';
              seek(time);
              timeline.refreshTiming();
            }
            savedTiming = { frameSpeeds: Uint8Array.from(frameSpeeds.slice(0, endFrame)), playSpeed };
          },
        },
      );
      timeline = mountTimeline(tile, title, index, {
        asset,
        seek,
        setSpeeds,
        profile,
        getEndFrame: () => endFrame,
        setEndFrame: (frame) => {
          endFrame = frame;
          seek(time);
        },
        setGlobalSpeed: (speed) => setTiming(asset.frameSpeeds, Math.fround(speed)),
        resetSpeeds: () => {
          endFrame = asset.frames.length;
          setTiming(savedTiming.frameSpeeds, savedTiming.playSpeed);
          timeline.refreshTiming();
        },
      });
      for (const [key, value] of Object.entries({
        size: formatNumber.format(size) + ' B',
        swarms: formatNumber.format(asset.config.count),
        frames: formatNumber.format(asset.frames.length),
        length: formatSeconds.format(asset.totalDuration) + ' s',
      }))
        tile.querySelector('[data-spec="' + key + '"]').textContent = value;
      tile.querySelector('.clip-specs').hidden = false;
      message.hidden = true;
      button.disabled = false;
      loopButton.disabled = !asset.totalDuration;
      home.disabled = false;
      setButton('Play');
      return dispose;
    } catch (failure) {
      dispose();
      message.textContent = 'Could not load this clip. ' + failure.message;
      return null;
    }
  }

  async function showGallery(getEntries) {
    const id = ++loadId;
    status.textContent = 'Loading clips…';
    try {
      const entries = await getEntries();
      const clips = await Promise.all(
        entries.map(async ({ title, clip, read }) => {
          try {
            const { bytes, revision } = await read();
            return { title, clip, asset: SWMPlayer.parseSWM(bytes), size: bytes.byteLength, revision };
          } catch (error) {
            return { title, error };
          }
        }),
      );
      if (id !== loadId) return;
      active.forEach((dispose) => dispose());
      gallery.replaceChildren();
      active = clips.map(mountClip).filter(Boolean);
      const count = active.length;
      status.textContent = !clips.length
        ? 'No clips in this gallery.'
        : count === clips.length
          ? count + (count === 1 ? ' clip' : ' clips')
          : count + ' of ' + clips.length + ' clips loaded';
    } catch (error) {
      if (id === loadId) status.textContent = 'Could not load the gallery. ' + error.message;
    }
  }

  function selectGallery(group) {
    if (!group) return;
    sourceEditor.select(group);
    return showGallery(async () => {
      if (group.error) throw Error(group.error);
      return group.clips.map(({ title, id }) => ({ title, clip: id, read: () => fetchAsset(id) }));
    });
  }

  choice.onchange = () => void selectGallery(groups[Number(choice.value)]);
  async function initialize(preferredId) {
    try {
      groups = await galleryRequest('catalog');
      if (!groups.length) {
        status.textContent = 'No galleries found in the galleries folder.';
        return;
      }
      choice.replaceChildren(...groups.map(({ title }, index) => new Option(title, index)));
      choice.disabled = false;
      const index = Math.max(
        0,
        groups.findIndex(({ id }) => id === preferredId),
      );
      choice.value = index;
      await selectGallery(groups[index]);
    } catch (error) {
      status.textContent = 'Could not load galleries. ' + error.message;
    }
  }
  void initialize();
})();
