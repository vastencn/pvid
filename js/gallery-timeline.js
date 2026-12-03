import './speed-track.js';
import { openProfileDialog } from './gallery-profiles.js';

const seconds = new Intl.NumberFormat(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function mountTimeline(
  tile,
  title,
  index,
  { asset, seek, setSpeeds, setGlobalSpeed, resetSpeeds, profile },
) {
  const toggle = tile.querySelector('.timeline-toggle');
  const panel = tile.querySelector('.clip-timeline');
  const scrubber = panel.querySelector('.timeline-seek');
  const time = panel.querySelector('.timeline-time');
  const globalSpeed = panel.querySelector('.timeline-global-speed');
  const globalValue = panel.querySelector('.timeline-global-value');
  const graph = panel.querySelector('.timeline-speed');
  const speedTrack = createSpeedTrack({
    frameSpeed: (frame) => asset.frameSpeeds[frame],
    setFrameSpeeds: setSpeeds,
  });
  const duration = () => asset.totalDuration;
  let position = 0;
  let built = false;
  panel.id = 'clip-timeline-' + index;
  panel.setAttribute('aria-label', title + ' timeline');
  scrubber.setAttribute('aria-label', title + ' playback position');
  toggle.setAttribute('aria-label', 'Timeline for ' + title);
  toggle.setAttribute('aria-controls', panel.id);
  toggle.disabled = !duration();
  graph.style.setProperty('--frames', asset.frames.length);

  function sync(value) {
    position = value;
    if (panel.hidden) return;
    scrubber.value = value;
    time.value = seconds.format(value) + ' / ' + seconds.format(duration()) + ' s';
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
    built = true;
    sync(position);
  }

  toggle.onclick = () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute('aria-expanded', String(!panel.hidden));
    if (!panel.hidden && !built) refreshTiming();
    else sync(position);
  };
  scrubber.oninput = () => seek(scrubber.valueAsNumber);
  globalSpeed.oninput = () => setGlobalSpeed(10 ** (globalSpeed.valueAsNumber / 100));
  panel.querySelector('.timeline-reset').onclick = () => {
    resetSpeeds();
    panel.querySelector('.timeline-status').textContent = 'File timing restored.';
  };
  panel.querySelector('.timeline-update').onclick = () => openProfileDialog('update-file', profile);
  return { sync, refreshTiming };
}
