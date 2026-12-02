// WebGL backends, shaders, and the animated preview.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $ } = app.util;

  const VERT = `precision highp float; precision highp int;
uniform sampler2D uA; uniform sampler2D uB; uniform int uCount; uniform int uInner; uniform int uOuter; uniform uint uSeed;
uniform vec2 uDims; uniform vec2 uPointRange; uniform float uMaxRadius,uCore,uInnerSize,uOuterSize,uInnerRad,uOuterRad,uSpread,uTime,uMix,uSpeed,uAmp,uPulse,uTurns; uniform int uMode,uArms;
uniform mat4 uView,uProj; uniform int uOffAxis; uniform float uBaseDist,uDepthSpread,uTanHalfFov,uNear;
out vec3 vColor;
uint hash(uint x){x^=x>>16u;x*=0x7feb352du;x^=x>>15u;x*=0x846ca68bu;x^=x>>16u;return x;}
float rand(uint x){return float(hash(x)&0x00ffffffu)/16777216.0;}
vec4 bytes(sampler2D s,int x){return floor(texelFetch(s,ivec2(x,0),0)*255.0+0.5);}
void main(){int id=gl_VertexID;int b=id%uCount;int p=id/uCount;
vec4 axy=bytes(uA,b*3),bxy=bytes(uB,b*3);vec4 ar=bytes(uA,b*3+1),br=bytes(uB,b*3+1);vec4 meta=bytes(uA,b*3+2);
vec2 ac=vec2(axy.x+axy.y*256.,axy.z+axy.w*256.)/65535.;vec2 bc=vec2(bxy.x+bxy.y*256.,bxy.z+bxy.w*256.)/65535.;
float ra=ar.x,rb=br.x;vec3 ca=ar.yzw/255.,cb=br.yzw/255.;float span=max(1.,mod(meta.y,32.));float f=clamp((meta.x+uMix)/span,0.,1.);bool teleport=meta.y>=32.;
if(teleport&&ra>0.&&rb>0.){if(f<1./3.){f*=3.;rb=0.;}else if(f<2./3.){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;return;}else{f=(f-2./3.)*3.;ra=0.;}}
else if(ra>0.&&rb==0.){f=clamp(f*span,0.,1.);}else if(ra==0.&&rb>0.){f=clamp(f*span-(span-1.),0.,1.);}
if(ra==0.){ac=bc;ca=cb;}if(rb==0.){bc=ac;cb=ca;}float radius=mix(ra,rb,f)/255.;vec2 centerNorm=mix(ac,bc,f);vColor=mix(ca,cb,f);
if(radius<=0.||all(equal(vColor,vec3(0.)))){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;return;}
uint bs=hash(uint(b)^uSeed);uint ps=hash(bs^uint(p)*0x9e3779b9u);float phase=rand(bs)*6.2831853;float ph=rand(ps)*6.2831853;float t=uTime*uSpeed;float r=0.;float theta=0.;float sizeRatio=uCore;float fr=0.;bool core=p==0;
if(!core){bool inner=p<=uInner;int j=inner?p-1:p-uInner-1;int n=inner?uInner:uOuter;fr=(float(j)+.5)/max(float(n),1.);r=inner?sqrt(fr)*uInnerRad:sqrt(mix(uInnerRad*uInnerRad,uOuterRad*uOuterRad,fr));theta=float(j)*2.39996323+phase+(rand(ps+11u)-.5)*.34;sizeRatio=inner?uInnerSize:uOuterSize;sizeRatio*=.8+.4*rand(ps+29u);}
vec2 off=vec2(0.);if(!core){if(uMode==1){float arm=float((p-1)%max(uArms,1));theta=phase+arm*6.2831853/float(max(uArms,1))+r*uTurns*6.2831853+t*(.6+.55/(.35+r))+(rand(ps+7u)-.5)*.45;r*=1.+uAmp*.4*sin(t*.9+ph);}else if(uMode==2){r*=1.+uPulse*sin(t*2.+phase);theta+=uAmp*.4*sin(t+ph);}else if(uMode==3){theta+=uAmp*(1.7*sin(t*(.5+rand(ps+17u))+ph)+.7*sin(t*2.1-ph));r*=1.+uAmp*.65*sin(t*1.4+ph);}else{theta+=uAmp*.7*sin(t*1.4+ph);r*=1.+uAmp*.5*sin(t*.91+ph);}off=vec2(cos(theta),sin(theta))*r*uSpread;}else if(uMode==2){sizeRatio*=1.+uPulse*.28*sin(t*2.+phase);}
float shortSide=min(uDims.x,uDims.y);float radiusPx=radius*uMaxRadius*shortSide;vec2 d=off*radiusPx;vec2 center=vec2(centerNorm.x,1.-centerNorm.y)*uDims;vec2 xy=(center+d)/uDims*2.-1.;float diameter=2.*radiusPx*sizeRatio;if(diameter<.35){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;return;}
float priority=(float(id)+.5)/float(max(uCount*(1+uInner+uOuter),1));
// Use the original rasterization and depth ordering at Home and when scoring the fit.
if(uOffAxis==0){
  gl_Position=vec4(xy,.9-1.8*priority,1.);
  gl_PointSize=clamp(diameter,uPointRange.x,uPointRange.y);
  return;
}
float zRef=uBaseDist+(1.-priority)*uDepthSpread;
vec2 plane=zRef*uTanHalfFov*vec2(uDims.x/uDims.y,1.);
vec4 viewPos=uView*vec4(xy*plane,-zRef,1.);
if(viewPos.z>=-uNear){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;return;}
float scaledDiameter=diameter*zRef/-viewPos.z;
if(scaledDiameter<.35){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;return;}
gl_Position=uProj*viewPos;
// Keep priority stable for coincident points on the zero-depth plane.
if(uDepthSpread==0.)gl_Position.z+=.0001*(1.-priority)*gl_Position.w;
gl_PointSize=clamp(scaledDiameter,uPointRange.x,uPointRange.y);}
`;

  const POINT_FRAG = `precision highp float; uniform int uShape,uGray; in vec3 vColor; out vec4 fragColor; void main(){if(uShape==1){vec2 p=gl_PointCoord-.5;if(dot(p,p)>.25)discard;}fragColor=vec4(uGray==1?vec3(dot(vColor,vec3(.2126,.7152,.0722))):vColor,1.);}`;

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

  function pointUniforms(t, d, range, count, cfg = state.cfg, gray = state.grayMode, direct = false) {
    const camera = app.camera.matrices(d.w, d.h, direct);
    return {
      uOffAxis: Number(camera.enabled),
      uView: camera.view,
      uProj: camera.projection,
      uBaseDist: app.camera.baseDistance,
      uDepthSpread: camera.depth,
      uTanHalfFov: camera.tanHalfFov,
      uNear: app.camera.near,
      uCount: count,
      uInner: cfg.inner,
      uOuter: cfg.outer,
      uSeed: cfg.seed >>> 0,
      uDims: [d.w, d.h],
      uPointRange: range,
      uMaxRadius: cfg.maxRadius,
      uCore: cfg.core,
      uInnerSize: cfg.innerSize,
      uOuterSize: cfg.outerSize,
      uInnerRad: Math.min(cfg.innerRad, cfg.outerRad),
      uOuterRad: cfg.outerRad,
      uSpread: cfg.spread,
      uTime: t,
      uMix: 0,
      uSpeed: cfg.speed,
      uAmp: cfg.amp,
      uPulse: cfg.pulse,
      uTurns: cfg.turns,
      uMode: cfg.motion,
      uArms: cfg.arms,
      uShape: cfg.shape,
      uGray: gray ? 1 : 0,
    };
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
      gl.clearColor(...app.images.quantBG(), 1);
      gl.clearDepth(1);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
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
      for (const [k, v] of Object.entries(u)) {
        const l = this.loc(p, k);
        if (v instanceof Float32Array) gl.uniformMatrix4fv(l, false, v);
        else if (Array.isArray(v)) gl.uniform2fv(l, v);
        else if (k === 'uSeed') gl.uniform1ui(l, v);
        else if (['uCount', 'uInner', 'uOuter', 'uMode', 'uArms', 'uShape', 'uGray', 'uOffAxis'].includes(k))
          gl.uniform1i(l, v);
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
      for (const [k, v] of Object.entries(
        pointUniforms(t, d, this.range, records.length / 4, settings, asset?.gray, direct),
      )) {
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
      this.renderer.setClearColor(new T.Color().setRGB(...app.images.quantBG()), 1);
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

  function previewDimensions() {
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
    return { w, h, bw: w, bh: h };
  }

  function redraw(t = state.time) {
    if (!state.backend) return;
    const d = previewDimensions();
    state.backend.resize(d.w, d.h);
    const pair = !state.baking && state.previewPair;
    const asset = pair && state.playbackAsset;
    if (pair) state.backend.pair(pair.a, pair.b, pair.mix);
    const animationTime = asset ? state.clipPosition + (state.clipPlaying ? 0 : t) : t;
    state.backend.render(asset ? pair.a : state.records, animationTime, d, true, asset);
    $('renderDim').textContent = `${d.w} × ${d.h} native · ${state.grayMode ? 'gray8' : 'rgb565'}`;
    drawCenters();
    state.dirty = false;
  }

  function drawCenters() {
    const view = $('view');
    const pair = !state.baking && state.previewPair;
    const records = state.showCenters ? (pair ? app.stagger.playbackRecords(pair) : state.records) : null;
    const settings = (pair && state.playbackAsset?.config) || cfg;
    app.camera.drawOverlay($('overlay'), view.width, view.height, records, settings);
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
