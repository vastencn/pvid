'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { projectProfile } = require('./style-profile.cjs');

const root = path.resolve(__dirname, '..');
const usage = `Usage:
  npm run bake:gallery -- <video> [--style 1] [--style 2] [--jobs 3]
  node scripts/bake-gallery.cjs pack <style-number> <one.swmp> <two.swmp> ...
  node scripts/bake-gallery.cjs export-profile <video.swmp> <profile.json>

Repeated --style arguments include multiple packs in one new numbered gallery.
Defaults to Style 1 and one headless browser. Use Node.js 22 or newer.`;

function styleId(value) {
  if (!/^[1-9]\d{0,3}$/.test(value)) throw Error('Style must be a positive number.');
  return value;
}

function titleOf(file) {
  return path.basename(file, path.extname(file)).replace(/^\d+-/, '').replace(/[-_]+/g, ' ');
}

async function writeJson(file, data) {
  await fs.writeFile(file, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
}

async function pack(style, inputs) {
  if (!inputs.length || inputs.length > 26) throw Error('Provide 1 to 26 project paths.');
  const directory = path.join(root, 'styles', 'style-' + style);
  const profiles = await Promise.all(
    inputs.map(async (input, i) => {
      const id = style + String.fromCharCode(65 + i);
      return projectProfile(input, id, titleOf(input));
    }),
  );
  await fs.mkdir(path.dirname(directory), { recursive: true });
  await fs.mkdir(directory);
  for (const profile of profiles) await writeJson(path.join(directory, profile.id + '.json'), profile);
  await writeJson(path.join(directory, 'style.json'), {
    version: 1,
    title: 'Style ' + style,
    profiles: profiles.map(({ id }) => id + '.json'),
  });
  console.log(path.relative(root, directory));
}

async function readPack(style) {
  const directory = path.join(root, 'styles', 'style-' + style);
  const manifest = JSON.parse(await fs.readFile(path.join(directory, 'style.json'), 'utf8'));
  if (manifest.version !== 1 || !Array.isArray(manifest.profiles) || !manifest.profiles.length)
    throw Error('Invalid Style ' + style + ' manifest.');
  return Promise.all(
    manifest.profiles.map(async (file) => {
      if (!new RegExp('^' + style + '[A-Z]\\.json$').test(file))
        throw Error('Invalid style profile name: ' + file);
      const input = path.join(directory, file);
      const { id, title, version } = JSON.parse(await fs.readFile(input, 'utf8'));
      if (version !== 1 || id + '.json' !== file || typeof title !== 'string' || !title.trim())
        throw Error('Invalid style profile: ' + file);
      return { input, id, title };
    }),
  );
}

function bake(input, output, profile) {
  return new Promise((resolve, reject) => {
    const job = spawn(
      process.execPath,
      [path.join(root, 'headless.cjs'), input, output, '--bake', '--profile', profile],
      { stdio: 'inherit', windowsHide: true },
    );
    job.once('error', reject);
    job.once('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(Error('Bake failed for ' + path.basename(profile) + ' (' + (signal ?? code) + ')'));
    });
  });
}

async function publish(galleries, staging, manifest) {
  while (true) {
    const entries = await fs.readdir(galleries);
    const numbers = entries.filter((name) => /^[1-9]\d*$/.test(name)).map(Number);
    if (entries.includes('gallery-one')) numbers.push(1);
    const n = 1 + Math.max(0, ...numbers);
    const target = path.join(galleries, String(n));
    const json = path.join(staging, 'gallery.json');
    await fs.writeFile(
      json,
      JSON.stringify({ version: 1, title: 'Gallery ' + n + ' · ' + manifest.source, ...manifest }, null, 2) +
        '\n',
    );
    try {
      await fs.rename(staging, target);
      return target;
    } catch (error) {
      // Another completed run may have published this number first.
      if (!(await fs.stat(target).catch(() => null))?.isDirectory()) throw error;
    }
  }
}

async function bakeGallery(input, styles, jobs, { outputRoot = root, onProgress = () => {} } = {}) {
  const video = path.resolve(input);
  await fs.access(video);
  const profiles = (await Promise.all(styles.map((id) => readPack(styleId(id))))).flat();
  if (new Set(profiles.map(({ id }) => id)).size !== profiles.length) throw Error('Duplicate profile IDs.');
  const target = path.join(outputRoot, 'galleries');
  await fs.mkdir(target, { recursive: true });
  const galleries = await fs.realpath(target);
  if (galleries !== path.join(await fs.realpath(outputRoot), 'galleries'))
    throw Error('The galleries directory must be inside this project.');
  const staging = await fs.mkdtemp(path.join(galleries, '.bake-'));
  const source = path.basename(video, path.extname(video));
  const clips = profiles.map(({ id, title }) => ({ title: id + ' · ' + title, src: id + '.swm' }));
  let next = 0,
    failure;
  try {
    await import('../js/swm-player.js');
    await Promise.all(
      Array.from({ length: Math.min(jobs, profiles.length) }, async () => {
        while (!failure && next < profiles.length) {
          const index = next++;
          const profile = profiles[index];
          const output = path.join(staging, clips[index].src);
          try {
            const label = clips[index].title;
            onProgress({ index: index + 1, total: profiles.length, label });
            console.log('Baking ' + label);
            await bake(video, output, profile.input);
            const asset = globalThis.SWMPlayer.parseSWM(await fs.readFile(output));
            if (!asset.frames.some((frame) => frame.some((word, i) => i % 2 && word & 255)))
              throw Error('The bake did not produce any visible particles.');
          } catch (error) {
            failure ??= error;
          }
        }
      }),
    );
    if (failure) throw failure;
    const output = await publish(galleries, staging, {
      source,
      sourceFile: path.basename(video),
      styles,
      clips,
    });
    console.log('Published ' + path.relative(root, output) + ' with ' + clips.length + ' SWM files.');
    return path.basename(output);
  } finally {
    // Remove only the private staging directory and files created by this run.
    if (path.dirname(staging) === galleries && path.basename(staging).startsWith('.bake-'))
      await fs.rm(staging, { recursive: true, force: true });
  }
}

async function main([input, ...args]) {
  if (!input || input === '--help' || input === '-h') return console.log(usage);
  if (input === 'pack') return pack(styleId(args.shift()), args);
  if (input === 'export-profile') {
    if (args.length !== 2) throw Error(usage);
    const [project, output] = args;
    return writeJson(output, await projectProfile(project, path.basename(output, '.json'), titleOf(project)));
  }
  const styles = [];
  let jobs = 1;
  while (args.length) {
    const option = args.shift();
    const value = args.shift();
    if (option === '--style' && value) styles.push(styleId(value));
    else if (option === '--jobs' && /^[1-7]$/.test(value)) jobs = Number(value);
    else throw Error(usage);
  }
  await bakeGallery(input, [...new Set(styles.length ? styles : ['1'])], jobs);
}

module.exports = { bakeGallery };
if (require.main === module) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
