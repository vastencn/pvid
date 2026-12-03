import { galleryRequest } from './gallery-client.js';

const minimum = 0.04;

export function mountSourceEditor(onComplete) {
  const editor = document.querySelector('#source-editor');
  const video = editor.querySelector('video');
  const timeline = editor.querySelector('.source-timeline');
  const status = editor.querySelector('.source-status');
  const crop = editor.querySelector('.source-crop');
  const selection = editor.querySelector('.source-range');
  const form = document.querySelector('#gallery-create');
  const sourceChoice = form.querySelector('select');
  const create = form.querySelector('button');
  const sourceStatus = form.querySelector('[role="status"]');
  const dialog = document.querySelector('#rebake-dialog');
  const title = dialog.querySelector('h2');
  const message = dialog.querySelector('[role="status"]');
  const progress = dialog.querySelector('progress');
  const close = dialog.querySelector('button');
  const [playhead, startInput, endInput] = timeline.querySelectorAll('[data-source]');
  const multiplierInputs = [...timeline.querySelectorAll('[data-multiplier]')];
  const values = () =>
    Object.fromEntries(multiplierInputs.map((input) => [input.dataset.multiplier, input.valueAsNumber]));
  let savedMultipliers;
  let group,
    duration = 0,
    start = 0,
    end = 0;

  function sync() {
    startInput.value = start;
    endInput.value = end;
    for (const input of [startInput, endInput]) {
      const time = Number(input.value).toFixed(2) + ' s';
      input.nextElementSibling.value = time;
      input.setAttribute('aria-valuetext', time);
    }
    selection.style.setProperty('--start', (100 * start) / duration + '%');
    selection.style.setProperty('--end', (100 * end) / duration + '%');
    const changed = multiplierInputs.some(
      (input) => input.valueAsNumber !== savedMultipliers[input.dataset.multiplier],
    );
    crop.disabled = end < start + minimum - 1e-8 || (start === 0 && end === duration && !changed);
  }

  function showMultiplier(input) {
    const label = Number(input.valueAsNumber.toPrecision(3)) + '×';
    input.nextElementSibling.value = label;
    input.setAttribute('aria-valuetext', label);
  }

  function select(next) {
    group = next;
    timeline.hidden = true;
    editor.hidden = !next || next.error;
    const linked = Boolean(next?.styles?.length && (next.sourceFile || next.source));
    video.pause();
    video.hidden = !linked;
    if (linked) video.src = '/api/gallery/source?' + new URLSearchParams({ gallery: next.id });
    else video.removeAttribute('src');
    video.load();
    status.textContent = linked
      ? 'Loading source video…'
      : 'No source video and style pack are linked to this gallery.';
  }

  video.onloadedmetadata = () => {
    if (!Number.isFinite(video.duration) || video.duration < minimum) {
      status.textContent = 'Source video has no usable duration.';
      return;
    }
    duration = end = video.duration;
    start = 0;
    for (const input of [playhead, startInput, endInput]) input.max = duration;
    playhead.value = 0;
    for (const input of multiplierInputs) {
      const stored = group.multipliers?.[input.dataset.multiplier];
      const value = Number.isFinite(stored) && stored > 0 ? stored : 1;
      input.min = Math.min(0.1, value);
      input.max = Math.max(3, value);
      input.value = value;
      showMultiplier(input);
    }
    savedMultipliers = values();
    status.textContent = group.sourceFile || group.source;
    timeline.hidden = false;
    sync();
  };
  video.onerror = () => {
    if (!video.hasAttribute('src')) return;
    timeline.hidden = true;
    status.textContent = 'Could not play the linked source from the vids folder.';
  };
  video.ontimeupdate = () => {
    playhead.value = video.currentTime;
  };
  playhead.oninput = () => {
    video.currentTime = playhead.valueAsNumber;
  };
  startInput.oninput = () => {
    start = Math.max(0, Math.min(startInput.valueAsNumber, end - minimum));
    video.pause();
    video.currentTime = start;
    sync();
  };
  endInput.oninput = () => {
    end = Math.min(duration, Math.max(endInput.valueAsNumber, start + minimum));
    video.pause();
    video.currentTime = end;
    sync();
  };
  for (const input of multiplierInputs) {
    input.oninput = () => {
      input.value = Number(input.valueAsNumber.toPrecision(3));
      showMultiplier(input);
      sync();
    };
  }

  dialog.oncancel = (event) => {
    if (close.disabled) event.preventDefault();
  };

  async function refresh() {
    const selected = sourceChoice.value;
    sourceChoice.disabled = create.disabled = true;
    sourceStatus.textContent = '';
    try {
      const files = await galleryRequest('sources');
      sourceChoice.replaceChildren(
        new Option(files.length ? 'Select a video' : 'No unused videos', ''),
        ...files.map((file) => new Option(file, file)),
      );
      sourceChoice.disabled = files.length === 0;
      if (files.includes(selected)) sourceChoice.value = selected;
      create.disabled = !sourceChoice.value;
    } catch (error) {
      sourceStatus.textContent = 'Could not list source videos. ' + error.message;
    }
  }

  async function runBake({ action, endpoint, payload, preparing, cropping }) {
    title.textContent = action;
    close.disabled = true;
    progress.removeAttribute('value');
    message.textContent = preparing;
    dialog.showModal();
    try {
      let job = await galleryRequest(endpoint, 'POST', payload);
      while (job.phase !== 'complete' && job.phase !== 'failed') {
        if (job.phase === 'baking') {
          progress.max = job.total;
          progress.value = job.completed;
          message.textContent = cropping
            ? `Rebaking ${job.index} of ${job.total} · ${job.label}`
            : `${job.completed} of ${job.total} clips baked`;
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
        job = await galleryRequest('rebakes/' + job.id);
      }
      if (job.phase === 'failed') throw Error(job.error);
      progress.max = progress.value = job.total;
      message.textContent = `Gallery ${job.gallery.split('/').at(-1)} is ready with ${job.total} clips.`;
      await onComplete(job.gallery);
    } catch (error) {
      message.textContent = error.message;
    } finally {
      await refresh();
      close.disabled = false;
    }
  }

  sourceChoice.onchange = () => {
    create.disabled = !sourceChoice.value;
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (!sourceChoice.value) return;
    void runBake({
      action: 'Create gallery',
      endpoint: 'bakes',
      payload: { video: sourceChoice.value },
      preparing: 'Preparing ' + sourceChoice.value + '…',
    });
  };
  crop.onclick = () => {
    video.pause();
    const range = start > 0 || end < duration ? { start, end } : {};
    void runBake({
      action: 'Crop & rebake',
      endpoint: 'rebakes',
      payload: { gallery: group.id, ...range, multipliers: values() },
      preparing: range.start !== undefined ? 'Creating the cropped video…' : 'Preparing the source video…',
      cropping: true,
    });
  };

  void refresh();
  return { select };
}
