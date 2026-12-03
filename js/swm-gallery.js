// Load gallery manifests and SWM files from HTTP or a user-selected folder.
'use strict';

(() => {
  const gallery = document.getElementById('gallery');
  const status = document.getElementById('gallery-status');
  const template = document.getElementById('clip-template');
  const folder = document.getElementById('gallery-folder');
  const choice = document.getElementById('gallery-choice');
  let active = [];
  let groups = [];
  let loadId = 0;

  async function fetchFile(url) {
    const response = await fetch(url);
    if (!response.ok) throw Error('HTTP ' + response.status);
    return response;
  }

  function manifestClips({ version, clips } = {}) {
    if (
      version !== 1 ||
      !Array.isArray(clips) ||
      !clips.every(
        (clip) =>
          typeof clip?.title === 'string' &&
          clip.title.trim() &&
          typeof clip.src === 'string' &&
          clip.src.trim(),
      )
    )
      throw Error('Invalid gallery manifest');
    return clips;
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

  function mountClip({ title, asset, error }, index) {
    const tile = template.content.firstElementChild.cloneNode(true);
    const preview = tile.querySelector('.preview');
    const canvas = tile.querySelector('canvas');
    const message = tile.querySelector('.clip-status');
    const button = tile.querySelector('.clip-play');
    tile.querySelector('h2').textContent = title;
    canvas.setAttribute('aria-label', title + ' particle preview');
    gallery.append(tile);

    let gl, observer, raf;
    function dispose() {
      cancelAnimationFrame(raf);
      observer?.disconnect();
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

      const style = { ...asset.config };
      const dims = { w: canvas.width, h: canvas.height };
      const duration = asset.frames.at(-1).at;
      let time = 0;
      let start;
      function setButton(action) {
        button.textContent = action;
        button.setAttribute('aria-label', action + ' ' + title);
      }
      function render() {
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        swarm.draw(asset, (time * 1000) / (asset.interval || 1000), style, dims, asset.gray, time);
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
        time = duration ? Math.min(duration, (now - start) / 1000) : (now - start) / 1000;
        render();
        if (duration && time >= duration) {
          raf = undefined;
          setButton('Replay');
        } else raf = requestAnimationFrame(draw);
      }
      button.onclick = () => {
        if (raf !== undefined) {
          cancelAnimationFrame(raf);
          raf = undefined;
          setButton('Play');
          return;
        }
        if (duration && time >= duration) time = 0;
        start = performance.now() - time * 1000;
        setButton('Pause');
        raf = requestAnimationFrame(draw);
      };

      resize();
      observer = new ResizeObserver(resize);
      observer.observe(preview);
      SWMGallerySettings.mount(tile, title, asset.config, style, render, 'swarm-settings-' + index);
      message.hidden = true;
      button.disabled = false;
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
        entries.map(async ({ title, read }) => {
          try {
            return { title, asset: SWMPlayer.parseSWM(await read()) };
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

  function relativeFile(directory, src) {
    if (/^(?:[a-z][a-z0-9+.-]*:|[/\\])/i.test(src)) throw Error('Use a path relative to the gallery.');
    const parts = directory ? directory.split('/') : [];
    for (const part of src.replaceAll('\\', '/').split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) throw Error('The clip is outside the selected folder.');
        parts.pop();
      } else parts.push(part);
    }
    return parts.join('/');
  }

  function localGalleries(files) {
    const root = files[0].webkitRelativePath.split('/')[0];
    const byPath = new Map(files.map((file) => [file.webkitRelativePath.slice(root.length + 1), file]));
    const packages = new Map();

    for (const [path, file] of byPath) {
      const slash = path.lastIndexOf('/');
      const directory = slash === -1 ? '' : path.slice(0, slash);
      if (!packages.has(directory)) packages.set(directory, { manifests: [], loose: [] });
      const group = packages.get(directory);
      if (/(^|[/.-])gallery\.json$/i.test(path)) group.manifests.push(file);
      else if (/\.swm$/i.test(path)) group.loose.push(file);
    }

    function readLocal(file) {
      if (!file) throw Error('SWM file missing from the selected folder.');
      return file.arrayBuffer();
    }
    const results = [];
    for (const [directory, { manifests, loose }] of packages) {
      for (const file of manifests) {
        const label = file.name === 'gallery.json' ? directory || root : file.name.replace(/\.json$/i, '');
        results.push({
          label,
          async entries() {
            return manifestClips(JSON.parse(await file.text())).map(({ title, src }) => ({
              title,
              read: () => readLocal(byPath.get(relativeFile(directory, src))),
            }));
          },
        });
      }
      if (!manifests.length && loose.length) {
        results.push({
          label: directory || root,
          entries: () =>
            loose
              .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
              .map((file) => ({ title: file.name.replace(/\.swm$/i, ''), read: () => readLocal(file) })),
        });
      }
    }
    return results.sort((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
  }

  document.getElementById('load-gallery').onclick = () => folder.click();
  folder.onchange = () => {
    const files = Array.from(folder.files);
    folder.value = '';
    if (!files.length) return;
    groups = localGalleries(files);
    choice.replaceChildren(...groups.map(({ label }, index) => new Option(label, index)));
    choice.closest('label').hidden = groups.length < 2;
    if (groups.length) void showGallery(groups[0].entries);
    else {
      loadId++;
      status.textContent = 'No gallery manifests or SWM files in the selected folder.';
    }
  };
  choice.onchange = () => void showGallery(groups[Number(choice.value)].entries);

  if (location.protocol !== 'file:') {
    void showGallery(async () => {
      const path = new URLSearchParams(location.search).get('manifest') || 'exports/gallery.json';
      const response = await fetchFile(new URL(path, location.href));
      return manifestClips(await response.json()).map(({ title, src }) => ({
        title,
        async read() {
          return (await fetchFile(new URL(src, response.url))).arrayBuffer();
        },
      }));
    });
  }
})();
