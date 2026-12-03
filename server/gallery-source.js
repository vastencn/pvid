import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, realpath, rm, stat } from 'node:fs/promises';
import { extname, join, parse } from 'node:path';
import workflow from '../scripts/bake-gallery.cjs';
import multiplierTools from '../scripts/bake-multipliers.cjs';

const formats = new Map([
  ['.mp4', 'video/mp4'],
  ['.m4v', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
]);
const defaultStyles = ['1'];
const sameName = (a, b) => (process.platform === 'win32' ? a.toLowerCase() === b?.toLowerCase() : a === b);

export function gallerySources(root, readCatalog, fail) {
  let job;

  async function sourceFiles() {
    const directory = join(await realpath(root), 'vids');
    const files = await readdir(directory, { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    if (!files.length || (await realpath(directory)) !== directory) return [];
    return files
      .filter((entry) => entry.isFile() && formats.has(extname(entry.name).toLowerCase()))
      .map(({ name }) => ({ name, path: join(directory, name), directory }));
  }

  function matchesGallery(name, group) {
    return group.sourceFile ? sameName(name, group.sourceFile) : sameName(parse(name).name, group.source);
  }

  async function available() {
    const [files, groups] = await Promise.all([sourceFiles(), readCatalog()]);
    return files
      .filter(({ name }) => !groups.some((group) => matchesGallery(name, group)))
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  }

  async function find(id) {
    const group = (await readCatalog()).find((entry) => entry.id === id);
    if (!group?.styles?.length || (!group.sourceFile && !group.source)) return null;
    const matches = (await sourceFiles()).filter(({ name }) => matchesGallery(name, group));
    if (matches.length !== 1) return null;
    return {
      ...matches[0],
      styles: group.styles,
      sourceStem: group.sourceFolder ?? parse(matches[0].name).name,
    };
  }

  async function stream(req, res, id) {
    const source = await find(id);
    if (!source) fail(404, 'No source video is linked to this gallery.');
    const { size } = await stat(source.path);
    const headers = {
      'Content-Type': formats.get(extname(source.name).toLowerCase()),
      'Accept-Ranges': 'bytes',
    };
    const range = req.headers.range;
    let start = 0,
      end = size - 1;
    if (range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (match?.[1]) {
        start = Number(match[1]);
        if (match[2]) end = Math.min(end, Number(match[2]));
      } else if (match?.[2]) start = Math.max(0, size - Number(match[2]));
      else start = size;
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        return res.end();
      }
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    res.writeHead(range ? 206 : 200, { ...headers, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD' || size === 0) return res.end();
    const input = createReadStream(source.path, { start, end });
    input.on('error', () => res.destroy());
    res.on('close', () => input.destroy());
    input.pipe(res);
  }

  async function start({ gallery, start, end, multipliers } = {}) {
    const shouldCrop = start !== undefined || end !== undefined;
    if (
      shouldCrop &&
      (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start + 0.04 - 1e-8)
    )
      fail(400, 'Select at least 0.04 seconds of source video.');
    let factors;
    try {
      factors = multiplierTools.bakeMultipliers(multipliers);
    } catch (error) {
      fail(400, error.message);
    }
    const source = await find(gallery);
    if (!source) fail(404, 'No source video is linked to this gallery.');
    job = newJob(shouldCrop ? 'cropping' : 'preparing');
    if (shouldCrop) void rebake(job, source, start, end, factors);
    else void bake(job, source.path, source.styles, 1, source.sourceStem, factors);
    return job;
  }

  async function create(video) {
    if (typeof video !== 'string' || !video) fail(400, 'Select a source video.');
    const source = (await available()).find(({ name }) => name === video);
    if (!source) fail(409, 'This video is unavailable or already has a gallery.');
    job = newJob('preparing');
    void bake(job, source.path, defaultStyles, 3);
    return job;
  }

  function newJob(phase) {
    if (job && job.phase !== 'failed' && job.phase !== 'complete')
      fail(409, 'A gallery bake is already running.');
    return { id: randomUUID(), phase };
  }

  async function bake(status, input, styles, workers, sourceStem, multipliers) {
    try {
      status.gallery = await workflow.bakeGallery(input, styles, workers, {
        outputRoot: root,
        sourceStem,
        multipliers,
        onProgress: (progress) => Object.assign(status, progress, { phase: 'baking' }),
      });
      status.phase = 'complete';
    } catch (error) {
      status.error = error.message;
      status.phase = 'failed';
    }
  }

  async function rebake(status, source, start, end, multipliers) {
    const name = parse(source.name).name.slice(0, 100) + '-crop-' + status.id + '.mp4';
    const output = join(source.directory, name);
    try {
      await crop(source.path, output, start, end);
    } catch (error) {
      await rm(output, { force: true }).catch(() => {});
      status.error = error.message;
      status.phase = 'failed';
      return;
    }
    await bake(status, output, source.styles, 1, source.sourceStem, multipliers);
  }

  function status(id) {
    if (!job || job.id !== id) fail(404, 'Gallery bake job not found.');
    return job;
  }

  return { available, create, stream, start, status };
}

async function crop(input, output, start, end) {
  const ffmpeg =
    process.env.SWM_FFMPEG ||
    (await import('@ffmpeg-installer/ffmpeg').catch(() => null))?.default.path ||
    'ffmpeg';
  return new Promise((resolve, reject) => {
    const child = spawn(
      ffmpeg,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-nostdin',
        '-n',
        '-ss',
        String(start),
        '-i',
        input,
        '-t',
        String(end - start),
        '-map',
        '0:v:0',
        '-map',
        '0:a?',
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '18',
        '-vf',
        'pad=ceil(iw/2)*2:ceil(ih/2)*2',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-movflags',
        '+faststart',
        output,
      ],
      { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true },
    );
    let errors = '';
    child.stderr.setEncoding('utf8').on('data', (chunk) => {
      errors = (errors + chunk).slice(-2000);
    });
    child.once('error', (error) =>
      reject(
        error.code === 'ENOENT'
          ? Error(
              'FFmpeg is required to crop the source video. Set SWM_FFMPEG to its executable or install the gallery dependencies.',
            )
          : error,
      ),
    );
    child.once('close', (code) => {
      if (code === 0) resolve();
      else reject(Error('Source crop failed. ' + errors.trim()));
    });
  });
}
