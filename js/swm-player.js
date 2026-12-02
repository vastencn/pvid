// Standalone SWM binary parser and texture-free particle instance player.
'use strict';

globalThis.SWMPlayer = (() => {
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const q12 = (v) => Math.round((Math.round((clamp(v, 0, 65535) * 4095) / 65535) * 65535) / 4095);
  const parameterRanges = {
    core: [0, 2],
    innerSize: [0, 1],
    outerSize: [0, 1],
    innerRad: [0, 2],
    outerRad: [0, 3],
    spread: [0, 3],
    amp: [0, 1],
    speed: [0, 10],
    pulse: [0, 1],
    turns: [0, 8],
    maxRadius: [0.01, 2],
  };
  const from565 = (color) =>
    (Math.round(((color >> 11) * 255) / 31) << 16) |
    (Math.round((((color >> 5) & 63) * 255) / 63) << 8) |
    Math.round(((color & 31) * 255) / 31);

  const SWARM_BODY = `if(teleport&&ra>0.&&rb>0.){if(f<1./3.){f*=3.;rb=0.;}else if(f<2./3.){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=1.;return;}else{f=(f-2./3.)*3.;ra=0.;}}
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
if(uDepthWobble>0.){
  float harmonic=65.+floor(float(ps&255u)*(70./255.)+.5);
  float phase=uWobblePhase*harmonic+ph+dot(centerNorm,vec2(5.,3.));
  zRef=max(uNear*2.,zRef+uDepthWobble*sin(phase));
}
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

  const BAKER_VERTEX = `precision highp float; precision highp int;
uniform sampler2D uA; uniform sampler2D uB; uniform int uCount; uniform int uInner; uniform int uOuter; uniform uint uSeed;
uniform vec2 uDims; uniform vec2 uPointRange; uniform float uMaxRadius,uCore,uInnerSize,uOuterSize,uInnerRad,uOuterRad,uSpread,uTime,uMix,uSpeed,uAmp,uPulse,uTurns; uniform int uMode,uArms;
uniform mat4 uView,uProj; uniform int uOffAxis; uniform float uBaseDist,uDepthSpread,uDepthWobble,uWobblePhase,uTanHalfFov,uNear;
out vec3 vColor;
uint hash(uint x){x^=x>>16u;x*=0x7feb352du;x^=x>>15u;x*=0x846ca68bu;x^=x>>16u;return x;}
float rand(uint x){return float(hash(x)&0x00ffffffu)/16777216.0;}
vec4 bytes(sampler2D s,int x){return floor(texelFetch(s,ivec2(x,0),0)*255.0+0.5);}
void main(){int id=gl_VertexID;int b=id%uCount;int p=id/uCount;
vec4 axy=bytes(uA,b*3),bxy=bytes(uB,b*3);vec4 ar=bytes(uA,b*3+1),br=bytes(uB,b*3+1);vec4 meta=bytes(uA,b*3+2);
vec2 ac=vec2(axy.x+axy.y*256.,axy.z+axy.w*256.)/65535.;vec2 bc=vec2(bxy.x+bxy.y*256.,bxy.z+bxy.w*256.)/65535.;
float ra=ar.x,rb=br.x;vec3 ca=ar.yzw/255.,cb=br.yzw/255.;float span=max(1.,mod(meta.y,32.));float f=clamp((meta.x+uMix)/span,0.,1.);bool teleport=meta.y>=32.;
${SWARM_BODY}
`;

  const POINT_FRAG = `precision highp float; uniform int uShape,uGray; in vec3 vColor; out vec4 fragColor; void main(){if(uShape==1){vec2 p=gl_PointCoord-.5;if(dot(p,p)>.25)discard;}fragColor=vec4(uGray==1?vec3(dot(vColor,vec3(.2126,.7152,.0722))):vColor,1.);}`;

  const INSTANCED_VERTEX = `precision highp float; precision highp int;
in uvec4 aBlob; uniform float uFrameCursor; uniform int uCount; uniform int uInner; uniform int uOuter; uniform uint uSeed;
uniform vec2 uDims; uniform vec2 uPointRange; uniform float uMaxRadius,uCore,uInnerSize,uOuterSize,uInnerRad,uOuterRad,uSpread,uTime,uSpeed,uAmp,uPulse,uTurns; uniform int uMode,uArms;
uniform mat4 uView,uProj; uniform int uOffAxis; uniform float uBaseDist,uDepthSpread,uDepthWobble,uWobblePhase,uTanHalfFov,uNear;
out vec3 vColor;
uint hash(uint x){x^=x>>16u;x*=0x7feb352du;x^=x>>15u;x*=0x846ca68bu;x^=x>>16u;return x;}
float rand(uint x){return float(hash(x)&0x00ffffffu)/16777216.0;}
uniform int uEncodedGray;
vec2 xy(uint v){return vec2(v&65535u,v>>16u)/65535.;}
vec3 unpackColor(uint v){
  if(uEncodedGray==1)return vec3(float(v&255u)/255.);
  return floor(vec3(float((v>>11u)&31u)/31.,float((v>>5u)&63u)/63.,float(v&31u)/31.)*255.+.5)/255.;
}
void main(){
  int b=gl_InstanceID,p=gl_VertexID,id=p*uCount+b;
  uint meta=aBlob.w>>16u;
  float span=float((meta>>10u)&31u);
  bool teleport=(meta&32768u)!=0u;
  vec2 ac=xy(aBlob.x),bc=xy(aBlob.y);
  float ra=float(aBlob.z&255u),rb=float((aBlob.z>>8u)&255u);
  vec3 ca=unpackColor(aBlob.z>>16u),cb=unpackColor(aBlob.w&65535u);
  float elapsed=mod(uFrameCursor-float(meta&1023u),1024.);
  float f=clamp(elapsed/max(1.,span),0.,1.);
  // Zero span is a lossless static record, including the decoded RGB888 color.
  if(span==0.){
    bc=ac;rb=ra;span=1.;f=0.;
    ca=vec3((aBlob.y>>16u)&255u,(aBlob.y>>8u)&255u,aBlob.y&255u)/255.;
    cb=ca;
  }
${SWARM_BODY}
`;

  function blobSpan(i, n, minG, maxG, nf) {
    if (nf <= 1) return 1;
    const cap = Math.min(31, Math.max(1, nf - 1));
    const lo = clamp(minG, 1, cap),
      hi = clamp(Math.max(lo, maxG), lo, cap);
    if (lo === hi || n <= 1) return lo;
    const t = i / (n - 1);
    return clamp(Math.round(hi + (lo - hi) * Math.pow(t, 0.75)), lo, hi);
  }

  function scheduled(i, frame, minG, maxG, nf, n) {
    if (frame === 0 || frame === nf - 1) return true;
    const g = blobSpan(i, n, minG, maxG, nf);
    return frame >= g && i % g === (frame - g) % g;
  }

  function legacyScheduled(i, f, g) {
    return f === 0 || i % g === (f - 1) % g;
  }

  function storedCount(n, nf, minG, maxG, legacy = false) {
    if (nf <= 1) return n;
    let count = n;
    for (let f = 1; f < nf; f++) {
      if (!legacy && f === nf - 1) {
        count += n;
        continue;
      }
      for (let i = 0; i < n; i++) {
        if (legacy) {
          if (legacyScheduled(i, f, minG)) count++;
        } else if (scheduled(i, f, minG, maxG, nf, n)) count++;
      }
    }
    return count;
  }

  function startOfTarget(i, end, minG, maxG, nf, n) {
    for (let f = end - 1; f > 0; f--) if (scheduled(i, f, minG, maxG, nf, n)) return f;
    const g = blobSpan(i, n, minG, maxG, nf);
    return Math.min(i % g, end - 1);
  }

  function parseSWM(bytes) {
    const a = ArrayBuffer.isView(bytes)
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
    const v = new DataView(a.buffer, a.byteOffset, a.byteLength);
    const magic = String.fromCharCode(...a.subarray(0, 4)),
      legacy = magic === 'SWM1',
      v2 = magic === 'SWM2',
      v3 = magic === 'SWM3',
      v4 = magic === 'SWM4',
      gray = v4 && a[78] === 1;
    if (a.length < 96 || (!legacy && !v2 && !v3 && !v4)) throw Error('Not a SWM asset');
    const u16 = (o) => v.getUint16(o, true),
      u32 = (o) => v.getUint32(o, true),
      f = (o) => v.getFloat32(o, true);
    const nf = u32(20),
      dt = u32(24),
      groups = legacy ? 1 : u32(92);
    const rawMax = v4 && u16(76) > 0 ? u16(76) : groups;
    const maxGroups = v3 || v4 ? Math.max(groups, rawMax) : groups;
    if (
      groups < 1 ||
      groups > 31 ||
      maxGroups < groups ||
      maxGroups > 31 ||
      u16(4) !== (legacy ? 1 : v2 ? 2 : v3 ? 3 : 4) ||
      u16(6) !== 96 ||
      !nf ||
      nf > 2000 ||
      (nf > 1 && !dt)
    )
      throw Error('Invalid SWM keyframe header');
    let n = u16(12),
      w = u16(8),
      h = u16(10),
      rw = u16(80),
      rh = u16(82),
      bw = u16(84),
      bh = u16(86);
    const expectedStored = storedCount(n, nf, groups, maxGroups, v2);
    if (
      n < 1 ||
      n > 1024 ||
      u16(14) > 128 ||
      u16(16) > 256 ||
      a.length !== 96 + (legacy ? n * 8 * nf : (v4 ? (gray ? 6 : 7) : 10) * expectedStored) ||
      !w ||
      !h ||
      !rw ||
      !rh ||
      !bw ||
      !bh ||
      rw > 512 ||
      rh > 1024 ||
      bw > 512 ||
      bh > 1024 ||
      a[18] > 3 ||
      a[19] > 1 ||
      a[78] > (v4 ? 1 : 2) ||
      a[79] < 1 ||
      a[79] > 12
    )
      throw Error('Invalid or unsupported dimensions, particle counts or mode');
    let next = {
      count: n,
      inner: u16(14),
      outer: u16(16),
      motion: a[18],
      shape: a[19],
      seed: u32(28),
      background: '#000000',
      blurMode: 0,
      arms: a[79],
      renderW: rw,
      blurScale: 1,
    };
    for (const [o, k] of [
      [32, 'core'],
      [36, 'innerSize'],
      [40, 'outerSize'],
      [44, 'innerRad'],
      [48, 'outerRad'],
      [52, 'spread'],
      [56, 'amp'],
      [60, 'speed'],
      [64, 'pulse'],
      [68, 'turns'],
      [88, 'maxRadius'],
    ]) {
      const val = f(o);
      const [min, max] = parameterRanges[k];
      if (!Number.isFinite(val) || val < min - 1e-5 || val > max + 1e-5) throw Error('Invalid ' + k);
      next[k] = clamp(val, min, max);
    }
    const depth = f(72);
    if (!Number.isFinite(depth)) throw Error('Invalid SWM depth');
    next.depthSpread = v4 && (depth > 0 || Object.is(depth, -0)) ? clamp(Math.abs(depth), 0, 10) : 2.2;
    next.blurRadius = 0;
    let off = 96;
    const decoded = [],
      decodedFlags = [];
    for (let j = 0; j < nf; j++) {
      const data = j ? decoded[j - 1].slice() : new Uint32Array(n * 4),
        flags = new Uint8Array(n);
      for (let i = 0; i < n; i++) {
        if (!(v3 || v4 ? scheduled(i, j, groups, maxGroups, nf, n) : legacyScheduled(i, j, groups))) continue;
        const k = i * 4;
        let x, y, r, c;
        if (v4) {
          const xx = u16(off),
            yy = u16(off + 2);
          flags[i] = xx >> 12;
          if (flags[i] > 1 || yy >> 12) throw Error('Unsupported transition flags');
          x = Math.round(((xx & 4095) * 65535) / 4095);
          y = Math.round(((yy & 4095) * 65535) / 4095);
          r = a[off + 4];
          c = gray ? a[off + 5] * 0x010101 : from565(u16(off + 5));
          off += gray ? 6 : 7;
        } else {
          let q;
          if (legacy) {
            x = a[off] * 257;
            y = a[off + 1] * 257;
            q = off + 2;
            off += 8;
          } else {
            const xx = u16(off),
              yy = u16(off + 2);
            if (v3) {
              flags[i] = xx >> 12;
              if (flags[i] > 1 || yy >> 12) throw Error('Unsupported transition flags');
              x = Math.round(((xx & 4095) * 65535) / 4095);
              y = Math.round(((yy & 4095) * 65535) / 4095);
            } else {
              x = q12(xx);
              y = q12(yy);
            }
            q = off + 4;
            off += 10;
          }
          r = Math.round((Math.sqrt(a[q] * a[q + 1]) * a[q + 5]) / 255);
          c = from565(u16(q + 2));
        }
        data.set([x, y, c ? r : 0, c], k);
      }
      decoded.push(data);
      decodedFlags.push(flags);
    }
    const frames = decoded.map((data, i) => ({
      at: (i * dt) / 1000,
      img: null,
      imgColor: null,
      imgGray: null,
      paint: null,
      data,
      flags: decodedFlags[i],
      error: null,
    }));
    return {
      frames,
      interval: dt,
      gray,
      config: next,
      width: w,
      height: h,
      renderHeight: rh,
      bakedGroups: v3 || v4 ? groups : 1,
      bakedMaxGroups: v3 || v4 ? maxGroups : 1,
      intervalCache: null,
    };
  }

  function scheduleFor(asset) {
    const { frames, bakedGroups: groups, bakedMaxGroups: maxGroups } = asset;
    const nf = frames.length,
      n = asset.config.count;
    const ends = frames.map(() => new Uint16Array(n));
    for (let id = 0; id < n; id++) {
      let next = nf;
      for (let f = nf - 1; f >= 0; f--) {
        ends[f][id] = next;
        if (scheduled(id, f, groups, maxGroups, nf, n)) next = f;
      }
    }
    return ends;
  }

  function createInstances() {
    let asset,
      ends,
      frame = -1,
      cursor = 0;
    let data = new Uint32Array(0),
      dirtyStart = Infinity,
      dirtyEnd = 0;
    const xy = (record, i) => (record[i] | (record[i + 1] << 16)) >>> 0;
    const rgb565 = (rgb) =>
      (Math.round(((rgb >>> 16) * 31) / 255) << 11) |
      (Math.round((((rgb >>> 8) & 255) * 63) / 255) << 5) |
      Math.round(((rgb & 255) * 31) / 255);

    function put(offset, a, b, c, d) {
      if (data[offset] === a && data[offset + 1] === b && data[offset + 2] === c && data[offset + 3] === d)
        return;
      data[offset] = a;
      data[offset + 1] = b;
      data[offset + 2] = c;
      data[offset + 3] = d;
      dirtyStart = Math.min(dirtyStart, offset);
      dirtyEnd = Math.max(dirtyEnd, offset + 4);
    }

    function seek(frameCursor) {
      if (!asset) return;
      const {
        frames,
        config: { count },
        bakedGroups,
        bakedMaxGroups,
        gray,
      } = asset;
      const nf = frames.length;
      cursor = clamp(Number.isFinite(frameCursor) ? frameCursor : 0, 0, nf - 1);
      const f = Math.floor(cursor);
      if (frame === f) return;
      frame = f;
      const color = gray ? (rgb) => rgb & 255 : rgb565;
      for (let id = 0; id < count; id++) {
        const k = id * 4,
          end = ends[f][id];
        if (end === nf) {
          const record = frames[f].data;
          put(k, xy(record, k), record[k + 3], record[k + 2], 0);
          continue;
        }
        const start = startOfTarget(id, end, bakedGroups, bakedMaxGroups, nf, count);
        const a = frames[start].data;
        if (f < start) {
          put(k, xy(a, k), a[k + 3], a[k + 2], 0);
          continue;
        }
        const b = frames[end].data;
        // A mounted span is at most 31 frames long, so its start can wrap every 1024 frames.
        const meta = (start & 1023) | ((end - start) << 10) | ((frames[end].flags[id] ? 1 : 0) << 15);
        put(
          k,
          xy(a, k),
          xy(b, k),
          (a[k + 2] | (b[k + 2] << 8) | (color(a[k + 3]) << 16)) >>> 0,
          (color(b[k + 3]) | (meta << 16)) >>> 0,
        );
      }
    }

    function reserve(size) {
      if (size === data.length) return;
      data = new Uint32Array(size);
      dirtyStart = 0;
      dirtyEnd = size;
    }

    return {
      get data() {
        return data;
      },
      get asset() {
        return asset;
      },
      get cursor() {
        return cursor;
      },
      loadAsset(next) {
        if (next === asset) return;
        asset = next;
        ends = scheduleFor(asset);
        reserve(asset.config.count * 4);
        frame = -1;
        seek(0);
      },
      uploadRawRecords(records) {
        asset = null;
        ends = null;
        frame = -1;
        cursor = 0;
        reserve(records.length);
        for (let k = 0; k < records.length; k += 4) put(k, xy(records, k), records[k + 3], records[k + 2], 0);
      },
      seek,
      clear() {
        asset = undefined;
        ends = undefined;
        frame = -1;
      },
      takeDirtyRange() {
        if (dirtyEnd <= dirtyStart) return null;
        const range = [dirtyStart, dirtyEnd];
        dirtyStart = Infinity;
        dirtyEnd = 0;
        return range;
      },
    };
  }

  const identity = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const wobbleRate = 1.35 / 100;
  const wobblePeriod = (2 * Math.PI) / wobbleRate;

  function wobbleUniforms(settings, animTime, offAxis) {
    const amplitude = offAxis ? (settings.depthWobble ?? 0) : 0;
    // Integer per-dot harmonics make every particle continuous across the same phase wrap.
    const time = amplitude > 0 ? animTime % wobblePeriod : 0;
    return {
      uDepthWobble: amplitude,
      uWobblePhase: (time < 0 ? time + wobblePeriod : time) * wobbleRate,
    };
  }

  function uniforms(settings, dims, gray, animTime, camera, range, instances) {
    const c = settings;
    return {
      uCount: instances.data.length / 4,
      uInner: c.inner,
      uOuter: c.outer,
      uSeed: c.seed >>> 0,
      uMode: c.motion,
      uArms: c.arms,
      uShape: c.shape,
      uGray: Number(gray),
      uEncodedGray: Number(instances.asset?.gray || false),
      uDims: [dims.w, dims.h],
      uPointRange: range,
      uMaxRadius: c.maxRadius,
      uCore: c.core,
      uInnerSize: c.innerSize,
      uOuterSize: c.outerSize,
      uInnerRad: Math.min(c.innerRad, c.outerRad),
      uOuterRad: c.outerRad,
      uSpread: c.spread,
      uTime: animTime,
      uFrameCursor: instances.cursor,
      uSpeed: c.speed,
      uAmp: c.amp,
      uPulse: c.pulse,
      uTurns: c.turns,
      uOffAxis: Number(camera?.enabled || false),
      uView: camera?.view || identity,
      uProj: camera?.projection || identity,
      uBaseDist: camera?.baseDist ?? 2,
      uDepthSpread: camera?.depth ?? 0,
      ...wobbleUniforms(c, animTime, camera?.enabled),
      uTanHalfFov: camera?.tanHalfFov ?? 0,
      uNear: camera?.near ?? 0.04,
    };
  }

  function createSwarm(T, pointRange = [1, 256]) {
    const instances = createInstances();
    const values = {};
    const material = new T.RawShaderMaterial({
      glslVersion: T.GLSL3,
      vertexShader: INSTANCED_VERTEX,
      fragmentShader: POINT_FRAG,
      uniforms: values,
      blending: T.NoBlending,
      depthTest: true,
      depthWrite: true,
      depthFunc: T.LessDepth,
    });
    const object = new T.Points(new T.InstancedBufferGeometry(), material);
    object.frustumCulled = false;
    const positions = new T.BufferAttribute(new Float32Array(385 * 3), 3);
    let attr;
    function syncUniforms(settings, dims, gray, animTime, camera) {
      const data = instances.data;
      const dots = 1 + settings.inner + settings.outer;
      const rebuild = attr?.array !== data || object.geometry.getAttribute('position')?.count < dots;
      if (rebuild) {
        object.geometry.dispose();
        const geometry = new T.InstancedBufferGeometry();
        // Positions let Three.js determine the vertex count. The shader uses gl_VertexID.
        geometry.setAttribute(
          'position',
          dots <= positions.count ? positions : new T.BufferAttribute(new Float32Array(dots * 3), 3),
        );
        attr = new T.InstancedBufferAttribute(data, 4);
        attr.gpuType = T.IntType;
        attr.setUsage(T.DynamicDrawUsage);
        geometry.setAttribute('aBlob', attr);
        object.geometry = geometry;
      }
      object.geometry.instanceCount = data.length / 4;
      object.geometry.setDrawRange(0, dots);
      const dirty = instances.takeDirtyRange();
      if (dirty && !rebuild) {
        let [start, end] = dirty;
        for (const range of attr.updateRanges) {
          start = Math.min(start, range.start);
          end = Math.max(end, range.start + range.count);
        }
        attr.clearUpdateRanges();
        attr.addUpdateRange(start, end - start);
        attr.needsUpdate = true;
      }
      for (const [key, value] of Object.entries(
        uniforms(settings, dims, gray, animTime, camera, pointRange, instances),
      )) {
        const entry =
          values[key] || (values[key] = { value: value instanceof Float32Array ? new T.Matrix4() : value });
        if (value instanceof Float32Array) entry.value.fromArray(value);
        else entry.value = value;
      }
    }
    return {
      object,
      get asset() {
        return instances.asset;
      },
      loadAsset: instances.loadAsset,
      clear: instances.clear,
      seekFrame: instances.seek,
      uploadRawRecords: instances.uploadRawRecords,
      syncUniforms,
      dispose() {
        object.geometry.dispose();
        material.dispose();
      },
    };
  }

  function createNativeSwarm(gl, program, pointRange) {
    const instances = createInstances();
    const vao = gl.createVertexArray(),
      buffer = gl.createBuffer();
    const attrib = gl.getAttribLocation(program, 'aBlob');
    const locations = new Map();
    const ints = new Set([
      'uCount',
      'uInner',
      'uOuter',
      'uMode',
      'uArms',
      'uShape',
      'uGray',
      'uEncodedGray',
      'uOffAxis',
    ]);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(attrib);
    gl.vertexAttribIPointer(attrib, 4, gl.UNSIGNED_INT, 16, 0);
    gl.vertexAttribDivisor(attrib, 1);
    let allocated = null;
    return {
      clear: instances.clear,
      draw(asset, frameCursor, settings, dims, gray, animTime, camera) {
        instances.loadAsset(asset);
        instances.seek(frameCursor);
        const data = instances.data,
          dirty = instances.takeDirtyRange();
        gl.bindVertexArray(vao);
        if (dirty || allocated !== data) {
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          if (allocated !== data) {
            gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
            allocated = data;
          } else {
            const [start, end] = dirty;
            gl.bufferSubData(gl.ARRAY_BUFFER, start * 4, data, start, end - start);
          }
        }
        gl.useProgram(program);
        for (const [key, value] of Object.entries(
          uniforms(settings, dims, gray, animTime, camera, pointRange, instances),
        )) {
          if (!locations.has(key)) locations.set(key, gl.getUniformLocation(program, key));
          const location = locations.get(key);
          if (value instanceof Float32Array) gl.uniformMatrix4fv(location, false, value);
          else if (Array.isArray(value)) gl.uniform2fv(location, value);
          else if (key === 'uSeed') gl.uniform1ui(location, value);
          else if (ints.has(key)) gl.uniform1i(location, value);
          else gl.uniform1f(location, value);
        }
        gl.drawArraysInstanced(gl.POINTS, 0, 1 + settings.inner + settings.outer, data.length / 4);
      },
    };
  }

  return {
    parseSWM,
    createSwarm,
    createInstances,
    createNativeSwarm,
    BAKER_VERTEX,
    INSTANCED_VERTEX,
    POINT_FRAG,
    wobbleUniforms,
    schedule: { blobSpan, scheduled, legacyScheduled, storedCount, startOfTarget, q12 },
  };
})();
