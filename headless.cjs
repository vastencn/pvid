// Run the same V2 project tools in a headless Chromium browser.
'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { bakeMultipliers, multiplierOptions } = require('./scripts/bake-multipliers.cjs');

const usage = `Usage: node headless.cjs <input> <output.swmp|output.swm> [--bake] [--profile <file.json>]

Input can be a project (.swmp), a baked asset (.swm), an image, or a video.
--bake refits the editable source. SWM output bakes automatically if needed.
--profile loads a fresh video with the saved style settings and without source paint masks.
--min-stagger-multiplier <n>, --max-stagger-multiplier <n>, --blobs-multiplier <n> scale the bake settings (default 1).
Set SWM_BROWSER to the path of an Edge, Chrome, or Chromium executable.
Choose a new output filename. Requires Node.js 22 or newer.`;

async function browserExecutable() {
  if (process.env.SWM_BROWSER) return process.env.SWM_BROWSER;
  const candidates = [
    ...[process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA]
      .filter(Boolean)
      .flatMap((root) => [
        path.join(root, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        path.join(root, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      ]),
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/usr/bin/google-chrome',
  ];
  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // Check the next installation location.
    }
  }
  throw Error('No browser found. Set SWM_BROWSER to an Edge, Chrome, or Chromium executable.');
}

async function connect(url) {
  const socket = new WebSocket(url);
  await Promise.race([
    once(socket, 'open'),
    once(socket, 'error').then(() => {
      throw Error('Could not connect to the browser');
    }),
  ]);
  const pending = new Map();
  let nextId = 0;
  socket.addEventListener('message', ({ data }) => {
    const response = JSON.parse(data);
    const request = pending.get(response.id);
    if (!request) return;
    pending.delete(response.id);
    if (response.error) request.reject(Error(response.error.message));
    else request.resolve(response.result);
  });
  socket.addEventListener('close', () => {
    for (const { reject } of pending.values()) reject(Error('The headless browser closed unexpectedly'));
    pending.clear();
  });

  function send(method, params = {}) {
    if (socket.readyState !== WebSocket.OPEN)
      return Promise.reject(Error('The headless browser is disconnected'));
    return new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails)
      throw Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  }

  return { send, evaluate, close: () => socket.close() };
}

async function exportFile(client, output, size) {
  const handle = await fs.open(output, 'wx');
  let complete = false;
  try {
    const blockSize = 512 * 1024;
    for (let offset = 0; offset < size; offset += blockSize) {
      const encoded = await client.evaluate(`(async () => {
        const bytes = new Uint8Array(await window.headlessOutput.slice(${offset}, ${offset + blockSize}).arrayBuffer());
        let data = '';
        for (let i = 0; i < bytes.length; i += 8192) data += String.fromCharCode(...bytes.subarray(i, i + 8192));
        return btoa(data);
      })()`);
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.length !== Math.min(blockSize, size - offset)) throw Error('Incomplete browser output');
      await handle.writeFile(bytes);
    }
    complete = true;
  } finally {
    await handle.close();
    if (!complete) await fs.unlink(output);
  }
}

async function run(input, output, rebake, styleProfile, multipliers) {
  await fs.access(input);
  const format = path.extname(output).toLowerCase();
  if (format !== '.swmp' && format !== '.swm') throw Error('Output must end in .swmp or .swm');
  const executable = await browserExecutable();
  const tempRoot = await fs.realpath(os.tmpdir());
  const profile = await fs.mkdtemp(path.join(tempRoot, 'swm-headless-'));
  let browser;
  let client;
  try {
    browser = spawn(
      executable,
      [
        '--headless=new',
        '--no-first-run',
        '--disable-extensions',
        '--disable-background-networking',
        '--enable-unsafe-swiftshader',
        '--use-angle=swiftshader',
        '--remote-debugging-port=0',
        '--user-data-dir=' + profile,
        'about:blank',
      ],
      { windowsHide: true, stdio: 'ignore' },
    );
    let spawnError;
    browser.on('error', (error) => {
      spawnError = error;
    });
    let port;
    for (let attempt = 0; attempt < 150 && !port; attempt++) {
      if (spawnError) throw spawnError;
      if (browser.exitCode !== null) throw Error('The headless browser could not start');
      try {
        port = (await fs.readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split(/\s+/)[0];
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await delay(100);
      }
    }
    if (!port) throw Error('Timed out starting the headless browser');
    const tabs = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
    const tab = tabs.find(({ type }) => type === 'page');
    if (!tab) throw Error('Headless browser has no page');
    client = await connect(tab.webSocketDebuggerUrl);
    const page = await client.send('Page.navigate', {
      url: pathToFileURL(path.join(__dirname, 'V2.html')).href + '?native',
    });
    if (page.errorText) throw Error(page.errorText);
    let ready = false;
    for (let attempt = 0; attempt < 150 && !ready; attempt++) {
      const status = await client.evaluate(`({
        ready: !!window.swmDemo?.project,
        failed: document.getElementById('backend')?.textContent === 'ERROR',
        message: document.getElementById('status')?.textContent
      })`);
      if (status.failed) throw Error(status.message);
      ready = status.ready;
      if (!ready) await delay(100);
    }
    if (!ready) throw Error('Timed out starting the project renderer');

    await client.evaluate(`(() => {
      const input = document.createElement('input');
      input.type = 'file';
      input.id = 'headlessInput';
      document.body.append(input);
    })()`);
    const { root } = await client.send('DOM.getDocument');
    const { nodeId } = await client.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector: '#headlessInput',
    });
    await client.send('DOM.setFileInputFiles', { nodeId, files: [input] });
    const size = await client.evaluate(`(async () => {
      const project = window.swmDemo.project;
      const input = document.getElementById('headlessInput').files[0];
      const profile = ${JSON.stringify(styleProfile ?? null)};
      const multipliers = ${JSON.stringify(multipliers)};
      if (profile) await project.loadProfileVideo(input, profile);
      else await project.load(input);
      if (${rebake}) await project.bake(multipliers);
      if (${format === '.swm'}) {
        try {
          window.headlessOutput = project.exportBake();
        } catch {
          await project.bake(multipliers);
          window.headlessOutput = project.exportBake();
        }
      } else window.headlessOutput = await project.save();
      return window.headlessOutput.size;
    })()`);
    await exportFile(client, output, size);
    console.log(output + ' (' + size + ' bytes)');
  } finally {
    if (client) {
      await client.send('Browser.close').catch(() => {});
      client.close();
    }
    if (browser && browser.exitCode === null) browser.kill();
    // Remove only the fresh profile created under the resolved temporary directory.
    if (path.dirname(profile) === tempRoot && path.basename(profile).startsWith('swm-headless-'))
      await fs.rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 }).catch(() => {});
  }
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(usage);
    return;
  }
  const [input, output, ...options] = args;
  let rebake = false,
    profile;
  const overrides = {};
  for (let i = 0; i < options.length; i++) {
    if (options[i] === '--bake' && !rebake) rebake = true;
    else if (options[i] === '--profile' && !profile && options[i + 1]) {
      profile = JSON.parse(await fs.readFile(options[++i], 'utf8'));
    } else if (Object.hasOwn(multiplierOptions, options[i])) {
      overrides[multiplierOptions[options[i]]] = Number(options[++i]);
    } else throw Error(usage);
  }
  if (!input || !output) throw Error(usage);
  if (typeof WebSocket === 'undefined') throw Error('Node.js 22 or newer is required');
  const multipliers = bakeMultipliers(overrides);
  const scaled = Object.values(multipliers).some((value) => value !== 1);
  if (scaled && path.extname(input).toLowerCase() === '.swm')
    throw Error('An editable source is required to rebake with multipliers.');
  await run(path.resolve(input), path.resolve(output), rebake || scaled, profile, multipliers);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
