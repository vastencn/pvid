import { galleryRequest } from './gallery-client.js';

const minimum = 0.04;

export function mountSourceEditor(onComplete) {
  const editor = document.querySelector('#source-editor');
  const video = editor.querySelector('video');
  const timeline = editor.querySelector('.source-timeline');
  const status = editor.querySelector('.source-status');
  const crop = editor.querySelector('.source-crop');
  const selection = editor.querySelector('.source-range');
  const dialog = document.querySelector('#rebake-dialog');
  const message = dialog.querySelector('[role="status"]');
  const progress = dialog.querySelector('progress');
  const close = dialog.querySelector('button');
  const [playhead, startInput, endInput] = timeline.querySelectorAll('input');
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
    crop.disabled = end < start + minimum - 1e-8 || (start === 0 && end === duration);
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

  dialog.oncancel = (event) => {
    if (close.disabled) event.preventDefault();
  };
  crop.onclick = async () => {
    video.pause();
    close.disabled = true;
    progress.removeAttribute('value');
    message.textContent = 'Creating the cropped video…';
    dialog.showModal();
    try {
      let job = await galleryRequest('rebakes', 'POST', { gallery: group.id, start, end });
      while (job.phase === 'cropping' || job.phase === 'baking') {
        if (job.phase === 'baking') {
          progress.max = job.total;
          progress.value = job.index - 1;
          message.textContent = `Rebaking ${job.index} of ${job.total} · ${job.label}`;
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
      close.disabled = false;
    }
  };

  return { select };
}
