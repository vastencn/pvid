// Live render styles for one gallery tile. The decoded file config stays intact.
'use strict';

import { choices, sliders, galleryStyle } from './gallery-style.js';
import { openProfileDialog } from './gallery-profiles.js';

export function mountSettings(tile, title, config, style, redraw, id, clip, revision, timing) {
  const toggle = tile.querySelector('.settings-toggle');
  const panel = tile.querySelector('.swarm-settings');
  const fields = tile.querySelector('.swarm-fields');
  const sync = [];
  panel.id = id;
  panel.setAttribute('aria-label', title + ' swarm settings');
  toggle.setAttribute('aria-label', 'Settings for ' + title);
  toggle.setAttribute('aria-controls', panel.id);
  toggle.disabled = false;

  function field(label) {
    const row = document.createElement('label');
    row.className = 'swarm-field';
    row.textContent = label;
    fields.append(row);
    return row;
  }

  for (const [key, label, options] of choices) {
    const select = document.createElement('select');
    options.forEach((name, value) => select.add(new Option(name, value)));
    select.dataset.setting = key;
    select.addEventListener('change', () => {
      style[key] = Number(select.value);
      redraw();
    });
    field(label).append(select);
    sync.push(() => (select.value = style[key]));
  }

  for (const [key, label, min, max, step] of sliders) {
    const input = document.createElement('input');
    Object.assign(input, { type: 'range', min, max, step });
    input.dataset.setting = key;
    const value = document.createElement('output');
    const update = () => (value.value = String(Number(style[key].toFixed(3))));
    input.addEventListener('input', () => {
      style[key] = input.valueAsNumber;
      update();
      redraw();
    });
    field(label).append(value, input);
    sync.push(() => {
      input.value = style[key];
      update();
    });
  }
  sync.forEach((update) => update());

  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
  }
  toggle.addEventListener('click', () => setOpen(panel.hidden));
  panel.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    setOpen(false);
    toggle.focus();
  });
  function apply(values) {
    Object.assign(style, values);
    sync.forEach((update) => update());
    redraw();
  }

  const report = (message) => {
    tile.querySelector('.settings-status').textContent = message;
    tile.querySelector('.timeline-status').textContent = message;
  };
  tile.querySelector('.settings-reset').onclick = () => {
    apply(config);
    report('File settings restored.');
  };
  const profileContext = {
    clip,
    exportName:
      clip
        .split('/')
        .at(-1)
        .replace(/\.swm$/i, '')
        .replace(/[^a-z0-9._-]+/gi, '-') + '-styled',
    snapshot: () => galleryStyle(style),
    snapshotTiming: timing.snapshot,
    currentRevision: () => revision,
    async acceptUpdate(saved, frameSpeeds) {
      revision = saved.revision;
      await timing.accept(frameSpeeds, saved);
      Object.assign(config, saved.settings);
      apply(saved.settings);
    },
    apply,
    report,
  };
  for (const [button, mode] of [
    ['save', 'save'],
    ['load', 'load'],
    ['export', 'export'],
    ['update', 'update-file'],
  ]) {
    tile.querySelector('.settings-' + button).onclick = () => openProfileDialog(mode, profileContext);
  }
  return profileContext;
}
