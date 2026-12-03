// Render an ordered list of standalone SWM clips from a JSON manifest.
'use strict';

(() => {
  const gallery = document.getElementById('gallery');
  const status = document.getElementById('gallery-status');
  const template = document.getElementById('clip-template');
  const threeURL = 'https://cdn.jsdelivr.net/npm/three@0.170.0/build/three.module.js';

  async function fetchFile(url) {
    const response = await fetch(url);
    if (!response.ok) throw Error(`HTTP ${response.status}`);
    return response;
  }

  async function addClip({ title, src }, base, T) {
    const tile = template.content.firstElementChild.cloneNode(true);
    const preview = tile.querySelector('.preview');
    const canvas = tile.querySelector('canvas');
    const message = tile.querySelector('.clip-status');
    const button = tile.querySelector('button');
    tile.querySelector('h2').textContent = title;
    canvas.setAttribute('aria-label', title + ' particle preview');
    gallery.append(tile);

    let stage;
    try {
      const file = await fetchFile(new URL(src, base));
      const asset = SWMPlayer.parseSWM(await file.arrayBuffer());
      stage = SWMContainer.createContainer(T, canvas, { controls: false });
      stage.loadAsset(asset);
      preview.style.aspectRatio = `${asset.width} / ${asset.height}`;

      const duration = asset.frames.at(-1).at;
      let time = 0;
      let start;
      let raf;
      function setButton(action) {
        button.textContent = action;
        button.setAttribute('aria-label', action + ' ' + title);
      }
      function resize() {
        const scale = Math.min(window.devicePixelRatio || 1, 2);
        const width = Math.max(1, Math.round(preview.clientWidth * scale));
        const height = Math.max(1, Math.round(preview.clientHeight * scale));
        stage.resize(width, height);
        stage.tick(time, time);
      }
      function draw(now) {
        time = duration ? Math.min(duration, (now - start) / 1000) : (now - start) / 1000;
        stage.tick(time, time);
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
      new ResizeObserver(resize).observe(preview);
      message.hidden = true;
      button.disabled = false;
      setButton('Play');
      return true;
    } catch (error) {
      stage?.dispose();
      message.textContent = `Could not load this clip. ${error.message}`;
      return false;
    }
  }

  async function loadGallery() {
    if (location.protocol === 'file:') {
      status.textContent = 'Serve this folder over HTTP to load the gallery manifest and clips.';
      return;
    }
    const path = new URLSearchParams(location.search).get('manifest') || 'exports/gallery.json';
    const response = await fetchFile(new URL(path, location.href));
    const { version, clips } = await response.json();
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
    if (!clips.length) {
      status.textContent = 'No clips in this gallery.';
      return;
    }

    // Resolve the shared renderer first so a failed module load reports one gallery-level error.
    const T = await import(threeURL);
    const loaded = await Promise.all(clips.map((clip) => addClip(clip, response.url, T)));
    const count = loaded.filter(Boolean).length;
    status.textContent =
      count === clips.length
        ? `${count} ${count === 1 ? 'clip' : 'clips'}`
        : `${count} of ${clips.length} clips loaded`;
  }

  loadGallery().catch((error) => {
    status.textContent = `Could not load the gallery. ${error.message}`;
  });
})();
