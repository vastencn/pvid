// Connect the shared speed graph to the V2 timeline.
'use strict';

((app) => {
  app.editorSpeedTrack = createSpeedTrack({
    frameSpeed: app.timeline.frameSpeed,
    setFrameSpeeds: app.timeline.setFrameSpeeds,
    busy: () => app.state.baking || app.state.extracting,
  });
})(SwarmBaker);
