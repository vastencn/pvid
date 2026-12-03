'use strict';

const multiplierOptions = {
  '--min-stagger-multiplier': 'minStagger',
  '--max-stagger-multiplier': 'maxStagger',
  '--blobs-multiplier': 'blobs',
};

function bakeMultipliers(values = {}) {
  if (!values || typeof values !== 'object' || Array.isArray(values))
    throw Error('Bake multipliers must be an object.');
  return Object.fromEntries(
    Object.entries(multiplierOptions).map(([flag, key]) => {
      const value = values[key] === undefined ? 1 : values[key];
      if (!Number.isFinite(value) || value <= 0) throw Error(`${flag} must be a positive, finite number.`);
      return [key, value];
    }),
  );
}

module.exports = { bakeMultipliers, multiplierOptions };
