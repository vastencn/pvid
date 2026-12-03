import './speed-track.js';
import { openProfileDialog } from './gallery-profiles.js';

const seconds = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const zoomLevels = [1, 2, 4, 8, 16, 32];
const clamp = (value, min, max) => Math.max(min, Math.min(value, max));

export function mountTimeline(
  tile,
  title,
  index,
  { asset, seek, setSpeeds, setGlobalSpeed, resetSpeeds, profile, getEndFrame, setEndFrame },
) {
  const toggle = tile.querySelector('.timeline-toggle');
  const panel = tile.querySelector('.clip-timeline');
  const scrubber = panel.querySelector('.timeline-seek');
  const time = panel.querySelector('.timeline-time');
  const globalSpeed = panel.querySelector('.timeline-global-speed');
  const globalValue = panel.querySelector('.timeline-global-value');
  const graph = panel.querySelector('.timeline-speed');
  const scroller = panel.querySelector('.timeline-scroll');
  const sheet = panel.querySelector('.timeline-sheet');
  const axis = panel.querySelector('.timeline-axis');
  const ticks = panel.querySelector('.timeline-ticks');
  const zoomOut = panel.querySelector('.timeline-zoom-out');
  const zoomIn = panel.querySelector('.timeline-zoom-in');
  const zoomValue = panel.querySelector('.timeline-zoom-value');
  const endHandle = panel.querySelector('.timeline-end');
  const cropButton = panel.querySelector('.timeline-crop-end');
  const speedTrack = createSpeedTrack({
    frameSpeed: (frame) => asset.frameSpeeds[frame],
    setFrameSpeeds: setSpeeds,
    atFrameStart: true,
  });
  const duration = () => asset.totalDuration;
  let position = 0;
  let built = false;
  let zoomIndex = 0;
  let scrubPointer, endPointer;
  panel.id = 'clip-timeline-' + index;
  panel.setAttribute('aria-label', title + ' timeline');
  scrubber.setAttribute('aria-label', title + ' playback position');
  toggle.setAttribute('aria-label', 'Timeline for ' + title);
  toggle.setAttribute('aria-controls', panel.id);
  toggle.disabled = !duration();
  zoomOut.disabled = true;

  const fractionAt = (value) => (duration() ? clamp(value / duration(), 0, 1) : 0);
  const pixelAt = (value) => axis.offsetLeft + axis.clientWidth * fractionAt(value);

  function keepVisible(x) {
    const left = scroller.scrollLeft;
    const right = left + scroller.clientWidth;
    if (x < left) scroller.scrollLeft = x - 12;
    else if (x > right) scroller.scrollLeft = x - scroller.clientWidth + 12;
  }

  function sync(value, playing = false) {
    const previous = position;
    position = value;
    if (panel.hidden) return;
    scrubber.value = value;
    axis.style.setProperty('--playhead-position', 100 * fractionAt(value) + '%');
    time.value = seconds.format(value) + ' / ' + seconds.format(asset.frameTimes[getEndFrame()]) + ' s';
    if (playing) {
      const previousX = pixelAt(previous);
      const left = scroller.scrollLeft;
      if (previousX >= left && previousX <= left + scroller.clientWidth) keepVisible(pixelAt(value));
    }
  }

  function syncTrim() {
    const frame = getEndFrame();
    const end = asset.frameTimes[frame];
    axis.style.setProperty('--trim-end', 100 * fractionAt(end) + '%');
    endHandle.setAttribute('aria-valuemin', '1');
    endHandle.setAttribute('aria-valuemax', asset.frames.length);
    endHandle.setAttribute('aria-valuenow', frame);
    endHandle.setAttribute('aria-valuetext', seconds.format(end) + ' seconds');
    endHandle.setAttribute('role', 'slider');
    cropButton.disabled = frame === asset.frames.length;
    sync(position);
  }

  function renderRuler() {
    if (panel.hidden || !duration() || !axis.clientWidth) return;
    const target = (duration() * 74) / axis.clientWidth;
    const unit = 10 ** Math.floor(Math.log10(target));
    const step = unit * [1, 2, 5, 10].find((value) => unit * value >= target);
    const marks = document.createDocumentFragment();
    function mark(value, end = false) {
      const tick = document.createElement('span');
      tick.style.left = 100 * fractionAt(value) + '%';
      tick.textContent = Number(value.toPrecision(5)) + ' s';
      tick.classList.toggle('is-end', end);
      marks.append(tick);
    }
    mark(0);
    const endGap = (duration() * 63) / axis.clientWidth;
    for (let i = 1; i * step < duration() - endGap; i++) mark(i * step);
    mark(duration(), true);
    ticks.replaceChildren(marks);
  }

  function zoomBy(direction) {
    const next = clamp(zoomIndex + direction, 0, zoomLevels.length - 1);
    if (next === zoomIndex) return;
    const width = scroller.clientWidth;
    const left = scroller.scrollLeft;
    const cursorX = pixelAt(position);
    const anchor = cursorX >= left && cursorX <= left + width ? cursorX - left : width / 2;
    const ratio = clamp((left + anchor - axis.offsetLeft) / Math.max(1, axis.clientWidth), 0, 1);
    zoomIndex = next;
    sheet.style.setProperty('--timeline-width', 100 * zoomLevels[next] + '%');
    scroller.scrollLeft = axis.offsetLeft + ratio * axis.clientWidth - anchor;
    zoomOut.disabled = next === 0;
    zoomIn.disabled = next === zoomLevels.length - 1;
    zoomValue.value = next ? zoomLevels[next] + '×' : 'Fit';
    renderRuler();
  }

  function refreshTiming() {
    scrubber.max = duration();
    // Equal slider travel gives equal ratios on either side of zero (1×).
    globalSpeed.value = Math.round(100 * Math.log10(asset.config.playSpeed));
    globalValue.value = Number(asset.config.playSpeed.toPrecision(4)) + '×';
    globalSpeed.setAttribute('aria-valuetext', globalValue.value);
    if (panel.hidden) {
      built = false;
      return;
    }
    speedTrack.mount(graph, asset.frames, (frame) => asset.frameTimes[frame] / duration());
    renderRuler();
    built = true;
    syncTrim();
  }

  toggle.onclick = () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden && !built) refreshTiming();
    else sync(position);
  };
  scrubber.oninput = () => {
    seek(scrubber.valueAsNumber);
    keepVisible(pixelAt(position));
  };
  function scrub(event) {
    const rect = axis.getBoundingClientRect();
    seek(duration() * clamp((event.clientX - rect.left) / rect.width, 0, 1));
  }
  scrubber.onpointerdown = (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    scrubber.focus({ preventScroll: true });
    scrubPointer = event.pointerId;
    scrubber.setPointerCapture(event.pointerId);
    scrub(event);
  };
  scrubber.onpointermove = (event) => {
    if (event.pointerId === scrubPointer) scrub(event);
  };
  scrubber.onpointerup = (event) => {
    if (event.pointerId === scrubPointer) scrub(event);
    scrubPointer = undefined;
  };
  scrubber.onpointercancel = scrubber.onlostpointercapture = () => {
    scrubPointer = undefined;
  };
  zoomOut.onclick = () => zoomBy(-1);
  zoomIn.onclick = () => zoomBy(1);
  globalSpeed.oninput = () => setGlobalSpeed(10 ** (globalSpeed.valueAsNumber / 100));
  panel.querySelector('.timeline-reset').onclick = () => {
    resetSpeeds();
    panel.querySelector('.timeline-status').textContent = 'File timing restored.';
  };
  panel.querySelector('.timeline-update').onclick = () => openProfileDialog('update-file', profile);
  cropButton.onclick = () => openProfileDialog('crop-end', profile);
  function dragEnd(event) {
    const rect = axis.getBoundingClientRect();
    const time = duration() * clamp((event.clientX - rect.left) / rect.width, 0, 1);
    const times = asset.frameTimes;
    let lo = 1,
      hi = times.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (times[mid] < time) lo = mid + 1;
      else hi = mid;
    }
    setEndFrame(lo > 1 && time - times[lo - 1] < times[lo] - time ? lo - 1 : lo);
    syncTrim();
  }
  endHandle.onpointerdown = (event) => {
    if (event.button !== 0) return;
    endPointer = event.pointerId;
    endHandle.setPointerCapture(endPointer);
  };
  endHandle.onpointermove = (event) => {
    if (event.pointerId === endPointer) dragEnd(event);
  };
  endHandle.onpointerup = (event) => {
    if (event.pointerId === endPointer) dragEnd(event);
    endPointer = undefined;
  };
  endHandle.onlostpointercapture = () => {
    endPointer = undefined;
  };
  endHandle.onkeydown = (event) => {
    let frame = getEndFrame();
    if (event.key === 'ArrowLeft') frame--;
    else if (event.key === 'ArrowRight') frame++;
    else if (event.key === 'Home') frame = 1;
    else if (event.key === 'End') frame = asset.frames.length;
    else return;
    event.preventDefault();
    setEndFrame(clamp(frame, 1, asset.frames.length));
    syncTrim();
  };
  const resize = new ResizeObserver(renderRuler);
  resize.observe(scroller);
  return { sync, refreshTiming, dispose: () => resize.disconnect() };
}
