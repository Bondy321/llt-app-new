'use strict';

const { createHash } = require('node:crypto');

const digest = text => createHash('sha256').update(text).digest('hex');
const normalize = text => text.replace(/[\s\u001c-\u001f]+/gu, ' ').trim();

// Match itinerary_hashes.py including lexicographic numeric keys (day 10
// before day 2). JSON.stringify on a sorted object would reorder those keys.
function canonical(value, version) {
  if (typeof value === 'string') return JSON.stringify(version ? normalize(value) : value);
  if (value == null) return 'null';
  if (typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value) && version !== 2) {
    return '[' + value.map(item => canonical(item, version)).join(',') + ']';
  }
  const pairs = [];
  for (const key of Object.keys(value).sort()) {
    const encoded = canonical(value[key], version);
    if (version !== 2 || encoded !== 'null') pairs.push(JSON.stringify(key) + ':' + encoded);
  }
  return version === 2 && !pairs.length ? 'null' : '{' + pairs.join(',') + '}';
}

const fingerprint = value => digest(canonical(value, 0));
const managedHash = (value, version) => digest(canonical(value, version));

function matchesImport(tour) {
  const meta = tour.itineraryMetadata;
  const raw = tour.driver_itinerary;
  if (typeof raw !== 'string' || !raw.trim() || meta?.schemaVersion !== 1
    || meta.passengerGenerator !== 'gemini' || meta.driverSourceHash !== digest(normalize(raw))
    || meta.passengerSourceHash !== meta.driverSourceHash) return false;
  const version = meta.passengerHashVersion ?? meta.hashVersion ?? 1;
  if (![1, 2].includes(version)) return false;
  if (managedHash(tour.itinerary, version) === meta.passengerItineraryHash) return true;
  // Firebase drops empty arrays from legacy v1 output.
  return version === 1 && !Object.hasOwn(tour.itinerary, 'warnings')
    && managedHash({ ...tour.itinerary, warnings: [] }, 1) === meta.passengerItineraryHash;
}

module.exports = { fingerprint, managedHash, matchesImport };
