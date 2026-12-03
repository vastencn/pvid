// Standalone Three.js SWM viewport and shared free-flight camera.
'use strict';

globalThis.SWMContainer = (() => {
  function createCamera({
    cfg,
    cam = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 },
    getCanvas,
    getHome = () => null,
    onChange = () => {},
    isBusy = () => false,
    scopedKeys = false,
    rightDrag = false,
  }) {
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    const baseDistance = 2;
    const near = 0.04;
    const far = 128;
    const view = new Float32Array(16);
    const projection = new Float32Array(16);
    const identity = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
    const flat = {
      view: identity,
      projection: identity,
      tanHalfFov: 0,
      depth: 0,
      enabled: false,
      baseDist: baseDistance,
      near,
    };
    const activeCamera = {
      view,
      projection,
      tanHalfFov: 0,
      depth: 0,
      enabled: true,
      baseDist: baseDistance,
      near,
    };
    const keys = new Set();
    let controls;
    const movementKeys = new Set([
      'KeyW',
      'KeyA',
      'KeyS',
      'KeyD',
      'KeyE',
      'KeyC',
      'KeyQ',
      'Space',
      'ShiftLeft',
      'ShiftRight',
    ]);

    function atHome() {
      return cam.x === 0 && cam.y === 0 && cam.z === 0 && cam.yaw === 0 && cam.pitch === 0;
    }

    function changed() {
      onChange();
      getHome()?.classList.toggle('is-home', atHome());
    }

    function reset() {
      cam.x = cam.y = cam.z = cam.yaw = cam.pitch = 0;
      keys.clear();
      if (document.pointerLockElement && document.pointerLockElement === getCanvas())
        document.exitPointerLock?.();
      changed();
    }

    function matrices(w, h, direct) {
      if (!direct || atHome()) return flat;
      const tanHalfFov = Math.tan((cfg.fov * Math.PI) / 360);
      const f = 1 / tanHalfFov;
      const aspect = w / h;
      projection[0] = f / aspect;
      projection[5] = f;
      projection[10] = (far + near) / (near - far);
      projection[11] = -1;
      projection[14] = (2 * far * near) / (near - far);

      const cy = Math.cos(cam.yaw),
        sy = Math.sin(cam.yaw);
      const cp = Math.cos(cam.pitch),
        sp = Math.sin(cam.pitch);
      view[0] = cy;
      view[1] = sy * sp;
      view[2] = sy * cp;
      view[4] = 0;
      view[5] = cp;
      view[6] = -sp;
      view[8] = -sy;
      view[9] = cy * sp;
      view[10] = cy * cp;
      view[12] = -(view[0] * cam.x + view[4] * cam.y + view[8] * cam.z);
      view[13] = -(view[1] * cam.x + view[5] * cam.y + view[9] * cam.z);
      view[14] = -(view[2] * cam.x + view[6] * cam.y + view[10] * cam.z);
      view[15] = 1;
      activeCamera.tanHalfFov = tanHalfFov;
      activeCamera.depth = cfg.depthSpread;
      return activeCamera;
    }

    function toView(x, y, z, m) {
      return [
        x * m[0] + y * m[4] + z * m[8] + m[12],
        x * m[1] + y * m[5] + z * m[9] + m[13],
        x * m[2] + y * m[6] + z * m[10] + m[14],
      ];
    }

    function project([x, y, z], w, h, m) {
      return [(0.5 - (0.5 * x * m.projection[0]) / z) * w, (0.5 + (0.5 * y * m.projection[5]) / z) * h];
    }

    function drawFrustum(context, w, h, m) {
      const corners = [];
      for (const distance of [baseDistance, baseDistance + m.depth]) {
        const height = distance * m.tanHalfFov;
        const width = (height * w) / h;
        for (const [x, y] of [
          [-width, height],
          [width, height],
          [width, -height],
          [-width, -height],
        ]) {
          corners.push(toView(x, y, -distance, m.view));
        }
      }
      const apex = toView(0, 0, 0, m.view);
      function line(a, b) {
        if (a[2] > -near && b[2] > -near) return;
        if (a[2] > -near) [a, b] = [b, a];
        if (b[2] > -near) {
          const t = (-near - a[2]) / (b[2] - a[2]);
          b = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, -near];
        }
        context.moveTo(...project(a, w, h, m));
        context.lineTo(...project(b, w, h, m));
      }
      context.strokeStyle = 'rgba(141, 224, 199, 0.55)';
      context.beginPath();
      for (let i = 0; i < 4; i++) {
        const next = (i + 1) % 4;
        line(corners[i], corners[next]);
        line(corners[i + 4], corners[next + 4]);
        line(corners[i], corners[i + 4]);
        line(apex, corners[i]);
      }
      context.stroke();
    }

    function drawOverlay(canvas, w, h, records, settings) {
      const m = matrices(w, h, true);
      const wireframe = m.enabled && cfg.showFrustum && m.depth > 0;
      canvas.style.display = wireframe || records ? 'block' : 'none';
      if (!wireframe && !records) return;
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const context = canvas.getContext('2d');
      context.clearRect(0, 0, w, h);
      if (wireframe) drawFrustum(context, w, h, m);
      if (!records) return;

      const pointCount = (records.length / 4) * (1 + settings.inner + settings.outer);
      context.strokeStyle = '#fff9';
      context.beginPath();
      for (let i = 0; i < records.length; i += 4) {
        if (!records[i + 2] || !records[i + 3]) continue;
        const nx = records[i] / 65535;
        const ny = records[i + 1] / 65535;
        let x = nx * w,
          y = ny * h;
        if (m.enabled) {
          const priority = (i / 4 + 0.5) / pointCount;
          const depth = baseDistance + (1 - priority) * m.depth;
          const plane = depth * m.tanHalfFov;
          const point = toView(((2 * nx - 1) * plane * w) / h, (1 - 2 * ny) * plane, -depth, m.view);
          if (point[2] >= -near) continue;
          [x, y] = project(point, w, h, m);
        }
        context.moveTo(x - 3, y);
        context.lineTo(x + 3, y);
        context.moveTo(x, y - 3);
        context.lineTo(x, y + 3);
      }
      context.stroke();
    }

    function move(forward, strafe, up) {
      const sy = Math.sin(cam.yaw),
        cy = Math.cos(cam.yaw);
      const cp = Math.cos(cam.pitch),
        sp = Math.sin(cam.pitch);
      cam.x += -sy * cp * forward + cy * strafe;
      cam.y += sp * forward + up;
      cam.z += -cy * cp * forward - sy * strafe;
      changed();
    }

    function step(dt) {
      if (!keys.size || dt <= 0) return;
      const forward = Number(keys.has('KeyW')) - Number(keys.has('KeyS'));
      const strafe = Number(keys.has('KeyD')) - Number(keys.has('KeyA'));
      const up = Number(keys.has('Space') || keys.has('KeyE')) - Number(keys.has('KeyC') || keys.has('KeyQ'));
      const length = Math.hypot(forward, strafe, up);
      if (!length) return;
      const distance = (dt * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 7.5 : 3)) / length;
      move(forward * distance, strafe * distance, up * distance);
    }

    function bindControls() {
      const home = getHome();
      const canvas = getCanvas();
      if (!canvas || controls) return;
      controls = new AbortController();
      const listen = (target, type, listener, options) =>
        target.addEventListener(type, listener, { ...options, signal: controls.signal });
      if (scopedKeys && canvas.tabIndex < 0) canvas.tabIndex = 0;
      const locked = () => document.pointerLockElement === canvas;
      const unavailable = () => isBusy() || document.querySelector('dialog[open]');
      const typing = (target) =>
        target?.closest?.(
          'input, textarea, select, button, summary, [contenteditable]:not([contenteditable="false"])',
        );
      let drag = null;
      let motionFrame, lastMove;

      function driveMovement(now) {
        motionFrame = undefined;
        if (!drag || !keys.size || unavailable()) {
          lastMove = undefined;
          return;
        }
        if (lastMove !== undefined) step(Math.min((now - lastMove) / 1000, 0.1));
        lastMove = now;
        motionFrame = requestAnimationFrame(driveMovement);
      }

      function endDrag() {
        drag = null;
        if (!rightDrag) return;
        keys.clear();
        cancelAnimationFrame(motionFrame);
        motionFrame = lastMove = undefined;
      }

      if (rightDrag) {
        listen(canvas, 'contextmenu', (event) => event.preventDefault());
        listen(window, 'mouseup', (event) => {
          if (event.button === 2) endDrag();
        });
        controls.signal.addEventListener('abort', endDrag, { once: true });
      }

      listen(window, 'keydown', (event) => {
        if (
          event.defaultPrevented ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey ||
          unavailable() ||
          (scopedKeys && !locked() && document.activeElement !== canvas) ||
          (!locked() && typing(event.target))
        )
          return;
        if (rightDrag) {
          if (event.code === 'Escape') {
            endDrag();
            return;
          }
          if (!drag || !/^Key[WASD]$/.test(event.code)) return;
          event.preventDefault();
          keys.add(event.code);
          if (motionFrame === undefined) motionFrame = requestAnimationFrame(driveMovement);
          return;
        }
        if (event.code === 'KeyH') reset();
        if (!movementKeys.has(event.code)) return;
        if (event.code === 'Space') event.preventDefault();
        keys.add(event.code);
      });
      listen(window, 'keyup', (event) => keys.delete(event.code));
      listen(window, 'blur', () => {
        keys.clear();
        endDrag();
      });
      listen(document, 'focusin', (event) => {
        if (!locked() && (typing(event.target) || (scopedKeys && event.target !== canvas))) keys.clear();
      });
      listen(document, 'pointerlockchange', () => {
        canvas.parentElement.classList.toggle('is-pointer-locked', locked());
        if (!locked()) keys.clear();
      });

      function look(dx, dy) {
        const sensitivity = 0.0028;
        cam.yaw -= dx * sensitivity;
        cam.pitch = clamp(cam.pitch - dy * sensitivity, -1.52, 1.52);
        changed();
      }
      listen(document, 'mousemove', (event) => {
        if (locked() && !unavailable() && (event.movementX || event.movementY))
          look(event.movementX, event.movementY);
      });
      listen(canvas, 'pointerdown', (event) => {
        if (event.button !== (rightDrag ? 2 : 0) || locked() || unavailable() || drag) return;
        if (rightDrag) event.preventDefault();
        canvas.focus({ preventScroll: true });
        canvas.setPointerCapture(event.pointerId);
        drag = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          moved: false,
          touch: event.pointerType === 'touch',
        };
      });
      listen(canvas, 'pointermove', (event) => {
        if (!drag || drag.id !== event.pointerId || locked() || unavailable()) return;
        if (rightDrag && !(event.buttons & 2)) {
          endDrag();
          return;
        }
        const dx = event.clientX - drag.x,
          dy = event.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) <= 4) return;
        drag.moved = true;
        drag.x = event.clientX;
        drag.y = event.clientY;
        look(dx, dy);
      });
      listen(canvas, 'pointerup', (event) => {
        if (drag?.id !== event.pointerId) return;
        const click = !rightDrag && !drag.moved && !drag.touch && !unavailable();
        endDrag();
        if (click) {
          try {
            canvas.requestPointerLock?.()?.catch(() => {});
          } catch {
            // The preview remains usable with drag-to-look when pointer lock is unavailable.
          }
        }
      });
      for (const name of ['pointercancel', 'lostpointercapture']) {
        listen(canvas, name, (event) => {
          if (drag?.id === event.pointerId) endDrag();
        });
      }
      listen(
        canvas,
        'wheel',
        (event) => {
          if (rightDrag || (!locked() && document.activeElement !== canvas) || unavailable() || !event.deltaY)
            return;
          event.preventDefault();
          move(-Math.sign(event.deltaY) * 0.28, 0, 0);
        },
        { passive: false },
      );
      if (home)
        listen(home, 'click', () => {
          if (rightDrag) endDrag();
          reset();
        });
      changed();
    }

    function dispose() {
      if (!controls) return;
      reset();
      getCanvas()?.parentElement?.classList.remove('is-pointer-locked');
      controls.abort();
      controls = null;
    }

    return { baseDistance, near, matrices, drawOverlay, step, reset, bindControls, dispose };
  }

  function createContainer(T, canvas, options = {}) {
    const ownsRenderer = !options.renderer;
    const renderer =
      options.renderer ||
      new T.WebGLRenderer({
        canvas,
        alpha: false,
        antialias: false,
        depth: true,
        preserveDrawingBuffer: true,
      });
    if (ownsRenderer) {
      renderer.autoClear = false;
      renderer.setPixelRatio(1);
    }
    const gl = renderer.getContext();
    const range = Array.from(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE));
    const scene = new T.Scene(),
      view = new T.Camera();
    const swarm = SWMPlayer.createSwarm(T, range);
    const raw = SWMPlayer.createSwarm(T, range);
    const settings = { fov: 50, depthSpread: 2.2, depthWobble: 0, showFrustum: true, ...options.settings };
    const camera =
      options.camera ||
      createCamera({
        cfg: settings,
        getCanvas: () => canvas,
        getHome: () => options.home || null,
        scopedKeys: true,
      });
    const clearColor = new T.Color();
    const black = [0, 0, 0];
    const mergedConfig = {};
    const tickDims = { w: 1, h: 1 };
    const tickArg = { clipPosition: 0, animTime: 0, dims: tickDims };
    scene.add(swarm.object, raw.object);
    let asset, target, lastTick;
    if (ownsRenderer && options.controls !== false) camera.bindControls();

    function loadAsset(next) {
      if (asset === next) return asset;
      asset = next;
      if (next) {
        swarm.loadAsset(asset);
        if (ownsRenderer) settings.depthSpread = asset.config.depthSpread;
      }
      return asset;
    }

    function ensureTarget(w, h) {
      if (!target || target.w !== w || target.h !== h) {
        target?.rt.dispose();
        target = { w, h, rt: new T.WebGLRenderTarget(w, h, { depthBuffer: true, stencilBuffer: false }) };
        target.rt.texture.generateMipmaps = false;
      }
      return target;
    }

    function renderFrame({
      records,
      settings: style,
      gray,
      animTime = 0,
      clipPosition = 0,
      dims,
      direct = true,
      background = black,
    }) {
      const playing = direct && asset && !records;
      if (!playing && !records) return null;
      const active = playing ? swarm : raw;
      const config = style || (asset && Object.assign(mergedConfig, asset.config, settings));
      if (!config) throw Error('Raw SWM records require render settings');
      if (playing) active.seekFrame(SWMPlayer.cursorAt(asset, clipPosition));
      else active.uploadRawRecords(records);
      const projection = camera.matrices(dims.w, dims.h, direct);
      active.syncUniforms(config, dims, gray ?? asset?.gray ?? false, animTime, projection);
      swarm.object.visible = Boolean(playing);
      raw.object.visible = !playing;
      const output = direct ? null : ensureTarget(dims.w, dims.h);
      renderer.setRenderTarget(output?.rt || null);
      renderer.setClearColor(clearColor.setRGB(...background), 1);
      renderer.state.buffers.depth.setMask(true);
      renderer.clear(true, true, false);
      renderer.render(scene, view);
      if (direct && options.overlay) camera.drawOverlay(options.overlay, dims.w, dims.h, null, config);
      return output;
    }

    function resize(w, h) {
      if (canvas.width !== w || canvas.height !== h) renderer.setSize(w, h, false);
    }

    return {
      get asset() {
        return asset;
      },
      camera,
      settings,
      loadSWM(bytes) {
        return loadAsset(SWMPlayer.parseSWM(bytes));
      },
      loadAsset,
      clearSWM() {
        asset = undefined;
        swarm.clear();
      },
      resize,
      tick(clipPosition, animTime) {
        const now = performance.now();
        if (lastTick !== undefined) camera.step(Math.min(0.1, (now - lastTick) / 1000));
        lastTick = now;
        tickDims.w = canvas.width;
        tickDims.h = canvas.height;
        tickArg.clipPosition = clipPosition;
        tickArg.animTime = animTime;
        return renderFrame(tickArg);
      },
      renderFrame,
      renderRecords(records, style, dims, { animTime = 0, gray = false, background } = {}) {
        return renderFrame({ records, settings: style, dims, gray, animTime, background, direct: false });
      },
      read(output, buffer) {
        renderer.readRenderTargetPixels(output.rt, 0, 0, output.w, output.h, buffer);
      },
      dispose() {
        swarm.dispose();
        raw.dispose();
        target?.rt.dispose();
        if (ownsRenderer) {
          camera.dispose();
          renderer.dispose();
        }
      },
    };
  }

  return { createCamera, createContainer };
})();
