// The editable gallery settings and their SWM6 header locations.
export const choices = [
  ['motion', 'Swarm type', ['Drift', 'Spiral', 'Breathing', 'Turbulence']],
  ['shape', 'Dot shape', ['Square', 'Circle']],
];

export const sliders = [
  ['core', 'Center dot size', 0, 2, 0.01],
  ['innerSize', 'Middle dot size', 0, 1, 0.005],
  ['outerSize', 'Outer dot size', 0, 1, 0.005],
  ['inner', 'Middle dot count', 0, 128, 1],
  ['outer', 'Outer dot count', 0, 256, 1],
  ['innerRad', 'Middle ring radius', 0, 2, 0.01],
  ['outerRad', 'Outer ring radius', 0, 3, 0.01],
  ['spread', 'Swarm spread', 0, 3, 0.01],
  ['maxRadius', 'Swarm size', 0.01, 2, 0.005],
  ['speed', 'Motion speed', 0, 10, 0.05],
  ['amp', 'Motion amplitude', 0, 1, 0.01],
  ['pulse', 'Pulse intensity', 0, 1, 0.01],
  ['turns', 'Spiral turns', 0, 8, 0.1],
  ['arms', 'Spiral arms', 1, 12, 1],
];

const fields = [
  ...choices.map(([key, , options]) => [key, 0, options.length - 1, 1]),
  ...sliders.map(([key, , min, max, step]) => [key, min, max, step]),
];

export function galleryStyle(values) {
  const settings = {};
  for (const [key, min, max, step] of fields) {
    const value = values?.[key];
    if (
      !Number.isFinite(value) ||
      value < Math.fround(min) ||
      value > Math.fround(max) ||
      (step === 1 && !Number.isInteger(value))
    )
      throw Error('Invalid setting ' + key);
    settings[key] = Math.min(max, Math.max(min, value));
  }
  return settings;
}

export function writeGalleryStyle(bytes, settings) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint16(14, settings.inner, true);
  view.setUint16(16, settings.outer, true);
  bytes[18] = settings.motion;
  bytes[19] = settings.shape;
  bytes[79] = settings.arms;
  for (const [offset, key] of [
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
  ])
    view.setFloat32(offset, settings[key], true);
}
