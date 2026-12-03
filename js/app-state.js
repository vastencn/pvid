// Deferred classic scripts provide named libraries when index.html is opened from disk.
'use strict';

const SwarmBaker = (() => {
  const $ = (id) => document.getElementById(id),
    clamp = (v, a, b) => Math.max(a, Math.min(b, v)),
    PI = Math.PI,
    TAU = 2 * PI;

  const defaults = {
    count: 300,
    updateGroups: 3,
    maxUpdateGroups: 6,
    inner: 12,
    outer: 24,
    core: 0.38,
    innerSize: 0.13,
    outerSize: 0.055,
    innerRad: 0.57,
    outerRad: 1,
    spread: 1,
    motion: 3,
    speed: 5,
    amp: 0.11,
    pulse: 0.22,
    turns: 1.4,
    arms: 3,
    seed: 1337,
    shape: 1,
    blurMode: 0,
    blurRadius: 0,
    renderW: 256,
    blurScale: 1,
    background: '#000000',
    blackCutoff: 8,
    maxRadius: 0.5,
    fitMin: 0.035,
    fitMax: 0.22,
    radiusPolicy: 'circle',
    init: 'residual',
    edgeWeight: 4,
    uniformTolerance: 0.6,
    initTrials: 3,
    iterations: 5,
    mutation: 0.65,
    relocate: 0.12,
    phaseSamples: 1,
    sourceBlur: 0,
    saturation: 1,
    contrast: 1,
    playSpeed: 1,
    previewFPS: 30,
    temporal: 0.06,
    motionSensitivity: 0.65,
    maxTravel: 12,
    motionSampleCount: 7,
    flowRes: 320,
    flowFrameStep: 1,
    flowArrowStep: 18,
    priorityThreshold: 8,
    edgeBlur: 4,
    complexityBias: 1,
    lumaWeight: 0,
    chromaWeight: 0,
    priorityOpacity: 0.6,
    spatioTemporalSweep: true,
    multiPass: true,
    voronoiPasses: 5,
    zSort: true,
    flowTrack: true,
    reclaimOccluded: true,
    contaminationCleanup: true,
    postContamFill: true,
    contaminationPasses: 1,
    contaminationThreshold: 0.32,
    makeHoles: true,
    holeTolerance: 0.35,
    fov: 50,
    depthSpread: 2.2,
    depthWobble: 0.25,
    showFrustum: true,
  };

  const cfg = { ...defaults },
    inputs = {};

  function rng(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const yieldUI = () => new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));

  const state = {
    defaults,
    cfg,
    inputs,

    // Media and source layers
    grayMode: false,
    singleColorImg: null,
    singleGrayImg: null,
    singlePaintCanvas: null,
    masks: [],
    priorityModifiers: [],
    showPriorityOverlay: false,
    showMotionOverlay: false,
    priorityModalOpen: false,
    activeMaskId: null,
    editRevision: 0,

    // Clip and timeline
    frames: [],
    selected: 0,
    clipInterval: 1000,
    clipPosition: 0,
    clipPlaying: false,
    extracting: false,
    videoFile: null,
    videoStream: null,
    nativeFlow: null,
    videoDuration: 0,
    videoCrop: null,
    motionExtractedCount: -1,
    bakedGroups: 3,
    bakedMaxGroups: 6,
    intervalCache: null,
    previewPair: null,
    playbackAsset: null,
    bakedSWM: null,

    // Motion and baking
    motionRejected: 0,
    motionBorn: 0,
    motionChecked: 0,
    motionDistanceRejected: 0,
    motionEvidenceRejected: 0,
    spatioTemporalTubes: 0,
    motionFlowTracked: 0,
    contaminationEvicted: 0,
    contaminationReallocated: 0,
    holesCleared: 0,
    clipPersistMap: null,
    clipTempVarMap: null,
    batch: false,
    temporalAnchor: null,

    // Renderer and prepared source
    backend: undefined,
    cam: { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 },
    records: new Uint32Array(cfg.count * 4),
    source: null,
    sourceW: 640,
    sourceH: 360,
    importedDims: null,
    reference: null,
    refW: 0,
    refH: 0,
    weights: null,
    lossWeights: null,
    importance: null,
    sourcePixels: null,
    foreground: null,
    foregroundIndices: [],
    sourceEdge: null,
    complexityMap: null,
    priorityMap: null,

    // Playback and optimizer controls
    budgetBaseBlobs: defaults.count,
    dirty: true,
    playing: true,
    time: 0,
    lastClock: 0,
    lastDraw: 0,
    showCenters: false,
    baking: false,
    stop: false,
    evaluations: 0,
    fitError: null,
    bestResidual: null,
    random: Math.random,
    hasFit: false,
  };

  return { state, util: { $, clamp, PI, TAU, rng, yieldUI } };
})();
