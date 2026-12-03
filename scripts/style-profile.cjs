'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const vm = require('node:vm');
const { gzipSync } = require('node:zlib');

async function projectProfile(input, id, title) {
  const file = await fs.open(input, 'r');
  try {
    async function read(length, offset) {
      const bytes = Buffer.alloc(length);
      if ((await file.read(bytes, 0, length, offset)).bytesRead !== length) throw Error('Truncated project');
      return bytes;
    }
    const header = await read(8, 0);
    const size = header.readUInt32LE(4);
    if (header.toString('ascii', 0, 4) !== 'SWMP' || !size || size > 8 * 1024 * 1024)
      throw Error('Invalid SWMP header');
    const manifest = JSON.parse(await read(size, 8));
    const { source, view, settings, lengths } = manifest;
    if (
      manifest.version !== 1 ||
      source?.type !== 'video' ||
      !source.frames?.length ||
      !Array.isArray(lengths) ||
      !settings ||
      !view
    )
      throw Error('Expected an editable video project');

    const offsets = [8 + size];
    const fileSize = (await file.stat()).size;
    for (const length of lengths) {
      if (!Number.isSafeInteger(length) || length < 0 || offsets.at(-1) + length > fileSize)
        throw Error('Invalid project asset length');
      offsets.push(offsets.at(-1) + length);
    }
    if (offsets.at(-1) !== fileSize) throw Error('Invalid project length');

    let bakedTiming;
    const timingLength = 100 + source.frames.length;
    if (lengths[manifest.baked] >= timingLength) {
      const bytes = await read(timingLength, offsets[manifest.baked]);
      if (
        bytes.toString('ascii', 0, 4) === 'SWM6' &&
        bytes.readUInt16LE(4) === 6 &&
        bytes.readUInt16LE(6) === 100 &&
        bytes.readUInt32LE(20) === source.frames.length
      )
        bakedTiming = bytes;
    }
    const storedSpeed = bakedTiming?.readFloatLE(96);
    const playSpeed =
      storedSpeed >= Math.fround(0.01) && storedSpeed <= 100 ? Math.max(0.01, storedSpeed) : 1;
    // Snapshot the same defaults V2 uses to reopen older projects.
    const editorState = await fs.readFile(path.join(__dirname, '..', 'js', 'app-state.js'), 'utf8');
    const defaults = vm.runInNewContext(editorState + '\nSwarmBaker.state.defaults');
    const profileSettings = { ...defaults, playSpeed, ...settings };
    if (settings.contaminationPasses === 0) {
      profileSettings.postContamFill = settings.postContamFill ?? false;
      profileSettings.contaminationCleanup = settings.contaminationCleanup ?? false;
    }

    const aspect = source.width / source.height;
    const renderWidth = source.crop
      ? Math.min(Math.round(settings.renderW), Math.round(1024 * aspect))
      : Math.round(settings.renderW);
    const refWidth = settings.blurMode ? Math.round(renderWidth * settings.blurScale) : renderWidth;
    const modifiers = [];
    for (const { start, end, weights } of manifest.modifiers ?? []) {
      const length = lengths[weights];
      if (!length || !(refWidth > 0) || length % (4 * refWidth))
        throw Error('Invalid priority map dimensions');
      const bytes = await read(length, offsets[weights]);
      modifiers.push({
        start,
        end,
        width: refWidth,
        height: length / (4 * refWidth),
        gzipBase64: gzipSync(bytes).toString('base64'),
      });
    }
    return {
      version: 1,
      id,
      title,
      settings: profileSettings,
      sampling: {
        interval: source.interval,
        crop: source.crop ?? null,
        speedBytes: source.frames.map(({ speedByte }, i) => speedByte ?? (bakedTiming?.[100 + i] || 10)),
      },
      view: Object.fromEntries(
        ['gray', 'motion', 'centers', 'priority', 'motionFlow', 'loop', 'ghost', 'baseBlobs', 'brush']
          .filter((key) => Object.hasOwn(view, key))
          .map((key) => [key, view[key]]),
      ),
      modifiers,
    };
  } finally {
    await file.close();
  }
}

module.exports = { projectProfile };
