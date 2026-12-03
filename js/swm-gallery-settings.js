// Live render styles for one gallery tile. The decoded file config stays intact.
'use strict';

globalThis.SWMGallerySettings = (() => {
  const choices = [
    ['motion', 'Swarm type', ['Drift', 'Spiral', 'Breathing', 'Turbulence']],
    ['shape', 'Dot shape', ['Square', 'Circle']],
  ];
  const sliders = [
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

  function mount(tile, title, config, style, redraw, id) {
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
    tile.querySelector('.settings-reset').addEventListener('click', () => {
      Object.assign(style, config);
      sync.forEach((update) => update());
      redraw();
    });
  }

  return { mount };
})();
