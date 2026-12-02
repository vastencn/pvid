// Image loading, color conversion, and source preparation.

'use strict';

((app) => {
  const state = app.state;

  const { cfg } = state;

  const { $, clamp, TAU } = app.util;

  function luma(r, g, b) {
    return Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
  }

  function makeGrayCanvas(img, w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    const im = ctx.getImageData(0, 0, w, h),
      d = im.data;
    for (let i = 0; i < d.length; i += 4) {
      const y = luma(d[i], d[i + 1], d[i + 2]);
      d[i] = d[i + 1] = d[i + 2] = y;
    }
    ctx.putImageData(im, 0, 0);
    return c;
  }

  function makeColorCanvas(img, w, h) {
    if (img instanceof HTMLCanvasElement && img.width === w && img.height === h) return img;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    return c;
  }

  function rgb565(r, g, b) {
    return (
      (Math.round((clamp(r, 0, 255) * 31) / 255) << 11) |
      (Math.round((clamp(g, 0, 255) * 63) / 255) << 5) |
      Math.round((clamp(b, 0, 255) * 31) / 255)
    );
  }

  function from565(v) {
    return [
      Math.round((((v >> 11) & 31) * 255) / 31),
      Math.round((((v >> 5) & 63) * 255) / 63),
      Math.round(((v & 31) * 255) / 31),
    ];
  }

  function packRGB(c) {
    return (
      (Math.round(clamp(c[0], 0, 255)) << 16) |
      (Math.round(clamp(c[1], 0, 255)) << 8) |
      Math.round(clamp(c[2], 0, 255))
    );
  }

  function unpackRGB(c) {
    return [(c >> 16) & 255, (c >> 8) & 255, c & 255];
  }

  function quantRGB(c) {
    if (state.grayMode) {
      const y = clamp(luma(c[0], c[1], c[2]), 0, 255);
      return packRGB([y, y, y]);
    }
    return packRGB(from565(rgb565(...c)));
  }

  function nonZeroQuant(r, g, b) {
    return state.grayMode ? luma(r, g, b) > 0 : rgb565(r, g, b) !== 0;
  }

  function gray8(c) {
    const [r, g, b] = unpackRGB(c);
    return luma(r, g, b);
  }

  function quantBG() {
    return [0, 0, 0];
  }

  function activeFrameImg(f) {
    return f ? (state.grayMode ? f.imgGray : f.imgColor) || f.img : null;
  }

  function prepare(frameIdx = state.selected, updateCanvas = true) {
    if (!state.source) return;
    const d = app.renderer.dimensions(),
      w = cfg.blurMode ? d.bw : d.w,
      h = cfg.blurMode ? d.bh : d.h;
    state.refW = w;
    state.refH = h;
    const maskedSrc = app.masks.compositeMaskedSource(
      state.source,
      frameIdx,
      state.sourceW,
      state.sourceH,
      true,
    );
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    const sat = state.grayMode ? 0 : cfg.saturation;
    ctx.filter = `blur(${cfg.sourceBlur}px) saturate(${sat}) contrast(${cfg.contrast})`;
    ctx.drawImage(maskedSrc, 0, 0, w, h);
    ctx.filter = 'none';
    const p = ctx.getImageData(0, 0, w, h).data;
    if (state.grayMode) {
      for (let i = 0; i < p.length; i += 4) {
        const y = luma(p[i], p[i + 1], p[i + 2]);
        p[i] = p[i + 1] = p[i + 2] = y;
      }
    }
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(maskedSrc, 0, 0, w, h);
    const raw = ctx.getImageData(0, 0, w, h).data;
    state.foreground = new Uint8Array(w * h);
    state.foregroundIndices = [];
    for (let i = 0; i < w * h; i++) {
      const k = i * 4;
      const rawLevel = state.grayMode
        ? luma(raw[k], raw[k + 1], raw[k + 2])
        : Math.max(raw[k], raw[k + 1], raw[k + 2]);
      const fg = rawLevel > cfg.blackCutoff && nonZeroQuant(p[k], p[k + 1], p[k + 2]);
      if (fg) {
        const gi = (h - 1 - Math.floor(i / w)) * w + (i % w);
        state.foreground[gi] = 1;
        state.foregroundIndices.push(gi);
      } else {
        p[k] = p[k + 1] = p[k + 2] = 0;
      }
    }
    state.sourcePixels = p;
    state.reference = new Uint8Array(p.length);
    for (let y = 0; y < h; y++)
      state.reference.set(p.subarray(y * w * 4, (y + 1) * w * 4), (h - 1 - y) * w * 4);
    state.weights = new Float32Array(w * h);
    state.importance = new Float32Array(w * h);
    state.sourceEdge = new Float32Array(w * h);
    let sum = 0;
    const detail = new Float32Array(w * h),
      values = [];
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = y * w + x,
          k = i * 4,
          l = (y * w + Math.max(0, x - 1)) * 4,
          r = (y * w + Math.min(w - 1, x + 1)) * 4,
          b = (Math.max(0, y - 1) * w + x) * 4,
          t = (Math.min(h - 1, y + 1) * w + x) * 4;
        let edge = 0,
          curv = 0;
        if (state.grayMode) {
          edge =
            Math.abs(state.reference[l] - state.reference[r]) +
            Math.abs(state.reference[b] - state.reference[t]);
          curv =
            Math.abs(2 * state.reference[k] - state.reference[l] - state.reference[r]) +
            Math.abs(2 * state.reference[k] - state.reference[b] - state.reference[t]);
          state.sourceEdge[i] = edge / 510;
          detail[i] = (0.35 * edge) / 510 + (0.65 * curv) / 1020;
        } else {
          for (let ch = 0; ch < 3; ch++) {
            edge +=
              Math.abs(state.reference[l + ch] - state.reference[r + ch]) +
              Math.abs(state.reference[b + ch] - state.reference[t + ch]);
            curv +=
              Math.abs(2 * state.reference[k + ch] - state.reference[l + ch] - state.reference[r + ch]) +
              Math.abs(2 * state.reference[k + ch] - state.reference[b + ch] - state.reference[t + ch]);
          }
          state.sourceEdge[i] = edge / 1530;
          detail[i] = (0.35 * edge) / 1530 + (0.65 * curv) / 3060;
        }
      }
    const local = new Float32Array(w * h);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        let acc = 0;
        for (let dy = -2; dy <= 2; dy++)
          for (let dx = -2; dx <= 2; dx++)
            acc += detail[clamp(y + dy, 0, h - 1) * w + clamp(x + dx, 0, w - 1)];
        const i = y * w + x;
        local[i] = acc / 25;
        if (state.foreground[i]) values.push(local[i]);
      }
    values.sort((a, b) => a - b);
    const scaleDetail = Math.max(0.008, values[Math.floor(values.length * 0.9)] || 0);
    state.complexityMap = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
      const c = Math.min(1, local[i] / scaleDetail),
        bias = cfg.complexityBias,
        boost = 1 - bias + bias * (0.12 + 3.88 * c * c);
      state.complexityMap[i] = c;
      state.weights[i] = state.foreground[i] ? (1 + cfg.edgeWeight * state.sourceEdge[i] * 3) * boost : 1;
      state.importance[i] = state.foreground[i] ? (0.07 + state.sourceEdge[i] * 4) * boost : 0;
      sum += state.weights[i];
    }
    state.weights.sum = sum;
    if (updateCanvas) app.masks.drawSourceDisplay();
  }

  function setSource(img, w, h) {
    app.timeline.clearClip(true);
    state.singleColorImg = makeColorCanvas(img, w, h);
    state.singleGrayImg = makeGrayCanvas(state.singleColorImg, w, h);
    state.singlePaintCanvas = null;
    state.source = state.grayMode ? state.singleGrayImg : state.singleColorImg;
    state.sourceW = w;
    state.sourceH = h;
    state.importedDims = null;
    state.masks = [];
    state.activeMaskId = null;
    app.masks.ensureDefaultMask(w, h, 1);
    app.masks.updateMaskBarUI();
    prepare(0, true);
    app.masks.renderGrid();
    app.candidates.initQuick();
    $('refine').disabled = false;
    app.controls.status(
      `Image loaded (${state.grayMode ? 'Grayscale' : 'Color'}). Paint on Image or Mask 1 anytime, then Bake.`,
    );
  }

  function sampleImage() {
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 360;
    const x = c.getContext('2d');
    let g = x.createLinearGradient(0, 0, 640, 360);
    g.addColorStop(0, '#9baea1');
    g.addColorStop(0.5, '#687e78');
    g.addColorStop(1, '#283d43');
    x.fillStyle = g;
    x.fillRect(0, 0, 640, 360);
    x.fillStyle = '#d7c7a0';
    x.fillRect(60, 25, 180, 220);
    x.fillStyle = '#84968c';
    x.fillRect(74, 40, 152, 190);
    x.fillStyle = '#b9bda3';
    x.fillRect(82, 44, 65, 181);
    x.fillStyle = '#566b6b';
    x.fillRect(147, 44, 6, 181);
    x.fillRect(79, 127, 151, 6);
    x.fillStyle = '#475b5a';
    x.beginPath();
    x.moveTo(0, 265);
    x.lineTo(640, 240);
    x.lineTo(640, 360);
    x.lineTo(0, 360);
    x.fill();
    x.fillStyle = '#a18a70';
    x.fillRect(433, 195, 149, 12);
    x.fillStyle = '#584e45';
    x.fillRect(449, 207, 9, 106);
    x.fillRect(563, 207, 9, 106);
    x.fillStyle = '#35484d';
    x.beginPath();
    x.ellipse(322, 98, 30, 36, -0.1, 0, TAU);
    x.fill();
    x.fillStyle = '#b49a80';
    x.beginPath();
    x.ellipse(329, 101, 23, 28, -0.1, 0, TAU);
    x.fill();
    x.fillStyle = '#506c75';
    x.beginPath();
    x.moveTo(303, 129);
    x.quadraticCurveTo(343, 121, 362, 151);
    x.lineTo(383, 238);
    x.lineTo(345, 255);
    x.lineTo(287, 246);
    x.lineTo(279, 173);
    x.closePath();
    x.fill();
    x.strokeStyle = '#506c75';
    x.lineWidth = 23;
    x.lineCap = 'round';
    x.beginPath();
    x.moveTo(295, 149);
    x.lineTo(263, 221);
    x.moveTo(353, 151);
    x.lineTo(400, 206);
    x.stroke();
    x.strokeStyle = '#b49a80';
    x.lineWidth = 12;
    x.beginPath();
    x.moveTo(263, 220);
    x.lineTo(255, 233);
    x.moveTo(400, 205);
    x.lineTo(413, 211);
    x.stroke();
    x.strokeStyle = '#34464f';
    x.lineWidth = 30;
    x.beginPath();
    x.moveTo(309, 243);
    x.lineTo(294, 331);
    x.moveTo(345, 245);
    x.lineTo(361, 332);
    x.stroke();
    x.fillStyle = '#293940';
    x.fillRect(275, 329, 37, 11);
    x.fillRect(351, 329, 37, 11);
    setSource(c, c.width, c.height);
  }

  async function loadImage(file) {
    if (!file || state.baking) return;
    try {
      const im = new Image(),
        url = URL.createObjectURL(file);
      try {
        im.src = url;
        await im.decode();
        setSource(im, im.naturalWidth, im.naturalHeight);
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch (e) {
      app.controls.status('Image load failed: ' + e.message);
    }
  }

  app.images = {
    luma,
    makeGrayCanvas,
    rgb565,
    from565,
    packRGB,
    unpackRGB,
    quantRGB,
    nonZeroQuant,
    gray8,
    quantBG,
    activeFrameImg,
    prepare,
    setSource,
    sampleImage,
    loadImage,
  };
})(SwarmBaker);
