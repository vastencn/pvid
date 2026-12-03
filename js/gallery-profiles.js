import { galleryRequest } from './gallery-client.js';

const dialog = document.getElementById('profile-dialog');
const form = document.getElementById('profile-form');
const get = (name) => document.getElementById('profile-' + name);
const name = get('name');
const list = get('list');
const update = get('update');
const status = get('status');
const submit = get('submit');
const edit = get('edit');
const remove = get('delete');
const fieldset = form.querySelector('fieldset');
let operation,
  context,
  profiles,
  selected,
  generation = 0;

const actions = {
  save: ['Save profile', 'Save profile'],
  load: ['Load profile', 'Load profile'],
  edit: ['Edit profile', 'Save changes'],
  delete: ['Delete profile', 'Delete profile'],
  export: ['Export SWM', 'Export SWM'],
  'crop-end': ['Crop clip end', 'Crop end'],
  'update-file': ['Update SWM file', 'Update file'],
};

const writesClip = (action) => action === 'crop-end' || action === 'update-file';

function show(next) {
  operation = next;
  const [title, action] = actions[next];
  const withName = next === 'save' || next === 'edit' || next === 'export';
  get('dialog-title').textContent = title;
  get('name-label').textContent = next === 'export' ? 'Export file name' : 'Profile name';
  get('name-row').hidden = !withName;
  name.required = withName;
  name.value = next === 'edit' ? selected.name : next === 'export' ? context.exportName : '';
  get('list-row').hidden = next !== 'load';
  get('update-row').hidden = next !== 'edit';
  get('confirm').hidden = next !== 'delete' && !writesClip(next);
  if (next === 'delete') get('confirm').textContent = 'Delete “' + selected.name + '”?';
  if (writesClip(next)) {
    get('confirm').textContent = context.snapshotTiming().trimFrames
      ? 'Save settings and timing, and permanently trim the end of “' + context.clip + '”?'
      : 'Save the current swarm settings and frame timing to “' + context.clip + '”?';
  }
  update.checked = false;
  edit.hidden = remove.hidden = next !== 'load';
  submit.textContent = action;
  submit.disabled = next === 'load' && !profiles.length;
  status.textContent = '';
  if (dialog.open && withName) {
    name.focus();
    name.select();
  }
}

async function run(task) {
  const id = generation;
  fieldset.disabled = true;
  status.textContent = '';
  try {
    const result = await task();
    if (id === generation && dialog.open) return result;
  } catch (error) {
    if (id === generation && dialog.open) status.textContent = error.message;
  } finally {
    if (id === generation) fieldset.disabled = false;
  }
}

async function listProfiles() {
  const available = await run(() => galleryRequest('profiles'));
  if (!available) return;
  profiles = available;
  list.replaceChildren(...profiles.map((profile) => new Option(profile.name, profile.id)));
  submit.disabled = edit.disabled = remove.disabled = !profiles.length;
  if (!profiles.length) status.textContent = 'No saved profiles yet.';
}

export function openProfileDialog(mode, tile) {
  generation++;
  context = tile;
  profiles = [];
  fieldset.disabled = false;
  show(mode);
  if (!dialog.open) dialog.showModal();
  if (mode === 'load') {
    list.replaceChildren();
    submit.disabled = edit.disabled = remove.disabled = true;
    void listProfiles();
  } else {
    name.focus();
    name.select();
  }
}

function selectFor(next) {
  selected = profiles.find((profile) => profile.id === list.value);
  if (selected) show(next);
}

edit.onclick = () => selectFor('edit');
remove.onclick = () => selectFor('delete');
get('cancel').onclick = () => dialog.close();

form.onsubmit = async (event) => {
  event.preventDefault();
  const tile = context;
  const current = operation;
  if (current === 'load') {
    const profile = profiles.find((entry) => entry.id === list.value);
    if (!profile) return;
    tile.apply(profile.settings);
    tile.report('Loaded “' + profile.name + '”.');
    dialog.close();
    return;
  }
  const value = name.value.trim();
  const useCurrent = update.checked;
  const updateTiming = writesClip(current) ? tile.snapshotTiming() : undefined;
  const result = await run(async () => {
    switch (current) {
      case 'save':
        return galleryRequest('profiles', 'POST', { name: value, settings: tile.snapshot() });
      case 'edit':
        return galleryRequest('profiles/' + selected.id, 'PUT', {
          name: value,
          settings: useCurrent ? tile.snapshot() : selected.settings,
        });
      case 'delete':
        return galleryRequest('profiles/' + selected.id, 'DELETE');
      case 'export':
        return galleryRequest('exports', 'POST', {
          name: value,
          clip: tile.clip,
          settings: tile.snapshot(),
          ...tile.snapshotTiming(),
        });
      case 'crop-end':
      case 'update-file': {
        const saved = await galleryRequest('asset', 'PUT', {
          clip: tile.clip,
          revision: tile.currentRevision(),
          settings: tile.snapshot(),
          ...updateTiming,
        });
        await tile.acceptUpdate(saved, updateTiming);
        return saved;
      }
    }
  });
  if (!result) return;
  if (current === 'delete') {
    show('load');
    await listProfiles();
    return;
  }
  if (writesClip(current)) {
    tile.report(updateTiming.trimFrames ? 'Clip cropped and saved.' : 'File settings updated.');
  } else {
    tile.report(current === 'export' ? 'Saved ' + result.path : 'Saved profile “' + result.name + '”.');
  }
  dialog.close();
};
