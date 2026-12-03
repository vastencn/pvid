// Draw and edit the local duration multiplier for each baked keyframe.
'use strict';

globalThis.createSpeedTrack = ({ frameSpeed, setFrameSpeeds, busy = () => false, atFrameStart = false }) => {
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const minSpeed = 1;
  const maxSpeed = 255;
  const logRange = Math.log(maxSpeed);
  const top = 12;
  const height = 76;
  let currentFrames, currentBody, anchor;
  const selected = new Set();

  const yAt = (speed) => top + (height * Math.log(speed)) / logRange;
  const durationLabel = (speed) => Number((10 / speed).toPrecision(3)) + '× duration';

  function mount(body, frames, position) {
    if (currentFrames !== frames) {
      currentFrames = frames;
      selected.clear();
      anchor = 0;
    }
    currentBody = body;
    body.replaceChildren();
    body.classList.add('editor-speed-track');
    body.setAttribute('aria-label', 'Frame duration');
    const guide = document.createElement('span');
    guide.className = 'editor-speed-guide';
    guide.textContent = '1×';
    guide.style.top = yAt(10) + '%';
    guide.setAttribute('aria-hidden', 'true');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 100 100');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const line = document.createElementNS(svg.namespaceURI, 'polyline');
    svg.append(line);
    const marquee = document.createElement('span');
    marquee.className = 'editor-speed-marquee';
    marquee.hidden = true;
    marquee.setAttribute('aria-hidden', 'true');
    body.append(guide, svg, marquee);

    const speeds = frames.map((_, i) => frameSpeed(i));
    const xs = frames.map((_, i) =>
      atFrameStart ? 100 * position(i) : 50 * (position(i) + position(i + 1)),
    );
    let active = Math.min(anchor, frames.length - 1);
    let drag, box;
    const nodes = frames.map((_, i) => {
      const node = document.createElement('button');
      node.type = 'button';
      node.className = 'editor-speed-node';
      node.dataset.speedFrame = i;
      node.setAttribute('role', 'slider');
      node.setAttribute('aria-label', 'Frame ' + (i + 1) + ' duration');
      node.setAttribute('aria-orientation', 'vertical');
      node.setAttribute('aria-valuemin', String(10 / maxSpeed));
      node.setAttribute('aria-valuemax', String(10 / minSpeed));
      node.style.left = xs[i] + '%';
      body.append(node);
      return node;
    });

    function draw() {
      const points = speeds.map((speed, i) => {
        const y = yAt(speed);
        const node = nodes[i];
        node.style.top = y + '%';
        node.setAttribute('aria-valuenow', String(10 / speed));
        node.setAttribute('aria-valuetext', durationLabel(speed));
        node.title = 'Frame ' + (i + 1) + ' · ' + durationLabel(speed);
        return xs[i] + ',' + y;
      });
      line.setAttribute('points', points.join(' '));
      drawSelection();
    }

    function drawSelection() {
      nodes.forEach((node, i) => {
        node.classList.toggle('is-selected', selected.has(i));
        node.tabIndex = i === active ? 0 : -1;
      });
    }

    function graphPoint(event) {
      const rect = body.getBoundingClientRect();
      return {
        x: clamp((100 * (event.clientX - rect.left)) / Math.max(rect.width, 1), 0, 100),
        y: clamp((100 * (event.clientY - rect.top)) / Math.max(rect.height, 1), 0, 100),
      };
    }

    function updateBox(event) {
      const { x, y } = graphPoint(event);
      const left = Math.min(box.origin.x, x),
        right = Math.max(box.origin.x, x),
        top = Math.min(box.origin.y, y),
        bottom = Math.max(box.origin.y, y);
      marquee.style.left = left + '%';
      marquee.style.top = top + '%';
      marquee.style.width = right - left + '%';
      marquee.style.height = bottom - top + '%';
      selected.clear();
      if (box.additive) box.original.forEach((i) => selected.add(i));
      xs.forEach((center, i) => {
        if (center >= left && center <= right && yAt(speeds[i]) >= top && yAt(speeds[i]) <= bottom)
          selected.add(i);
      });
      drawSelection();
    }

    body.onpointerdown = (event) => {
      if (
        event.target !== body ||
        event.button !== 0 ||
        event.pointerType === 'touch' ||
        busy() ||
        drag ||
        box
      )
        return;
      event.preventDefault();
      box = {
        id: event.pointerId,
        origin: graphPoint(event),
        original: new Set(selected),
        additive: event.ctrlKey || event.metaKey,
      };
      marquee.hidden = false;
      updateBox(event);
      body.setPointerCapture(event.pointerId);
    };
    body.onpointermove = (event) => {
      if (box?.id === event.pointerId) updateBox(event);
    };
    function finishBox(event, save) {
      if (box?.id !== event.pointerId) return;
      if (save) {
        updateBox(event);
        if (selected.size) active = anchor = Math.min(...selected);
      } else {
        selected.clear();
        box.original.forEach((i) => selected.add(i));
      }
      box = null;
      marquee.hidden = true;
      drawSelection();
    }
    body.onpointerup = (event) => finishBox(event, true);
    body.onpointercancel = body.onlostpointercapture = (event) => finishBox(event, false);

    function select(i, event) {
      active = i;
      if (event.shiftKey) {
        selected.clear();
        for (let j = Math.min(anchor, i); j <= Math.max(anchor, i); j++) selected.add(j);
      } else if (event.ctrlKey || event.metaKey) {
        if (selected.has(i)) selected.delete(i);
        else selected.add(i);
        anchor = i;
      } else {
        if (!selected.has(i)) {
          selected.clear();
          selected.add(i);
        }
        anchor = i;
      }
    }

    function targetFrames(i) {
      return selected.has(i) ? [...selected] : [i];
    }

    function commit(changes, focus) {
      setFrameSpeeds(changes);
      if (focus) currentBody?.querySelector(`[data-speed-frame="${active}"]`)?.focus({ preventScroll: true });
    }

    for (const [i, node] of nodes.entries()) {
      node.onpointerdown = (event) => {
        if (event.button !== 0 || busy() || drag || box) return;
        event.preventDefault();
        select(i, event);
        node.focus({ preventScroll: true });
        draw();
        if (event.ctrlKey || event.metaKey) return;
        drag = {
          id: event.pointerId,
          y: event.clientY,
          graphHeight: Math.max(1, body.clientHeight),
          original: targetFrames(i).map((index) => [index, speeds[index]]),
        };
        node.setPointerCapture(event.pointerId);
      };
      node.onpointermove = (event) => {
        if (drag?.id !== event.pointerId) return;
        const delta = (100 * (event.clientY - drag.y)) / drag.graphHeight;
        const multiplier = Math.exp((delta * logRange) / height);
        for (const [index, speed] of drag.original)
          speeds[index] = clamp(Math.round(speed * multiplier), minSpeed, maxSpeed);
        draw();
      };
      function finish(event, save) {
        if (drag?.id !== event.pointerId) return;
        const original = drag.original;
        drag = null;
        if (save && !busy())
          commit(
            original.map(([index]) => [index, speeds[index]]),
            true,
          );
        else {
          for (const [index, speed] of original) speeds[index] = speed;
          draw();
        }
      }
      node.onpointerup = (event) => finish(event, true);
      node.onpointercancel = node.onlostpointercapture = (event) => finish(event, false);
      node.onkeydown = (event) => {
        if (busy() || drag || box) return;
        const { key } = event;
        if (key === 'ArrowLeft' || key === 'ArrowRight') {
          event.preventDefault();
          select(clamp(i + (key === 'ArrowLeft' ? -1 : 1), 0, nodes.length - 1), event);
          draw();
          nodes[active].focus();
        } else if (key === ' ' && (event.ctrlKey || event.metaKey)) {
          event.preventDefault();
          select(i, event);
          draw();
        } else if (key === 'ArrowUp' || key === 'ArrowDown') {
          event.preventDefault();
          const step = key === 'ArrowUp' ? -1 : 1;
          commit(
            targetFrames(i).map((index) => [index, clamp(speeds[index] + step, minSpeed, maxSpeed)]),
            true,
          );
        }
      };
    }
    draw();
  }

  return {
    mount,
    clear() {
      currentFrames = currentBody = null;
      selected.clear();
      anchor = 0;
    },
  };
};
