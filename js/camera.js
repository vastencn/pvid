// Adapt the standalone camera to the editor's controls and current state.
'use strict';

((app) => {
  const {
    state,
    util: { $ },
  } = app;
  app.camera = SWMContainer.createCamera({
    cfg: state.cfg,
    cam: state.cam,
    getCanvas: () => ($('camHomeBtn') ? $('view') : null),
    getHome: () => $('camHomeBtn'),
    onChange: () => {
      state.dirty = true;
    },
    isBusy: () => state.baking || state.extracting,
  });
})(SwarmBaker);
