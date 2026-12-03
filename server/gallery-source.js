import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, realpath, rm, stat } from 'node:fs/promises';
import { extname, join, parse } from 'node:path';
import workflow from '../scripts/bake-gallery.cjs';

const formats = new Map([
  ['.mp4', 'video/mp4'],
  ['.m4v', 'video/mp4'],
  ['.mov', 'video/quicktime'],
  ['.webm', 'video/webm'],
]);

export function gallerySources(root, readCatalog, fail) {
  let job;

  async function find(id) {
    const group = (await readCatalog()).find((entry) => entry.id === id);
    if (!group?.styles?.length || (!group.sourceFile && !group.source)) return null;
    const directory = join(await realpath(root), 'vids');
    const files = await readdir(directory, { withFileTypes: true }).catch((error) => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    const matches = files.filter((file) => {
      const { name } = file;
      return (
        file.isFile() &&
        formats.has(extname(name).toLowerCase()) &&
        (group.sourceFile ? name === group.sourceFile : parse(name).name === group.source)
      );
    });
    if (matches.length !== 1 || (await realpath(directory)) !== directory) return null;
    const name = matches[0].name;
    return {
      name,
      path: join(directory, name),
      directory,
      styles: group.styles,
      sourceStem: group.sourceFolder ?? parse(name).name,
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

  async function start({ gallery, start, end } = {}) {
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start + 0.04 - 1e-8)
      fail(400, 'Select at least 0.04 seconds of source video.');
    const source = await find(gallery);
    if (!source) fail(404, 'No source video is linked to this gallery.');
    if (job?.phase === 'cropping' || job?.phase === 'baking')
      fail(409, 'A gallery rebake is already running.');
    const id = randomUUID();
    job = { id, phase: 'cropping' };
    void rebake(job, source, start, end);
    return job;
  }

  async function rebake(status, source, start, end) {
    const name = parse(source.name).name.slice(0, 100) + '-crop-' + status.id + '.mp4';
    const output = join(source.directory, name);
    try {
      await crop(source.path, output, start, end);
      status.gallery = await workflow.bakeGallery(output, source.styles, 1, {
        outputRoot: root,
        sourceStem: source.sourceStem,
        onProgress: (progress) => Object.assign(status, progress, { phase: 'baking' }),
      });
      status.phase = 'complete';
    } catch (error) {
      if (status.phase === 'cropping') await rm(output, { force: true }).catch(() => {});
      status.error = error.message;
      status.phase = 'failed';
    }
  }

  function status(id) {
    if (!job || job.id !== id) fail(404, 'Rebake job not found.');
    return job;
  }

  return { stream, start, status };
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
