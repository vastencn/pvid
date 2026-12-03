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
    playSpeed: [0.01, 100],
  };

  const SWARM_BODY = `if(teleport&&ra>0.&&rb>0.){if(f<1./3.){f*=3.;rb=0.;}else if(f<2./3.){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;return;}else{f=(f-2./3.)*3.;ra=0.;}}
else if(ra>0.&&rb==0.){f=clamp(f*span,0.,1.);}else if(ra==0.&&rb>0.){f=clamp(f*span-(span-1.),0.,1.);}
if(ra==0.){ac=bc;ca=cb;}if(rb==0.){bc=ac;cb=ca;}float radius=mix(ra,rb,f)*(1./255.);vec2 centerNorm=mix(ac,bc,f);vColor=mix(ca,cb,f);
if(radius<=0.||all(equal(vColor,vec3(0.)))){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;return;}
uint bs=hash(uint(b)^uSeed);uint ps=hash(bs^uint(p)*0x9e3779b9u);float phase=rand(bs)*6.2831853;float ph=rand(ps)*6.2831853;float t=uTime*uSpeed;float r=0.;float theta=0.;float sizeRatio=uCore;float fr=0.;bool core=p==0;
if(!core){bool inner=p<=uInner;int j=inner?p-1:p-uInner-1;fr=(float(j)+.5)*(inner?uInvInner:uInvOuter);r=inner?sqrt(fr)*uInnerRad:sqrt(mix(uInnerRad*uInnerRad,uOuterRad*uOuterRad,fr));theta=float(j)*2.39996323+phase+(rand(ps+11u)-.5)*.34;sizeRatio=inner?uInnerSize:uOuterSize;sizeRatio*=.8+.4*rand(ps+29u);}
vec2 off=vec2(0.);if(!core){if(uMode==1){float arm=float((p-1)%uArms);theta=phase+arm*uArmStep+r*uTurns*6.2831853+t*(.6+.55/(.35+r))+(rand(ps+7u)-.5)*.45;r*=1.+uAmp*.4*sin(t*.9+ph);}else if(uMode==2){r*=1.+uPulse*sin(t*2.+phase);theta+=uAmp*.4*sin(t+ph);}else if(uMode==3){theta+=uAmp*(1.7*sin(t*(.5+rand(ps+17u))+ph)+.7*sin(t*2.1-ph));r*=1.+uAmp*.65*sin(t*1.4+ph);}else{theta+=uAmp*.7*sin(t*1.4+ph);r*=1.+uAmp*.5*sin(t*.91+ph);}off=vec2(cos(theta),sin(theta))*r*uSpread;}else if(uMode==2){sizeRatio*=1.+uPulse*.28*sin(t*2.+phase);}
float radiusPx=radius*uMaxRadius*uShortSide;vec2 d=off*radiusPx;vec2 center=vec2(centerNorm.x,1.-centerNorm.y)*uDims;vec2 xy=(center+d)*uInvDims*2.-1.;float diameter=2.*radiusPx*sizeRatio;if(diameter<.35){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;return;}
float priority=(float(id)+.5)*uInvTotalDots;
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
vec2 plane=zRef*uTanHalfFov*vec2(uAspect,1.);
vec4 viewPos=uView*vec4(xy*plane,-zRef,1.);
if(viewPos.z>=-uNear){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;return;}
float scaledDiameter=diameter*zRef/-viewPos.z;
if(scaledDiameter<.35){gl_Position=vec4(2.,2.,2.,1.);gl_PointSize=0.;return;}
gl_Position=uProj*viewPos;
// Keep priority stable for coincident points on the zero-depth plane.
if(uDepthSpread==0.)gl_Position.z+=.0001*(1.-priority)*gl_Position.w;
gl_PointSize=clamp(scaledDiameter,uPointRange.x,uPointRange.y);}
`;

  const BAKER_VERTEX = `precision highp float; precision highp int;
uniform sampler2D uA; uniform sampler2D uB; uniform int uCount; uniform int uInner; uniform int uOuter; uniform uint uSeed;
uniform vec2 uDims,uInvDims,uPointRange; uniform float uShortSide,uAspect,uInvInner,uInvOuter,uArmStep,uInvTotalDots,uMaxRadius,uCore,uInnerSize,uOuterSize,uInnerRad,uOuterRad,uSpread,uTime,uMix,uSpeed,uAmp,uPulse,uTurns; uniform int uMode,uArms;
uniform mat4 uView,uProj; uniform int uOffAxis; uniform float uBaseDist,uDepthSpread,uDepthWobble,uWobblePhase,uTanHalfFov,uNear;
out mediump vec3 vColor;
uint hash(uint x){x^=x>>16u;x*=0x7feb352du;x^=x>>15u;x*=0x846ca68bu;x^=x>>16u;return x;}
float rand(uint x){return float(hash(x)&0x00ffffffu)*(1.0/16777216.0);}
vec4 bytes(sampler2D s,int x){return floor(texelFetch(s,ivec2(x,0),0)*255.0+0.5);}
void main(){int id=gl_VertexID;int b=id%uCount;int p=id/uCount;
vec4 axy=bytes(uA,b*3),bxy=bytes(uB,b*3);vec4 ar=bytes(uA,b*3+1),br=bytes(uB,b*3+1);vec4 meta=bytes(uA,b*3+2);
vec2 ac=vec2(axy.x+axy.y*256.,axy.z+axy.w*256.)*(1./65535.);vec2 bc=vec2(bxy.x+bxy.y*256.,bxy.z+bxy.w*256.)*(1./65535.);
float ra=ar.x,rb=br.x;vec3 ca=ar.yzw*(1./255.),cb=br.yzw*(1./255.);float span=max(1.,mod(meta.y,32.));float f=clamp((meta.x+uMix)/span,0.,1.);bool teleport=meta.y>=32.;
${SWARM_BODY}
`;

  const POINT_FRAG = `precision mediump float; uniform int uShape,uGray; in mediump vec3 vColor; out vec4 fragColor; void main(){if(uShape==1){vec2 p=gl_PointCoord-.5;if(dot(p,p)>.25)discard;}fragColor=vec4(uGray==1?vec3(dot(vColor,vec3(.2126,.7152,.0722))):vColor,1.);}`;

  const INSTANCED_VERTEX = `precision highp float; precision highp int;
in uvec4 aBlob; uniform float uFrameCursor; uniform int uCount; uniform int uInner; uniform int uOuter; uniform uint uSeed;
uniform vec2 uDims,uInvDims,uPointRange; uniform float uShortSide,uAspect,uInvInner,uInvOuter,uArmStep,uInvTotalDots,uMaxRadius,uCore,uInnerSize,uOuterSize,uInnerRad,uOuterRad,uSpread,uTime,uSpeed,uAmp,uPulse,uTurns; uniform int uMode,uArms;
uniform mat4 uView,uProj; uniform int uOffAxis; uniform float uBaseDist,uDepthSpread,uDepthWobble,uWobblePhase,uTanHalfFov,uNear;
out mediump vec3 vColor;
uint hash(uint x){x^=x>>16u;x*=0x7feb352du;x^=x>>15u;x*=0x846ca68bu;x^=x>>16u;return x;}
float rand(uint x){return float(hash(x)&0x00ffffffu)*(1.0/16777216.0);}
uniform int uEncodedGray;
vec2 xy(uint v){return vec2(v&65535u,v>>16u)*(1./65535.);}
vec3 unpackColor(uint v){
  if(uEncodedGray==1)return vec3(float(v&255u)*(1./255.));
  return vec3(float((v>>11u)&31u)*(1./31.),float((v>>5u)&63u)*(1./63.),float(v&31u)*(1./31.));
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
  if(span==0.){
    bc=ac;rb=ra;cb=ca;span=1.;f=0.;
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

  let cachedLayout;

  function cohortLayout(n, minG, maxG, nf) {
    if (
      cachedLayout?.n === n &&
      cachedLayout.minG === minG &&
      cachedLayout.maxG === maxG &&
      cachedLayout.nf === nf
    )
      return cachedLayout;
    const spans = new Uint8Array(n),
      phases = new Uint8Array(n),
      cohorts = [];
    let i = 0;
    while (i < n) {
      const g = blobSpan(i, n, minG, maxG, nf);
      let sEnd = i + 1;
      while (sEnd < n && blobSpan(sEnd, n, minG, maxG, nf) === g) sEnd++;
      const len = sEnd - i;
      let pos = i;
      for (let p = 0; p < g; p++) {
        const cLen = Math.floor((len - p + g - 1) / g);
        if (cLen <= 0) break;
        const cEnd = pos + cLen;
        cohorts.push({ lo: pos, hi: cEnd, span: g, phase: p });
        spans.fill(g, pos, cEnd);
        phases.fill(p, pos, cEnd);
        pos = cEnd;
      }
      i = sEnd;
    }
    return (cachedLayout = { n, minG, maxG, nf, spans, phases, cohorts });
  }

  function scheduled(i, frame, minG, maxG, nf, n) {
    if (frame === 0 || frame === nf - 1) return true;
    const { spans, phases } = cohortLayout(n, minG, maxG, nf);
    const g = spans[i];
    return frame >= g && phases[i] === (frame - g) % g;
  }

  function storedCount(n, nf, minG, maxG) {
    if (nf <= 1) return n;
    let count = n * 2;
    for (const { lo, hi, span, phase } of cohortLayout(n, minG, maxG, nf).cohorts) {
      const intermediate = Math.max(0, Math.floor((nf - 2 - phase) / span));
      count += (hi - lo) * intermediate;
    }
    return count;
  }

  function startOfTarget(i, end, minG, maxG, nf, n) {
    const { spans, phases } = cohortLayout(n, minG, maxG, nf);
    const span = spans[i],
      phase = phases[i];
    const previous = end - 1 - ((end - 1 - phase + span) % span);
    return previous >= span ? previous : Math.min(phase, end - 1);
  }

  function timingFor(frameSpeeds, interval, playSpeed) {
    const nf = frameSpeeds.length;
    const frameRates = new Float64Array(nf);
    const frameTimes = new Float64Array(nf + 1);
    const uniform = frameSpeeds.every((speed) => speed === frameSpeeds[0]);
    for (let j = 0; j < nf; j++) {
      const rate = frameSpeeds[j] * 0.1 * playSpeed;
      frameTimes[j + 1] = uniform
        ? ((j + 1) * interval) / 1000 / rate
        : frameTimes[j] + interval / 1000 / rate;
      if (interval > 0) frameRates[j] = 1 / (frameTimes[j + 1] - frameTimes[j]);
    }
    return {
      frameRates,
      frameTimes,
      duration: frameTimes[Math.max(0, nf - 1)],
      totalDuration: frameTimes[nf],
    };
  }

  function parseSWM(bytes) {
    const a = ArrayBuffer.isView(bytes)
      ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      : new Uint8Array(bytes);
    const v = new DataView(a.buffer, a.byteOffset, a.byteLength);
    const magic = String.fromCharCode(...a.subarray(0, 4)),
      gray = a[78] === 1;
    if (a.length < 100 || magic !== 'SWM6') throw Error('Not a SWM6 asset');
    const u16 = (o) => v.getUint16(o, true),
      u32 = (o) => v.getUint32(o, true),
      f = (o) => v.getFloat32(o, true);
    const nf = u32(20),
      dt = u32(24),
      groups = u32(92);
    const rawMax = u16(76) > 0 ? u16(76) : groups;
    const maxGroups = Math.max(groups, rawMax);
    if (
      groups < 1 ||
      groups > 31 ||
      maxGroups < groups ||
      maxGroups > 31 ||
      u16(4) !== 6 ||
      u16(6) !== 100 ||
      !nf ||
      nf > 2000 ||
      (nf > 1 && !dt)
    )
      throw Error('Invalid SWM6 keyframe header');
    let n = u16(12),
      w = u16(8),
      h = u16(10),
      rw = u16(80),
      rh = u16(82),
      bw = u16(84),
      bh = u16(86);
    if (
      n < 1 ||
      n > 1024 ||
      u16(14) > 128 ||
      u16(16) > 256 ||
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
      a[78] > 1 ||
      a[79] < 1 ||
      a[79] > 12
    )
      throw Error('Invalid or unsupported dimensions, particle counts or mode');
    if (a.length !== 100 + nf + (gray ? 6 : 7) * storedCount(n, nf, groups, maxGroups))
      throw Error('Invalid SWM6 record length');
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
      [96, 'playSpeed'],
    ]) {
      const val = f(o);
      const [min, max] = parameterRanges[k];
      if (!Number.isFinite(val) || val < min - 1e-5 || val > max + 1e-5) throw Error('Invalid ' + k);
      next[k] = clamp(val, min, max);
    }
    const depth = f(72);
    if (!Number.isFinite(depth)) throw Error('Invalid SWM depth');
    next.depthSpread = depth > 0 || Object.is(depth, -0) ? clamp(Math.abs(depth), 0, 10) : 2.2;
    next.blurRadius = 0;
    const frameSpeeds = a.slice(100, 100 + nf);
    if (frameSpeeds.includes(0)) throw Error('Invalid SWM6 frame speed');
    let off = 100 + nf;
    const frames = [];
    for (let j = 0; j < nf; j++) {
      // Each blob occupies two words: XY, then radius, file-native color, and transition flag.
      const packed = j ? frames[j - 1].slice() : new Uint32Array(n * 2);
      for (let i = 0; i < n; i++) {
        const p = i * 2;
        if (!scheduled(i, j, groups, maxGroups, nf, n)) {
          packed[p + 1] &= 0x00ffffff;
          continue;
        }
        const xx = u16(off),
          yy = u16(off + 2);
        const flag = xx >>> 12;
        if (flag > 1 || yy >>> 12) throw Error('Unsupported transition flags');
        const x = (((xx & 4095) * 65535 + 2047) / 4095) | 0,
          y = (((yy & 4095) * 65535 + 2047) / 4095) | 0,
          r = a[off + 4],
          c = gray ? a[off + 5] : u16(off + 5);
        off += gray ? 6 : 7;
        packed[p] = (x | (y << 16)) >>> 0;
        packed[p + 1] = ((c ? r : 0) | (c << 8) | (flag << 24)) >>> 0;
      }
      frames.push(packed);
    }
    return {
      frames,
      interval: dt,
      ...timingFor(frameSpeeds, dt, next.playSpeed),
      frameSpeeds,
      gray,
      config: next,
      width: w,
      height: h,
      renderHeight: rh,
      bakedGroups: groups,
      bakedMaxGroups: maxGroups,
    };
  }

  function cursorAt(asset, seconds) {
    const nf = asset.frames.length;
    if (nf <= 1 || !(seconds > 0)) return 0;
    const times = asset.frameTimes;
    const lastIdx = nf - 1;
    if (seconds >= times[lastIdx]) return lastIdx;
    let lo = 0,
      hi = lastIdx;
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1;
      if (times[mid] <= seconds) lo = mid;
      else hi = mid;
    }
    const spanSec = times[lo + 1] - times[lo];
    return spanSec > 0 ? lo + (seconds - times[lo]) / spanSec : lo;
  }

  function scheduleFor(asset) {
    const { frames, bakedGroups: groups, bakedMaxGroups: maxGroups } = asset;
    const nf = frames.length,
      n = asset.config.count;
    const { cohorts } = cohortLayout(n, groups, maxGroups, nf);
    const ends = frames.map(() => new Uint16Array(n));
    const starts = frames.map(() => new Uint16Array(n));
    for (const { lo, hi, span, phase } of cohorts) {
      let next = nf;
      let start = nf - 1;
      for (let f = nf - 1; f >= 0; f--) {
        ends[f].fill(next, lo, hi);
        starts[f].fill(start, lo, hi);
        if (f > 0 && (f === nf - 1 || (f >= span && (f - span) % span === phase))) {
          next = f;
          start = startOfTarget(lo, next, groups, maxGroups, nf, n);
        }
      }
    }
    const frameCohorts = Array.from({ length: nf }, (_, f) => {
      if (f === 0 || f === nf - 1) return [{ lo: 0, hi: n }];
      const active = [];
      for (const c of cohorts) {
        if (f === c.phase || (f >= c.span && (f - c.span) % c.span === c.phase)) {
          if (active.length && active[active.length - 1].hi === c.lo) active[active.length - 1].hi = c.hi;
          else active.push({ lo: c.lo, hi: c.hi });
        }
      }
      return active;
    });
    return { starts, ends, frameCohorts };
  }

  function createInstances() {
    let asset,
      sched,
      frame = -1,
      cursor = 0,
      finalHold = 0;
    let data = new Uint32Array(0);
    const dirtyRanges = [];
    let dirtyCount = 0;
    const xy = (record, i) => (record[i] | (record[i + 1] << 16)) >>> 0;
    const rgb565 = (rgb) =>
      (Math.round(((rgb >>> 16) * 31) / 255) << 11) |
      (Math.round((((rgb >>> 8) & 255) * 63) / 255) << 5) |
      Math.round(((rgb & 255) * 31) / 255);

    function addDirty(start, end) {
      if (end <= start) return;
      if (dirtyCount > 0) {
        const prev = dirtyRanges[dirtyCount - 1];
        if (start <= prev[1] && end >= prev[0]) {
          if (start < prev[0]) prev[0] = start;
          if (end > prev[1]) prev[1] = end;
          return;
        }
      }
      if (dirtyCount < dirtyRanges.length) {
        dirtyRanges[dirtyCount][0] = start;
        dirtyRanges[dirtyCount][1] = end;
      } else dirtyRanges.push([start, end]);
      dirtyCount++;
    }

    function writeRange(lo, hi, f, nf, frames, endsF, startsF) {
      const frameF = frames[f];
      for (let id = lo; id < hi; id++) {
        const k = id * 4,
          p = id * 2,
          end = endsF[id];
        let a0, a1, a2, a3;
        if (end === nf) {
          const w1 = frameF[p + 1];
          a0 = frameF[p];
          a1 = 0;
          a2 = ((w1 & 255) | (((w1 >>> 8) & 65535) << 16)) >>> 0;
          a3 = 0;
        } else {
          const start = startsF[id];
          const a = frames[start];
          const aw1 = a[p + 1];
          if (f < start) {
            a0 = a[p];
            a1 = 0;
            a2 = ((aw1 & 255) | (((aw1 >>> 8) & 65535) << 16)) >>> 0;
            a3 = 0;
          } else {
            const b = frames[end];
            const bw1 = b[p + 1];
            const meta = (start & 1023) | ((end - start) << 10) | ((bw1 >>> 24) << 15);
            a0 = a[p];
            a1 = b[p];
            a2 = ((aw1 & 255) | ((bw1 & 255) << 8) | (((aw1 >>> 8) & 65535) << 16)) >>> 0;
            a3 = (((bw1 >>> 8) & 65535) | (meta << 16)) >>> 0;
          }
        }
        if (data[k] !== a0 || data[k + 1] !== a1 || data[k + 2] !== a2 || data[k + 3] !== a3) {
          data[k] = a0;
          data[k + 1] = a1;
          data[k + 2] = a2;
          data[k + 3] = a3;
          addDirty(k, k + 4);
        }
      }
    }

    function seek(frameCursor) {
      if (!asset) return;
      finalHold = 0;
      const {
        frames,
        config: { count },
      } = asset;
      const nf = frames.length;
      cursor = clamp(Number.isFinite(frameCursor) ? frameCursor : 0, 0, nf - 1);
      const f = cursor | 0;
      if (frame === f) return;
      const prev = frame,
        delta = f - prev;
      frame = f;
      const endsF = sched.ends[f],
        startsF = sched.starts[f];
      if (prev >= 0 && delta > 0 && delta < asset.bakedGroups && f < nf - 1) {
        for (let s = prev + 1; s <= f; s++) {
          const active = sched.frameCohorts[s];
          for (let i = 0; i < active.length; i++) {
            writeRange(active[i].lo, active[i].hi, f, nf, frames, endsF, startsF);
          }
        }
      } else {
        writeRange(0, count, f, nf, frames, endsF, startsF);
      }
    }

    function advance(dt, scale = 1, loop = false) {
      if (!asset || !Number.isFinite(dt) || !Number.isFinite(scale) || dt <= 0 || scale <= 0) return cursor;
      const nf = asset.frames.length,
        lastIdx = nf - 1;
      if (lastIdx <= 0) return cursor;
      if (!loop && cursor >= lastIdx) {
        finalHold = 0;
        return cursor;
      }
      const end = loop ? nf : lastIdx;
      const rates = asset.frameRates;
      let rem = dt * scale;
      if (!Number.isFinite(rem)) return cursor;
      if (loop && asset.totalDuration > 0) rem %= asset.totalDuration;
      let cur = cursor + finalHold;
      while (rem > 0 && cur < end) {
        const idx = cur | 0;
        const rate = rates[idx];
        if (rate <= 0) break;
        const room = idx + 1 - cur;
        const step = rem * rate;
        if (step < room) {
          cur += step;
          rem = 0;
        } else {
          rem -= room / rate;
          cur = idx + 1;
          if (loop && cur === end) cur = 0;
        }
      }
      seek(Math.min(cur, lastIdx));
      // Keep the rendered cursor on the final frame while carrying its hold across ticks.
      if (loop && cur > lastIdx) finalHold = cur - lastIdx;
      return cursor;
    }

    function reserve(size) {
      if (size === data.length) return;
      data = new Uint32Array(size);
      dirtyCount = 0;
      addDirty(0, size);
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
        sched = next.sched || (next.sched = scheduleFor(next));
        reserve(asset.config.count * 4);
        frame = -1;
        seek(0);
      },
      uploadRawRecords(records) {
        asset = null;
        sched = null;
        frame = -1;
        cursor = 0;
        reserve(records.length);
        let rStart = -1,
          rEnd = 0;
        for (let k = 0; k < records.length; k += 4) {
          const a0 = xy(records, k),
            a2 = (records[k + 2] | (rgb565(records[k + 3]) << 16)) >>> 0;
          if (data[k] !== a0 || data[k + 1] !== 0 || data[k + 2] !== a2 || data[k + 3] !== 0) {
            data[k] = a0;
            data[k + 1] = 0;
            data[k + 2] = a2;
            data[k + 3] = 0;
            if (rStart < 0) rStart = k;
            rEnd = k + 4;
          }
        }
        if (rStart >= 0) addDirty(rStart, rEnd);
      },
      seek,
      advance,
      clear() {
        asset = undefined;
        sched = undefined;
        frame = -1;
      },
      get dirtyRanges() {
        return dirtyRanges;
      },
      takeDirtyCount() {
        const n = dirtyCount;
        dirtyCount = 0;
        return n;
      },
    };
  }

  const identity = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const wobbleRate = 1.35 / 100;
  const wobblePeriod = (2 * Math.PI) / wobbleRate;

  function wobblePhase(amplitude, animTime) {
    if (amplitude <= 0) return 0;
    const time = animTime % wobblePeriod;
    return (time < 0 ? time + wobblePeriod : time) * wobbleRate;
  }

  function createSwarm(T, pointRange = [1, 256]) {
    const instances = createInstances();
    const values = {
      uCount: { value: 0 },
      uInner: { value: 0 },
      uOuter: { value: 0 },
      uSeed: { value: 0 },
      uMode: { value: 0 },
      uArms: { value: 1 },
      uShape: { value: 1 },
      uGray: { value: 0 },
      uEncodedGray: { value: 0 },
      uDims: { value: new T.Vector2(1, 1) },
      uInvDims: { value: new T.Vector2(1, 1) },
      uPointRange: { value: new T.Vector2(pointRange[0], pointRange[1]) },
      uShortSide: { value: 1 },
      uAspect: { value: 1 },
      uInvInner: { value: 1 },
      uInvOuter: { value: 1 },
      uArmStep: { value: 2 * Math.PI },
      uInvTotalDots: { value: 1 },
      uMaxRadius: { value: 0.5 },
      uCore: { value: 0.38 },
      uInnerSize: { value: 0.13 },
      uOuterSize: { value: 0.055 },
      uInnerRad: { value: 0.57 },
      uOuterRad: { value: 1 },
      uSpread: { value: 1 },
      uTime: { value: 0 },
      uFrameCursor: { value: 0 },
      uSpeed: { value: 5 },
      uAmp: { value: 0.11 },
      uPulse: { value: 0.22 },
      uTurns: { value: 1.4 },
      uOffAxis: { value: 0 },
      uView: { value: new T.Matrix4() },
      uProj: { value: new T.Matrix4() },
      uBaseDist: { value: 2 },
      uDepthSpread: { value: 0 },
      uDepthWobble: { value: 0 },
      uWobblePhase: { value: 0 },
      uTanHalfFov: { value: 0 },
      uNear: { value: 0.04 },
    };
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
    let positions = new T.BufferAttribute(new Float32Array(385 * 3), 3);
    let attr;
    const updateRange = { start: 0, count: 0 };
    function syncUniforms(settings, dims, gray, animTime, camera) {
      const data = instances.data;
      const count = data.length >>> 2;
      const inner = settings.inner,
        outer = settings.outer,
        dots = 1 + inner + outer;
      const rebuild = !attr || attr.array !== data || positions.count < dots;
      if (rebuild) {
        object.geometry.dispose();
        const geometry = new T.InstancedBufferGeometry();
        // Three.js needs a vertex count for non-indexed points, even with gl_VertexID.
        if (positions.count < dots) positions = new T.BufferAttribute(new Float32Array(dots * 3), 3);
        geometry.setAttribute('position', positions);
        attr = new T.InstancedBufferAttribute(data, 4);
        attr.gpuType = T.IntType;
        attr.setUsage(T.DynamicDrawUsage);
        geometry.setAttribute('aBlob', attr);
        object.geometry = geometry;
      }
      object.geometry.instanceCount = count;
      object.geometry.setDrawRange(0, dots);
      const dirtyCount = instances.takeDirtyCount();
      if (dirtyCount > 0 && !rebuild) {
        const ranges = instances.dirtyRanges;
        let lo = ranges[0][0],
          hi = ranges[0][1];
        // Successive cohort steps and seeks can record ranges out of address order.
        for (let i = 1; i < dirtyCount; i++) {
          lo = Math.min(lo, ranges[i][0]);
          hi = Math.max(hi, ranges[i][1]);
        }
        const pending = attr.updateRanges;
        if (pending.length) {
          lo = Math.min(lo, updateRange.start);
          hi = Math.max(hi, updateRange.start + updateRange.count);
        }
        updateRange.start = lo;
        updateRange.count = hi - lo;
        pending[0] = updateRange;
        attr.needsUpdate = true;
      }
      const w = dims.w,
        h = dims.h,
        arms = settings.arms > 1 ? settings.arms : 1;
      const offAxis = camera && camera.enabled ? 1 : 0;
      const wobbleAmp = offAxis ? settings.depthWobble || 0 : 0;
      values.uCount.value = count;
      values.uInner.value = inner;
      values.uOuter.value = outer;
      values.uSeed.value = settings.seed >>> 0;
      values.uMode.value = settings.motion;
      values.uArms.value = arms;
      values.uShape.value = settings.shape;
      values.uGray.value = gray ? 1 : 0;
      values.uEncodedGray.value = instances.asset && instances.asset.gray ? 1 : 0;
      values.uDims.value.set(w, h);
      values.uInvDims.value.set(1 / w, 1 / h);
      values.uShortSide.value = w < h ? w : h;
      values.uAspect.value = w / h;
      values.uInvInner.value = inner > 0 ? 1 / inner : 1;
      values.uInvOuter.value = outer > 0 ? 1 / outer : 1;
      values.uArmStep.value = (2 * Math.PI) / arms;
      values.uInvTotalDots.value = count * dots > 0 ? 1 / (count * dots) : 1;
      values.uMaxRadius.value = settings.maxRadius;
      values.uCore.value = settings.core;
      values.uInnerSize.value = settings.innerSize;
      values.uOuterSize.value = settings.outerSize;
      values.uInnerRad.value = settings.innerRad < settings.outerRad ? settings.innerRad : settings.outerRad;
      values.uOuterRad.value = settings.outerRad;
      values.uSpread.value = settings.spread;
      values.uTime.value = animTime;
      values.uFrameCursor.value = instances.cursor;
      values.uSpeed.value = settings.speed;
      values.uAmp.value = settings.amp;
      values.uPulse.value = settings.pulse;
      values.uTurns.value = settings.turns;
      values.uOffAxis.value = offAxis;
      values.uView.value.fromArray(offAxis ? camera.view : identity);
      values.uProj.value.fromArray(offAxis ? camera.projection : identity);
      values.uBaseDist.value = camera ? camera.baseDist : 2;
      values.uDepthSpread.value = offAxis ? camera.depth : 0;
      values.uDepthWobble.value = wobbleAmp;
      values.uWobblePhase.value = wobblePhase(wobbleAmp, animTime);
      values.uTanHalfFov.value = offAxis ? camera.tanHalfFov : 0;
      values.uNear.value = camera ? camera.near : 0.04;
    }
    return {
      object,
      get asset() {
        return instances.asset;
      },
      loadAsset: instances.loadAsset,
      clear: instances.clear,
      seekFrame: instances.seek,
      advance: instances.advance,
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
    const loc = (name) => gl.getUniformLocation(program, name);
    const u = {
      uCount: loc('uCount'),
      uInner: loc('uInner'),
      uOuter: loc('uOuter'),
      uSeed: loc('uSeed'),
      uMode: loc('uMode'),
      uArms: loc('uArms'),
      uShape: loc('uShape'),
      uGray: loc('uGray'),
      uEncodedGray: loc('uEncodedGray'),
      uDims: loc('uDims'),
      uInvDims: loc('uInvDims'),
      uPointRange: loc('uPointRange'),
      uShortSide: loc('uShortSide'),
      uAspect: loc('uAspect'),
      uInvInner: loc('uInvInner'),
      uInvOuter: loc('uInvOuter'),
      uArmStep: loc('uArmStep'),
      uInvTotalDots: loc('uInvTotalDots'),
      uMaxRadius: loc('uMaxRadius'),
      uCore: loc('uCore'),
      uInnerSize: loc('uInnerSize'),
      uOuterSize: loc('uOuterSize'),
      uInnerRad: loc('uInnerRad'),
      uOuterRad: loc('uOuterRad'),
      uSpread: loc('uSpread'),
      uTime: loc('uTime'),
      uFrameCursor: loc('uFrameCursor'),
      uSpeed: loc('uSpeed'),
      uAmp: loc('uAmp'),
      uPulse: loc('uPulse'),
      uTurns: loc('uTurns'),
      uOffAxis: loc('uOffAxis'),
      uView: loc('uView'),
      uProj: loc('uProj'),
      uBaseDist: loc('uBaseDist'),
      uDepthSpread: loc('uDepthSpread'),
      uDepthWobble: loc('uDepthWobble'),
      uWobblePhase: loc('uWobblePhase'),
      uTanHalfFov: loc('uTanHalfFov'),
      uNear: loc('uNear'),
    };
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
          dirtyCount = instances.takeDirtyCount();
        gl.bindVertexArray(vao);
        if (allocated !== data) {
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
          allocated = data;
        } else if (dirtyCount > 0) {
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          const ranges = instances.dirtyRanges;
          for (let i = 0; i < dirtyCount; i++) {
            const r = ranges[i];
            gl.bufferSubData(gl.ARRAY_BUFFER, r[0] * 4, data, r[0], r[1] - r[0]);
          }
        }
        const count = data.length >>> 2,
          inner = settings.inner,
          outer = settings.outer,
          dots = 1 + inner + outer,
          w = dims.w,
          h = dims.h,
          arms = settings.arms > 1 ? settings.arms : 1;
        const offAxis = camera && camera.enabled ? 1 : 0;
        const wobbleAmp = offAxis ? settings.depthWobble || 0 : 0;
        gl.useProgram(program);
        gl.uniform1i(u.uCount, count);
        gl.uniform1i(u.uInner, inner);
        gl.uniform1i(u.uOuter, outer);
        gl.uniform1ui(u.uSeed, settings.seed >>> 0);
        gl.uniform1i(u.uMode, settings.motion);
        gl.uniform1i(u.uArms, arms);
        gl.uniform1i(u.uShape, settings.shape);
        gl.uniform1i(u.uGray, gray ? 1 : 0);
        gl.uniform1i(u.uEncodedGray, asset.gray ? 1 : 0);
        gl.uniform2f(u.uDims, w, h);
        gl.uniform2f(u.uInvDims, 1 / w, 1 / h);
        gl.uniform2f(u.uPointRange, pointRange[0], pointRange[1]);
        gl.uniform1f(u.uShortSide, w < h ? w : h);
        gl.uniform1f(u.uAspect, w / h);
        gl.uniform1f(u.uInvInner, inner > 0 ? 1 / inner : 1);
        gl.uniform1f(u.uInvOuter, outer > 0 ? 1 / outer : 1);
        gl.uniform1f(u.uArmStep, (2 * Math.PI) / arms);
        gl.uniform1f(u.uInvTotalDots, count * dots > 0 ? 1 / (count * dots) : 1);
        gl.uniform1f(u.uMaxRadius, settings.maxRadius);
        gl.uniform1f(u.uCore, settings.core);
        gl.uniform1f(u.uInnerSize, settings.innerSize);
        gl.uniform1f(u.uOuterSize, settings.outerSize);
        gl.uniform1f(
          u.uInnerRad,
          settings.innerRad < settings.outerRad ? settings.innerRad : settings.outerRad,
        );
        gl.uniform1f(u.uOuterRad, settings.outerRad);
        gl.uniform1f(u.uSpread, settings.spread);
        gl.uniform1f(u.uTime, animTime);
        gl.uniform1f(u.uFrameCursor, instances.cursor);
        gl.uniform1f(u.uSpeed, settings.speed);
        gl.uniform1f(u.uAmp, settings.amp);
        gl.uniform1f(u.uPulse, settings.pulse);
        gl.uniform1f(u.uTurns, settings.turns);
        gl.uniform1i(u.uOffAxis, offAxis);
        gl.uniformMatrix4fv(u.uView, false, offAxis ? camera.view : identity);
        gl.uniformMatrix4fv(u.uProj, false, offAxis ? camera.projection : identity);
        gl.uniform1f(u.uBaseDist, camera ? camera.baseDist : 2);
        gl.uniform1f(u.uDepthSpread, offAxis ? camera.depth : 0);
        gl.uniform1f(u.uDepthWobble, wobbleAmp);
        gl.uniform1f(u.uWobblePhase, wobblePhase(wobbleAmp, animTime));
        gl.uniform1f(u.uTanHalfFov, offAxis ? camera.tanHalfFov : 0);
        gl.uniform1f(u.uNear, camera ? camera.near : 0.04);
        gl.drawArraysInstanced(gl.POINTS, 0, dots, count);
      },
    };
  }

  return {
    parseSWM,
    cursorAt,
    timingFor,
    createSwarm,
    createInstances,
    createNativeSwarm,
    BAKER_VERTEX,
    INSTANCED_VERTEX,
    POINT_FRAG,
    wobblePhase,
    schedule: { blobSpan, cohortLayout, scheduled, storedCount, startOfTarget, q12 },
  };
})();
