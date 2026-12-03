import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { galleryStyle, writeGalleryStyle } from '../js/gallery-style.js';
import { gallerySources } from './gallery-source.js';
import { trimSWM } from './swm-trim.js';
import '../js/swm-player.js';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function json(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}

async function body(req) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, 'Send a JSON request.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) fail(413, 'Request is too large.');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    fail(400, 'Invalid JSON.');
  }
}

function inside(directory, path) {
  const name = relative(directory, path);
  return name !== '..' && !name.startsWith('..' + sep) && !isAbsolute(name);
}

function label(name) {
  return name.replace(/[-_]+/g, ' ').replace(/\b\w/g, (character) => character.toUpperCase());
}

async function replaceFile(file, data) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temp, data, { flag: 'wx' });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
}

function revisionOf(bytes) {
  return '"' + createHash('sha256').update(bytes).digest('hex') + '"';
}

async function catalog(directory, exports) {
  const children = await readdir(directory, { withFileTypes: true }).catch((error) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!children) return [];
  const folders = children.filter((item) => item.isDirectory() && !item.name.startsWith('.'));
  const runs = await Promise.all(
    folders.map(async ({ name }) => {
      const entries = await readdir(join(directory, name), { withFileTypes: true });
      return entries
        .filter((entry) => entry.isDirectory() && /^[1-9]\d*$/.test(entry.name))
        .map((entry) => name + '/' + entry.name);
    }),
  );
  const directories = ['', ...folders.map(({ name }) => name), ...runs.flat()];
  const galleries = await Promise.all(
    directories.map(async (id) => {
      const base = join(directory, id);
      const title = /^\d+$/.test(id) ? 'Gallery ' + id : id ? label(id) : 'Galleries';
      try {
        let manifest;
        try {
          manifest = JSON.parse(await readFile(join(base, 'gallery.json'), 'utf8'));
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        if (!manifest) {
          const loose = (await readdir(base, { withFileTypes: true }))
            .filter((entry) => entry.isFile() && extname(entry.name).toLowerCase() === '.swm')
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
          if (!loose.length) return null;
          manifest = {
            version: 1,
            clips: loose.map(({ name }) => ({ title: label(name.slice(0, -4)), src: name })),
          };
        }
        if (manifest.version !== 1 || !Array.isArray(manifest.clips))
          throw Error('Invalid gallery manifest.');
        const exported = manifest.exportFolder !== undefined;
        if (exported && (manifest.exportFolder !== id || !id.includes('/')))
          throw Error('Invalid gallery export folder.');
        const assetRoot = exported ? exports : directory;
        const assetFolder = exported ? join(exports, id) : base;
        const clips = manifest.clips.map(({ title, src }) => {
          if (
            typeof title !== 'string' ||
            !title.trim() ||
            typeof src !== 'string' ||
            isAbsolute(src) ||
            /^[a-z][a-z0-9+.-]*:/i.test(src) ||
            (exported && /[/\\:]/.test(src)) ||
            extname(src).toLowerCase() !== '.swm'
          )
            throw Error('Invalid clip in gallery manifest.');
          const path = resolve(assetFolder, src);
          if (!inside(exported ? assetFolder : directory, path))
            throw Error('Clip path is outside its asset folder.');
          return {
            title,
            id: (exported ? '@exports/' : '') + relative(assetRoot, path).split(sep).join('/'),
          };
        });
        return {
          id,
          title: typeof manifest.title === 'string' && manifest.title.trim() ? manifest.title : title,
          source: typeof manifest.source === 'string' ? manifest.source : undefined,
          sourceFile: typeof manifest.sourceFile === 'string' ? manifest.sourceFile : undefined,
          sourceFolder: exported ? id.split('/')[0] : undefined,
          multipliers: manifest.multipliers,
          styles:
            Array.isArray(manifest.styles) && manifest.styles.every((id) => /^[1-9]\d{0,3}$/.test(id))
              ? manifest.styles
              : undefined,
          clips,
        };
      } catch (error) {
        return { id, title, error: error.message, clips: [] };
      }
    }),
  );
  return galleries.filter(Boolean).sort((a, b) => {
    const number = (id) => {
      const name = id.split('/').at(-1);
      return id === 'gallery-one' ? 1 : /^\d+$/.test(name) ? Number(name) : Infinity;
    };
    return number(a.id) - number(b.id) || a.title.localeCompare(b.title, undefined, { numeric: true });
  });
}

function profileStore(file) {
  let queue = Promise.resolve();
  async function read() {
    try {
      const data = JSON.parse(await readFile(file, 'utf8'));
      if (data.version !== 1 || !Array.isArray(data.profiles)) throw Error('Invalid profile store.');
      return data.profiles;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw error;
    }
  }
  function change(update) {
    const mutation = queue.then(async () => {
      const profiles = await read();
      const result = update(profiles);
      await mkdir(dirname(file), { recursive: true });
      await replaceFile(file, JSON.stringify({ version: 1, profiles }, null, 2) + '\n');
      return result;
    });
    queue = mutation.catch(() => {});
    return mutation;
  }
  return { read, change };
}

function style(value) {
  try {
    return galleryStyle(value);
  } catch (error) {
    fail(400, error.message);
  }
}

async function handleProfiles(req, res, store, id) {
  if (req.method === 'GET' && !id)
    return json(
      res,
      200,
      (await store.read()).sort((a, b) => a.name.localeCompare(b.name)),
    );

  if (req.method === 'DELETE' && id) {
    await store.change((profiles) => {
      const index = profiles.findIndex((profile) => profile.id === id);
      if (index < 0) fail(404, 'Profile not found.');
      profiles.splice(index, 1);
    });
    return json(res, 200, { deleted: true });
  }
  const create = req.method === 'POST' && !id;
  if (!create && !(req.method === 'PUT' && id)) fail(405, 'Method not allowed.');
  const data = await body(req);
  const name = typeof data?.name === 'string' ? data.name.trim() : '';
  if (!name || name.length > 80) fail(400, 'Enter a profile name of 1 to 80 characters.');
  const settings = style(data?.settings);
  const profile = await store.change((profiles) => {
    const index = create ? -1 : profiles.findIndex((entry) => entry.id === id);
    if (!create && index < 0) fail(404, 'Profile not found.');
    if (profiles.some((entry, i) => i !== index && entry.name.toLowerCase() === name.toLowerCase()))
      fail(409, 'A profile already uses that name.');
    const next = { id: create ? randomUUID() : id, name, settings };
    if (create) profiles.push(next);
    else profiles[index] = next;
    return next;
  });
  return json(res, create ? 201 : 200, profile);
}

export function galleryApi(dataRoot) {
  return {
    name: 'pvideo-gallery',
    configureServer(server) {
      const root = dataRoot ?? server.config.root;
      const galleries = join(root, 'galleries');
      const exports = join(root, 'exports');
      const profiles = profileStore(join(root, '.gallery-data', 'profiles.json'));
      const sources = gallerySources(root, () => catalog(galleries, exports), fail);
      let assetUpdates = Promise.resolve();

      async function readClip(id) {
        if (
          typeof id !== 'string' ||
          isAbsolute(id) ||
          /^[a-z]:/i.test(id) ||
          extname(id).toLowerCase() !== '.swm'
        )
          fail(400, 'Invalid clip path.');
        const exported = id.startsWith('@exports/');
        const directory = exported ? exports : galleries;
        const name = exported ? id.slice('@exports/'.length) : id;
        if (exported && !/^(?!\.)[^/\\:]+\/[1-9]\d*\/[^/\\:]+$/.test(name))
          fail(400, 'Invalid batch clip path.');
        const path = resolve(directory, name);
        if (!inside(directory, path)) fail(400, 'Invalid clip path.');
        const file = await realpath(path);
        const confined = await realpath(directory);
        const assetFolder = exported ? join(confined, dirname(name)) : confined;
        if (!inside(await realpath(root), confined) || !inside(assetFolder, file))
          fail(400, 'Clip is outside its asset folder.');
        return { file, bytes: await readFile(file) };
      }

      function applyStyle(bytes, settings, { frameSpeeds, playSpeed, trimFrames }) {
        let asset;
        try {
          asset = SWMPlayer.parseSWM(bytes);
        } catch (error) {
          fail(400, error.message);
        }
        if (frameSpeeds !== undefined) {
          if (
            !Array.isArray(frameSpeeds) ||
            frameSpeeds.length !== asset.frames.length ||
            !frameSpeeds.every((speed) => Number.isInteger(speed) && speed >= 1 && speed <= 255)
          )
            fail(400, 'Frame timing must include one valid speed byte for every keyframe.');
          bytes.set(frameSpeeds, 100);
        }
        if (playSpeed !== undefined) {
          if (!Number.isFinite(playSpeed) || playSpeed < Math.fround(0.01) || playSpeed > 100)
            fail(400, 'Global playback speed is out of range.');
          bytes.writeFloatLE(playSpeed, 96);
        }
        writeGalleryStyle(bytes, settings);
        if (trimFrames === undefined) return bytes;
        if (!Number.isInteger(trimFrames) || trimFrames < 1 || trimFrames > asset.frames.length)
          fail(400, 'End trim must be on a valid frame boundary.');
        return trimSWM(bytes, asset, trimFrames);
      }

      function updateClip(clip, revision, settings, timing) {
        const update = assetUpdates.then(async () => {
          const { file, bytes } = await readClip(clip);
          if (revision !== revisionOf(bytes))
            fail(409, 'The SWM file has changed. Reload the gallery before updating it.');
          const updated = applyStyle(bytes, settings, timing);
          const saved = SWMPlayer.parseSWM(updated);
          await replaceFile(file, updated);
          return {
            revision: revisionOf(updated),
            settings: galleryStyle(saved.config),
            frameCount: saved.frames.length,
          };
        });
        assetUpdates = update.catch(() => {});
        return update;
      }

      async function route(req, res) {
        const { host, origin } = req.headers;
        if (
          !/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host ?? '') ||
          (origin && origin !== 'http://' + host)
        )
          fail(403, 'The gallery API is available from the local gallery page.');
        const url = new URL(req.url, 'http://' + host);
        if (url.pathname === '/api/gallery/catalog' && req.method === 'GET')
          return json(res, 200, await catalog(galleries, exports));
        if (url.pathname === '/api/gallery/source' && ['GET', 'HEAD'].includes(req.method))
          return sources.stream(req, res, url.searchParams.get('gallery'));
        if (url.pathname === '/api/gallery/sources' && req.method === 'GET')
          return json(
            res,
            200,
            (await sources.available()).map(({ name }) => name),
          );
        if (url.pathname === '/api/gallery/bakes' && req.method === 'POST')
          return json(res, 202, await sources.create((await body(req))?.video));
        if (url.pathname === '/api/gallery/rebakes' && req.method === 'POST')
          return json(res, 202, await sources.start((await body(req)) ?? {}));
        const rebake = /^\/api\/gallery\/rebakes\/([a-f\d-]{36})$/.exec(url.pathname);
        if (rebake && req.method === 'GET') return json(res, 200, sources.status(rebake[1]));
        if (url.pathname === '/api/gallery/asset' && req.method === 'GET') {
          const { bytes } = await readClip(url.searchParams.get('clip'));
          res.writeHead(200, {
            'Content-Type': 'application/octet-stream',
            'Cache-Control': 'no-store',
            ETag: revisionOf(bytes),
          });
          return res.end(bytes);
        }
        if (url.pathname === '/api/gallery/asset' && req.method === 'PUT') {
          const { clip, revision, settings, frameSpeeds, playSpeed, trimFrames } = (await body(req)) ?? {};
          if (typeof revision !== 'string') fail(400, 'Reload the gallery before updating this SWM file.');
          return json(
            res,
            200,
            await updateClip(clip, revision, style(settings), { frameSpeeds, playSpeed, trimFrames }),
          );
        }
        if (url.pathname === '/api/gallery/exports' && req.method === 'POST') {
          const data = await body(req);
          const { name, clip } = data ?? {};
          if (
            typeof name !== 'string' ||
            !/^[a-z\d][a-z\d._-]{0,79}$/i.test(name) ||
            name.endsWith('.') ||
            /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
          )
            fail(400, 'Use 1 to 80 letters, numbers, dots, underscores, or dashes for the file name.');
          const { bytes } = await readClip(clip);
          const updated = applyStyle(bytes, style(data.settings), data);
          await mkdir(exports, { recursive: true });
          if (!inside(await realpath(root), await realpath(exports)))
            fail(403, 'Export folder is outside the project.');
          const file = name.toLowerCase().endsWith('.swm') ? name : name + '.swm';
          await writeFile(join(exports, file), updated, { flag: 'wx' });
          return json(res, 201, { path: 'exports/' + file });
        }
        const match = /^\/api\/gallery\/profiles(?:\/([a-f\d-]{36}))?$/.exec(url.pathname);
        if (match) return handleProfiles(req, res, profiles, match[1]);
        fail(404, 'Gallery endpoint not found.');
      }

      server.middlewares.use((req, res, next) => {
        if (!req.url.startsWith('/api/gallery/')) return next();
        route(req, res).catch((error) => {
          if (res.headersSent) return res.destroy();
          const status =
            error.status ?? (error.code === 'ENOENT' ? 404 : error.code === 'EEXIST' ? 409 : 500);
          const message = error.status
            ? error.message
            : status === 404
              ? 'File not found.'
              : status === 409
                ? 'That export already exists. Choose a new name.'
                : 'Could not access the gallery data.';
          if (status === 500) server.config.logger.error(error.stack);
          json(res, status, { error: message });
        });
      });
    },
  };
}
