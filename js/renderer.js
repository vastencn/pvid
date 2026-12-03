// WebGL backends, shaders, and the animated preview.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $ } = app.util;

  const { BAKER_VERTEX: VERT, POINT_FRAG } = SWMPlayer;

  function dimensions() {
    const aspect = state.sourceW / state.sourceH;
    const requestedWidth = Math.round(cfg.renderW);
    const w = Math.max(
        1,
        state.videoCrop ? Math.min(requestedWidth, Math.round(1024 * aspect)) : requestedWidth,
      ),
      h = state.importedDims ? state.importedDims.h : Math.max(1, Math.min(1024, Math.round(w / aspect)));
    const bw = Math.max(1, Math.round(w * cfg.blurScale)),
      bh = state.importedDims ? state.importedDims.bh : Math.max(1, Math.round(h * cfg.blurScale));
    return { w, h, bw: state.importedDims ? state.importedDims.bw : bw, bh };
  }

  const pointScratch = { uDims: [1, 1], uInvDims: [1, 1] };
  const integerUniforms = new Set([
    'uCount',
    'uInner',
    'uOuter',
    'uMode',
    'uArms',
    'uShape',
    'uGray',
    'uOffAxis',
  ]);

  function pointUniforms(t, d, range, count, cfg = state.cfg, gray = state.grayMode, direct = false) {
    const camera = app.camera.matrices(d.w, d.h, direct);
    const arms = cfg.arms > 1 ? cfg.arms : 1;
    const dots = 1 + cfg.inner + cfg.outer;
    const wobbleAmp = camera.enabled ? cfg.depthWobble || 0 : 0;
    const u = pointScratch;
    u.uOffAxis = Number(camera.enabled);
    u.uView = camera.view;
    u.uProj = camera.projection;
    u.uBaseDist = app.camera.baseDistance;
    u.uDepthSpread = camera.depth;
    u.uDepthWobble = wobbleAmp;
    u.uWobblePhase = SWMPlayer.wobblePhase(wobbleAmp, t);
    u.uTanHalfFov = camera.tanHalfFov;
    u.uNear = app.camera.near;
    u.uCount = count;
    u.uInner = cfg.inner;
    u.uOuter = cfg.outer;
    u.uSeed = cfg.seed >>> 0;
    u.uDims[0] = d.w;
    u.uDims[1] = d.h;
    u.uInvDims[0] = 1 / d.w;
    u.uInvDims[1] = 1 / d.h;
    u.uPointRange = range;
    u.uShortSide = Math.min(d.w, d.h);
    u.uAspect = d.w / d.h;
    u.uInvInner = cfg.inner > 0 ? 1 / cfg.inner : 1;
    u.uInvOuter = cfg.outer > 0 ? 1 / cfg.outer : 1;
    u.uArmStep = (2 * Math.PI) / arms;
    u.uInvTotalDots = count * dots > 0 ? 1 / (count * dots) : 1;
    u.uMaxRadius = cfg.maxRadius;
    u.uCore = cfg.core;
    u.uInnerSize = cfg.innerSize;
    u.uOuterSize = cfg.outerSize;
    u.uInnerRad = Math.min(cfg.innerRad, cfg.outerRad);
    u.uOuterRad = cfg.outerRad;
    u.uSpread = cfg.spread;
    u.uTime = t;
    u.uMix = 0;
    u.uSpeed = cfg.speed;
    u.uAmp = cfg.amp;
    u.uPulse = cfg.pulse;
    u.uTurns = cfg.turns;
    u.uMode = cfg.motion;
    u.uArms = arms;
    u.uShape = cfg.shape;
    u.uGray = gray ? 1 : 0;
    return u;
  }

  function gpuPack(records) {
    const out = new Uint8Array((records.length / 4) * 12);
    for (let i = 0, j = 0; i < records.length; i += 4, j += 12) {
      const c = records[i + 3];
      out[j] = records[i] & 255;
      out[j + 1] = records[i] >> 8;
      out[j + 2] = records[i + 1] & 255;
      out[j + 3] = records[i + 1] >> 8;
      out[j + 4] = records[i + 2];
      out[j + 5] = (c >> 16) & 255;
      out[j + 6] = (c >> 8) & 255;
      out[j + 7] = c & 255;
      out[j + 8] = records.phase?.[i / 2] || 0;
      out[j + 9] = records.phase?.[i / 2 + 1] || 1;
    }
    return out;
  }

  class NativeBackend {
    clearSWM() {
      this.swarm?.clear();
    }
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl2', {
        alpha: false,
        antialias: false,
        depth: true,
        preserveDrawingBuffer: true,
      });
      if (!gl) throw Error('WebGL2 is required');
      this.gl = gl;
      this.range = Array.from(gl.getParameter(gl.ALIASED_POINT_SIZE_RANGE));
      this.point = this.program(VERT, POINT_FRAG);
      this.vao = gl.createVertexArray();
      gl.bindVertexArray(this.vao);
      this.slots = [
        { tex: gl.createTexture(), n: 0, ref: null },
        { tex: gl.createTexture(), n: 0, ref: null },
      ];
      this.a = 0;
      this.b = 0;
      this.mix = 0;
      this.targets = [];
      this.backend = 'Native WebGL2 (offline)';
    }
    program(v, f) {
      const gl = this.gl;
      const compile = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, '#version 300 es\n' + src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
        return s;
      };
      const vs = compile(gl.VERTEX_SHADER, v),
        fs = compile(gl.FRAGMENT_SHADER, f),
        p = gl.createProgram();
      gl.attachShader(p, vs);
      gl.attachShader(p, fs);
      gl.linkProgram(p);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(p));
      return { p, loc: {} };
    }
    loc(p, n) {
      return p.loc[n] ?? (p.loc[n] = this.gl.getUniformLocation(p.p, n));
    }
    target(w, h, depth) {
      const gl = this.gl,
        t = gl.createTexture(),
        f = gl.createFramebuffer();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      for (const n of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
        gl.texParameteri(gl.TEXTURE_2D, n, gl.LINEAR);
      for (const n of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
        gl.texParameteri(gl.TEXTURE_2D, n, gl.CLAMP_TO_EDGE);
      gl.bindFramebuffer(gl.FRAMEBUFFER, f);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
      let rb = null;
      if (depth) {
        rb = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
      }
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
        throw Error('Framebuffer incomplete');
      return { t, f, rb, w, h };
    }
    setup(d) {
      const key = [d.w, d.h, d.bw, d.bh].join(',');
      if (key === this.key) return;
      const gl = this.gl;
      for (const o of this.targets) {
        gl.deleteTexture(o.t);
        gl.deleteFramebuffer(o.f);
        if (o.rb) gl.deleteRenderbuffer(o.rb);
      }
      this.targets = [this.target(d.w, d.h, true)];
      this.key = key;
    }
    writeSlot(i, records, cache) {
      const gl = this.gl,
        o = this.slots[i],
        packed = gpuPack(records),
        n = packed.length / 4;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, o.tex);
      if (n !== o.n) {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, n, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, packed);
        for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER])
          gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
        for (const p of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T])
          gl.texParameteri(gl.TEXTURE_2D, p, gl.CLAMP_TO_EDGE);
        o.n = n;
      } else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, 1, gl.RGBA, gl.UNSIGNED_BYTE, packed);
      o.ref = cache ? records : null;
    }
    upload(records) {
      this.writeSlot(0, records, false);
      this.slots[1].ref = null;
      this.a = this.b = 0;
      this.mix = 0;
    }
    pair(a, b, m) {
      setPair(this, a, b, m);
    }
    bindTarget(o) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, o ? o.f : null);
      gl.viewport(0, 0, o ? o.w : this.canvas.width, o ? o.h : this.canvas.height);
    }
    render(records, t, d, direct = false, asset = null) {
      if (!direct) this.setup(d);
      const gl = this.gl,
        p = this.point,
        o = direct ? null : this.targets[0];
      this.bindTarget(o);
      if (!direct && this.depthKey !== this.key) {
        this.depthBits = gl.getFramebufferAttachmentParameter(
          gl.FRAMEBUFFER,
          gl.DEPTH_ATTACHMENT,
          gl.FRAMEBUFFER_ATTACHMENT_DEPTH_SIZE,
        );
        this.depthKey = this.key;
      }
      gl.bindVertexArray(this.vao);
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(gl.LESS);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.clearColor(0, 0, 0, 1);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      if (direct && asset) {
        this.swarm ||= SWMPlayer.createNativeSwarm(
          gl,
          this.program(SWMPlayer.INSTANCED_VERTEX, POINT_FRAG).p,
          this.range,
        );
        const m = app.camera.matrices(d.w, d.h, true);
        this.swarm.draw(
          asset,
          (state.clipPosition * 1000) / (asset.interval || 1000),
          cfg,
          d,
          state.grayMode,
          t,
          m,
        );
        return null;
      }
      gl.useProgram(p.p);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.slots[this.a].tex);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, this.slots[this.b].tex);
      gl.uniform1i(this.loc(p, 'uA'), 0);
      gl.uniform1i(this.loc(p, 'uB'), 1);
      const settings = asset?.config ?? cfg;
      const u = pointUniforms(t, d, this.range, records.length / 4, settings, asset?.gray, direct);
      u.uMix = this.mix;
      for (const k in u) {
        const v = u[k];
        const l = this.loc(p, k);
        if (v instanceof Float32Array) gl.uniformMatrix4fv(l, false, v);
        else if (Array.isArray(v)) gl.uniform2fv(l, v);
        else if (k === 'uSeed') gl.uniform1ui(l, v);
        else if (integerUniforms.has(k)) gl.uniform1i(l, v);
        else gl.uniform1f(l, v);
      }
      gl.drawArrays(gl.POINTS, 0, (records.length / 4) * (1 + settings.inner + settings.outer));
      if (!direct) this.output = o;
      return o;
    }
    read(out, buf) {
      const gl = this.gl;
      this.bindTarget(out);
      gl.readPixels(0, 0, out.w, out.h, gl.RGBA, gl.UNSIGNED_BYTE, buf);
    }
    resize(w, h) {
      if (this.canvas.width !== w || this.canvas.height !== h) {
        this.canvas.width = w;
        this.canvas.height = h;
      }
    }
  }

  class ThreeBackend {
    clearSWM() {
      this.stage?.clearSWM();
    }
    constructor(canvas, T) {
      this.T = T;
      this.canvas = canvas;
      this.renderer = new T.WebGLRenderer({
        canvas,
        alpha: false,
        antialias: false,
        depth: true,
        preserveDrawingBuffer: true,
      });
      this.renderer.autoClear = false;
      this.renderer.setPixelRatio(1);
      this.gl = this.renderer.getContext();
      this.range = Array.from(this.gl.getParameter(this.gl.ALIASED_POINT_SIZE_RANGE));
      this.camera = new T.Camera();
      this.clearColor = new T.Color(0);
      this.stageArgs = { settings: cfg, background: [0, 0, 0] };
      this.ps = new T.Scene();
      this.pu = { uA: { value: null }, uB: { value: null } };
      for (const [k, v] of Object.entries(pointUniforms(0, { w: 1, h: 1 }, this.range, 1)))
        this.pu[k] = { value: v instanceof Float32Array ? new T.Matrix4().fromArray(v) : v };
      this.pm = new T.RawShaderMaterial({
        glslVersion: T.GLSL3,
        vertexShader: VERT,
        fragmentShader: POINT_FRAG,
        uniforms: this.pu,
        transparent: false,
        blending: T.NoBlending,
        depthTest: true,
        depthWrite: true,
        depthFunc: T.LessDepth,
      });
      this.pg = new T.BufferGeometry();
      this.points = new T.Points(this.pg, this.pm);
      this.points.frustumCulled = false;
      this.ps.add(this.points);
      this.targets = [];
      this.slots = [
        { tex: null, ref: null },
        { tex: null, ref: null },
      ];
      this.a = 0;
      this.b = 0;
      this.mix = 0;
      this.backend = 'Three.js r' + T.REVISION;
    }
    target(w, h, depth) {
      const T = this.T;
      const rt = new T.WebGLRenderTarget(w, h, {
        minFilter: T.LinearFilter,
        magFilter: T.LinearFilter,
        depthBuffer: depth,
        stencilBuffer: false,
        type: T.UnsignedByteType,
        format: T.RGBAFormat,
      });
      rt.texture.generateMipmaps = false;
      return { rt, w, h, t: rt.texture };
    }
    setup(d) {
      const key = [d.w, d.h, d.bw, d.bh].join(',');
      if (key === this.key) return;
      for (const o of this.targets) o.rt.dispose();
      this.targets = [this.target(d.w, d.h, true)];
      this.key = key;
    }
    writeSlot(i, records, cache) {
      const T = this.T,
        o = this.slots[i],
        packed = gpuPack(records);
      if (!o.tex || o.tex.image.width !== packed.length / 4) {
        if (o.tex) o.tex.dispose();
        o.tex = new T.DataTexture(packed, packed.length / 4, 1, T.RGBAFormat, T.UnsignedByteType);
        o.tex.minFilter = o.tex.magFilter = T.NearestFilter;
        o.tex.generateMipmaps = false;
      } else o.tex.image.data.set(packed);
      o.tex.needsUpdate = true;
      o.ref = cache ? records : null;
    }
    upload(records) {
      this.writeSlot(0, records, false);
      this.slots[1].ref = null;
      this.a = this.b = 0;
      this.mix = 0;
    }
    pair(a, b, m) {
      setPair(this, a, b, m);
    }
    render(records, t, d, direct = false, asset = null) {
      if (direct && asset) {
        this.stage ||= SWMContainer.createContainer(this.T, this.canvas, {
          renderer: this.renderer,
          camera: app.camera,
        });
        this.stage.loadAsset(asset);
        const args = this.stageArgs;
        args.gray = state.grayMode;
        args.clipPosition = state.clipPosition;
        args.animTime = t;
        args.dims = d;
        return this.stage.renderFrame(args);
      }
      if (!direct) this.setup(d);
      const settings = asset?.config ?? cfg;
      const T = this.T,
        total = (records.length / 4) * (1 + settings.inner + settings.outer);
      if (total !== this.total) {
        this.pg.dispose();
        this.pg = new T.BufferGeometry();
        this.pg.setAttribute('position', new T.BufferAttribute(new Float32Array(total * 3), 3));
        this.points.geometry = this.pg;
        this.total = total;
      }
      const u = pointUniforms(t, d, this.range, records.length / 4, settings, asset?.gray, direct);
      for (const k in u) {
        const v = u[k];
        if (v instanceof Float32Array) this.pu[k].value.fromArray(v);
        else this.pu[k].value = v;
      }
      this.pu.uMix.value = this.mix;
      this.pu.uA.value = this.slots[this.a].tex;
      this.pu.uB.value = this.slots[this.b].tex;
      const o = direct ? null : this.targets[0];
      this.renderer.setRenderTarget(o ? o.rt : null);
      if (!direct && this.depthKey !== this.key) {
        this.depthBits = this.gl.getFramebufferAttachmentParameter(
          this.gl.FRAMEBUFFER,
          this.gl.DEPTH_ATTACHMENT,
          this.gl.FRAMEBUFFER_ATTACHMENT_DEPTH_SIZE,
        );
        this.depthKey = this.key;
      }
      this.renderer.setClearColor(this.clearColor, 1);
      this.renderer.state.buffers.depth.setMask(true);
      this.renderer.clear(true, true, false);
      this.renderer.render(this.ps, this.camera);
      if (!direct) this.output = o;
      return o;
    }
    read(out, buf) {
      this.renderer.readRenderTargetPixels(out.rt, 0, 0, out.w, out.h, buf);
    }
    resize(w, h) {
      if (this.canvas.width !== w || this.canvas.height !== h) this.renderer.setSize(w, h, false);
    }
  }

  function setPair(g, a, b, m) {
    let ai = g.slots.findIndex((o) => o.ref === a),
      bi = g.slots.findIndex((o) => o.ref === b);
    if (ai < 0) {
      ai = bi === 0 ? 1 : 0;
      g.writeSlot(ai, a, true);
    }
    if (a === b) bi = ai;
    else if (bi < 0) {
      bi = 1 - ai;
      g.writeSlot(bi, b, true);
    }
    g.a = ai;
    g.b = bi;
    g.mix = m;
  }

  let previewLimit = 0;

  const previewSize = { w: 1, h: 1, bw: 1, bh: 1 };

  function previewDimensions(size = {}) {
    const view = $('view');
    const aspect = state.sourceW / state.sourceH,
      cssW =
        state.videoCrop || app.editorTimeline
          ? Math.max(1, view.clientWidth)
          : view.parentElement.clientWidth || 640,
      dpr = window.devicePixelRatio || 1;
    const max =
      previewLimit ||
      (state.backend
        ? (previewLimit = Math.min(
            4096,
            state.backend.gl.getParameter(state.backend.gl.MAX_RENDERBUFFER_SIZE),
          ))
        : 4096);
    const w = Math.max(1, Math.round(Math.min(cssW * dpr, max, max * aspect))),
      h = Math.max(1, Math.round(w / aspect));
    size.w = size.bw = w;
    size.h = size.bh = h;
    return size;
  }

  function redraw(t = state.time) {
    if (!state.backend) return;
    const d = previewDimensions(previewSize);
    state.backend.resize(d.w, d.h);
    const pair = !state.baking && state.previewPair;
    const asset = !state.baking && state.playbackAsset;
    if (pair && !asset) state.backend.pair(pair.a, pair.b, pair.mix);
    const animationTime = asset?.interval ? state.clipPosition + (state.clipPlaying ? 0 : t) : t;
    state.backend.render(asset ? asset.frames[0].data : state.records, animationTime, d, true, asset || null);
    $('renderDim').textContent = `${d.w} × ${d.h} native · ${state.grayMode ? 'gray8' : 'rgb565'}`;
    drawCenters();
    state.dirty = false;
  }

  function drawCenters() {
    const view = $('view');
    const records = state.showCenters ? app.timeline.centerRecords() : null;
    app.camera.drawOverlay($('overlay'), view.width, view.height, records, cfg);
  }

  function tick(now) {
    requestAnimationFrame(tick);
    if (state.baking || state.extracting || !state.backend) {
      state.lastClock = now;
      return;
    }
    const delta = state.lastClock ? Math.max(0, (now - state.lastClock) / 1000) : 0;
    state.lastClock = now;
    app.camera.step(Math.min(0.1, delta));
    if (state.playing && !(state.playbackAsset && state.clipPlaying)) state.time += Math.min(0.1, delta);
    if (state.clipPlaying) {
      state.clipPosition += delta;
      const end = app.timeline.clipDuration();
      if (state.clipPosition >= end) {
        if ($('loopClip').checked) state.clipPosition %= end;
        else {
          state.clipPosition = end;
          state.clipPlaying = false;
          app.timeline.updateClipUI();
        }
      }
      app.timeline.applyTimeline();
    }
    if (
      state.dirty ||
      ((state.playing || state.clipPlaying) && now - state.lastDraw >= 1000 / cfg.previewFPS)
    ) {
      state.lastDraw = now;
      redraw(state.time);
      if ($('phase')) {
        $('phase').value = state.time % 20;
        $('phaseVal').textContent = (state.time % 20).toFixed(2);
      }
    }
  }

  app.renderer = {
    dimensions,
    NativeBackend,
    ThreeBackend,
    previewDimensions,
    redraw,
    drawCenters,
    tick,
  };
})(SwarmBaker);
