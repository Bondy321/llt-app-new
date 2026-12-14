const test = require('node:test');
const assert = require('node:assert/strict');
const { createPassengerTripController } = require('../services/passenger-trip/tripController');
const { createTripCache } = require('../services/passenger-trip/tripCache');
const { seedEnvelope, normalizeEnvelope } = require('../services/passenger-trip/tripBoundary');
const { createTripApi } = require('../services/passenger-trip/tripApi');
const { itineraryWindow } = require('../services/passenger-trip/itineraryRelease');
const scope = { authUid: 'synthetic-uid', principalId: `pax_v2_${'a'.repeat(32)}`,
  bookingRef: 'TEST123', tourId: 'TEST_1', sessionId: `sess_v1_${'b'.repeat(32)}` };
const booking = { id: scope.bookingRef, tourId: scope.tourId, pickupTime: '08:00',
  passengerNames: ['Synthetic Guest'], seatNumbers: ['12'] };
const tour = { id: scope.tourId, name: 'Synthetic Tour', driverPhone: '000000000', startDate: '02/01/1970',
  itinerary: { revision: 1, days: [{ day: 1, content: 'Published before opening itinerary' }] } };
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const flush = async () => { for (let i = 0; i < 15; i += 1) await Promise.resolve(); };
function harness(options = {}) {
  const disk = options.disk || new Map();
  const writes = [];
  const storage = { getItem: async (key) => disk.get(key) || null,
    setItem: async (key, value) => { writes.push(value); if (options.failSave) throw new Error('DISK'); disk.set(key, value); },
    removeItem: async (key) => disk.delete(key) };
  const timers = new Map(); const delays = new Map(); let timerId = 0;
  const calls = []; let attached = 0; let detached = 0; let signal;
  const cache = createTripCache(storage);
  const controller = createPassengerTripController({ scope, cache,
    seed: seedEnvelope(scope, booking, tour),
    request: (args) => { const d = deferred(); calls.push({ ...args, ...d }); return d.promise; },
    subscribeSignals: (_scope, cb) => { attached += 2; signal = cb; return () => { detached += 2; }; },
    schedule: (fn, delay) => { const id = ++timerId; timers.set(id, fn); delays.set(id, delay); return id; },
    cancel: (id) => { timers.delete(id); delays.delete(id); }, ...options.controller,
  });
  const drain = () => { const pending = [...timers.values()]; timers.clear(); delays.clear(); pending.forEach((fn) => fn()); };
  const response = (call, values = {}, version = 'c') => ({ schemaVersion: 1, scope, checkedAtMs: 1000,
    parts: Object.fromEntries(call.parts.map((name) => [name, { status: 'value', version: version.repeat(64),
      data: values[name] || { booking, tour, itinerary: tour.itinerary }[name] }])) });
  return { controller, cache, disk, writes, calls, response, drain, delays, signal: (...args) => signal(...args),
    counts: () => ({ attached, detached }) };
}

test('snapshot saves released itinerary before visit; booking update replaces pickup and offline restart uses committed parts', async () => {
  const h = harness(); await h.controller.ready;
  assert.equal(h.controller.getState().parts.itinerary.persisted, true);
  assert.equal(h.controller.getState().parts.itinerary.data, null);
  h.controller.setAvailability(true); h.drain(); await flush();
  h.calls[0].resolve(h.response(h.calls[0])); await flush();
  h.signal('booking', 1); h.signal('booking', 2); h.signal('booking', 3);
  h.drain(); await flush();
  assert.deepEqual(h.calls[1].parts, ['booking']);
  h.calls[1].resolve(h.response(h.calls[1], { booking: { ...booking, pickupTime: '09:10', seatNumbers: ['18'] } }, 'd'));
  await flush();
  assert.equal(h.controller.getState().parts.booking.data.pickupTime, '09:10');
  assert.equal(h.calls.length, 2); assert.deepEqual(h.counts(), { attached: 2, detached: 0 });
  h.controller.stop();
  const restored = harness({ disk: h.disk }); await restored.controller.ready;
  assert.equal(restored.controller.getState().parts.booking.data.pickupTime, '09:10');
  assert.equal(restored.controller.getState().parts.itinerary.data.days[0].content, tour.itinerary.days[0].content);
  assert.equal(restored.controller.getState().parts.itinerary.status, 'saved');
  restored.controller.stop();
});

test('concurrent refreshes coalesce and dirty part arriving during read gets one follow-up', async () => {
  const h = harness(); await h.controller.ready;
  h.controller.setAvailability(true); h.controller.refresh('foreground'); h.controller.refresh('reconnect');
  h.drain(); await flush(); assert.equal(h.calls.length, 1);
  h.signal('itinerary', 1); h.signal('itinerary', 2); h.signal('itinerary', 3);
  h.calls[0].resolve(h.response(h.calls[0])); await flush(); h.drain(); await flush();
  assert.equal(h.calls.length, 2); assert.deepEqual(h.calls[1].parts, ['itinerary']);
  h.calls[1].resolve(h.response(h.calls[1])); await flush(); h.drain(); await flush();
  assert.equal(h.calls.length, 2); h.controller.stop();
});

test('withdrawal and removed contact replace old values; unavailable retains old check time', async () => {
  const h = harness(); await h.controller.ready;
  h.controller.setAvailability(true); h.drain(); await flush();
  h.calls[0].resolve(h.response(h.calls[0])); await flush();
  const done = h.controller.refresh('manual'); await flush();
  h.calls[1].resolve({ schemaVersion: 1, scope, checkedAtMs: 2000, parts: {
    booking: { status: 'unavailable' }, itinerary: { status: 'absent', version: 'd'.repeat(64) },
    tour: { status: 'value', version: 'e'.repeat(64), data: { id: scope.tourId, name: 'New Tour' } },
  } }); await done;
  const state = h.controller.getState();
  assert.equal(state.parts.itinerary.data, null); assert.equal(state.parts.tour.data.driverPhone, undefined);
  assert.equal(state.parts.booking.checkedAtMs, 1000); assert.equal(state.parts.booking.status, 'error');
  const saved = await h.cache.read(scope); assert.equal(saved.parts.itinerary.data, null);
  assert.equal(saved.parts.tour.data.driverPhone, undefined); h.controller.stop();
});

test('unchanged preserves content reference; saving failure retains remote data without offline claim', async () => {
  const h = harness({ failSave: true }); await h.controller.ready;
  h.controller.setAvailability(true); h.drain(); await flush();
  h.calls[0].resolve(h.response(h.calls[0])); await flush();
  const original = h.controller.getState().parts.booking.data;
  const done = h.controller.refresh('manual', ['booking']); await flush();
  h.calls[1].resolve({ schemaVersion: 1, scope, checkedAtMs: 2000, parts: {
    booking: { status: 'unchanged', version: 'c'.repeat(64) },
  } }); await done;
  const state = h.controller.getState().parts.booking;
  assert.equal(state.data, original); assert.equal(state.checkedAtMs, 2000); assert.equal(state.persisted, false);
  assert.equal(h.disk.size, 0); h.controller.stop();
});

test('late response, delayed hydration and queued cache writes cannot repopulate after purge', async () => {
  const h = harness(); await h.controller.ready;
  h.controller.setAvailability(true); h.drain(); await flush();
  await h.controller.purge();
  h.calls[0].resolve(h.response(h.calls[0])); await flush();
  assert.equal(h.disk.size, 0); assert.deepEqual(h.counts(), { attached: 2, detached: 2 });
  const delay = deferred(); const raw = new Map(); let live = true;
  const cache = createTripCache({ getItem: () => delay.promise,
    setItem: async (key, value) => { await delay.promise; raw.set(key, value); }, removeItem: async (key) => raw.delete(key) });
  const env = seedEnvelope(scope, booking, tour);
  const first = cache.write(scope, env, () => live); await flush();
  const second = cache.write(scope, env, () => live); live = false;
  const purge = cache.purge(scope); delay.resolve(JSON.stringify(env)); await Promise.all([first, second, purge]);
  assert.equal(raw.size, 0);
  const read = deferred();
  const delayed = harness({ controller: { cache: { read: () => read.promise, write: async () => { throw new Error('must not write'); }, purge: async () => {} } } });
  await delayed.controller.purge(); read.resolve(env); await delayed.controller.ready;
  assert.equal(delayed.controller.getState().parts.booking.persisted, false);
});

test('scope mismatches rejected recursively; no identity/operational fields or renewed auth timestamps saved', async () => {
  const h = harness(); await h.controller.ready;
  const raw = JSON.parse(h.writes[0]);
  assert.deepEqual(Object.keys(raw).sort(), ['parts', 'schemaVersion', 'scope']);
  assert.equal(normalizeEnvelope(raw, { ...scope, sessionId: `sess_v1_${'c'.repeat(32)}` }), null);
  h.controller.setAvailability(true); h.drain(); await flush();
  const response = h.response(h.calls[0], { booking: { ...booking, supplier: 'private', email: 'private', passengerNames: ['Updated'] } });
  response.scope = { ...scope, authUid: 'other' }; h.calls[0].resolve(response); await flush();
  assert.deepEqual(h.controller.getState().parts.booking.data.passengerNames, booking.passengerNames);
  assert.ok([...h.disk.keys()].every((key) => key.startsWith('@LLT:passengerTrip:v1:')));
  h.controller.stop();
});

test('API attaches exactly two compact subscriptions and sends no client-selectable booking/tour path', async () => {
  const paths = []; const detached = []; let body;
  const api = createTripApi({ endpoint: () => 'https://synthetic.invalid/endpoint',
    getFirebase: () => ({ auth: { currentUser: { uid: scope.authUid, getIdToken: async () => 'synthetic-token' } },
      realtimeDb: { ref: (path) => ({ on: () => paths.push(path), off: () => detached.push(path) }) } }),
    fetchFn: async (_url, options) => { body = JSON.parse(options.body); return { ok: true, json: async () => ({}) }; },
  });
  const unsubscribe = api.subscribeSignals(scope, () => {}, () => {});
  await api.request({ scope, parts: ['booking'], versions: {} }); unsubscribe();
  assert.equal(paths.length, 2); assert.deepEqual(paths, detached);
  assert.deepEqual(Object.keys(body).sort(), ['expectedSessionId', 'parts', 'versions']);
});

test('old packs, login seeds and old caches cannot resurrect an unapproved plan, even after the release date', () => {
  const seed = seedEnvelope(scope, booking, tour);
  assert.equal(seed.parts.itinerary.data, null);
  assert.equal(seed.parts.tour.data.itinerary, undefined);
  for (const releasedFor of [undefined, 0, Date.UTC(1970, 0, 3)]) {
    seed.parts.itinerary = { releasedFor, data: tour.itinerary, checkedAtMs: 1000, version: 'a'.repeat(64) };
    const safe = normalizeEnvelope(seed, scope);
    assert.equal(safe.parts.itinerary.data, null);
    assert.equal(safe.parts.itinerary.version, null);
    assert.equal(safe.parts.booking.data.id, booking.id);
  }
});

test('release compares UK calendar days across DST, leap day, year boundaries and unsupported dates', () => {
  for (const [start, release] of [
    ['02/04/2026', '2026-03-29T23:00:00Z'],
    ['2026-10-28', '2026-10-24T23:00:00Z'],
    ['29/10/2026', '2026-10-26T00:00:00Z'],
    ['2028-03-03', '2028-02-29T00:00:00Z'],
    ['01/01/2027', '2026-12-29T00:00:00Z'],
  ]) {
    const now = Date.parse(release);
    assert.equal(itineraryWindow(start, now - 1).daysLeft, 1, start);
    assert.equal(itineraryWindow(start, now).open, true, start);
  }
  for (const value of [null, '31/02/2026', '2026-02-29', '01/01/26']) assert.equal(itineraryWindow(value), null);
});

test('date-only rescheduling withdraws cached content synchronously and reopens with a fresh check', async () => {
  const h = harness(); await h.controller.ready;
  h.controller.setAvailability(true); h.drain(); await flush();
  h.calls[0].resolve(h.response(h.calls[0])); await flush();
  assert.ok(h.controller.getState().parts.itinerary.data);
  const later = { ...tour, startDate: '01/01/2030' };
  const change = h.controller.refresh('manual', ['tour']); await flush();
  h.calls[1].resolve(h.response(h.calls[1], { tour: later }, 'd')); await change;
  assert.equal(h.controller.getState().parts.itinerary.data, null);
  assert.equal((await h.cache.read(scope)).parts.itinerary.data, null);
  assert.equal(h.controller.getState().parts.booking.data.pickupTime, '08:00');
  const premature = h.controller.refresh('manual', ['itinerary']); await flush();
  h.calls[2].resolve(h.response(h.calls[2])); await premature;
  assert.equal(h.controller.getState().parts.itinerary.data, null);
  const back = h.controller.refresh('manual', ['tour']); await flush();
  h.calls[3].resolve(h.response(h.calls[3])); await flush(); h.drain(); await flush();
  assert.deepEqual(h.calls[4].parts, ['itinerary']);
  assert.equal(h.calls[4].versions.itinerary, undefined);
  h.calls[4].resolve(h.response(h.calls[4])); await back;
  assert.ok(h.controller.getState().parts.itinerary.data);
  h.controller.stop();
});

test('unchanged responses preserve a checked itinerary offline and an absent response wins even with a reused version', async () => {
  const h = harness(); await h.controller.ready;
  h.controller.setAvailability(true); h.drain(); await flush();
  h.calls[0].resolve(h.response(h.calls[0])); await flush();
  for (const status of ['unchanged', 'absent']) {
    const done = h.controller.refresh('manual', ['itinerary']); await flush();
    h.calls.at(-1).resolve({ schemaVersion: 1, scope, checkedAtMs: 2000, parts: {
      itinerary: { status, version: 'c'.repeat(64) },
    } });
    await done;
    assert.equal(Boolean((await h.cache.read(scope)).parts.itinerary.data), status === 'unchanged');
  }
  h.controller.stop();
});

test('withdrawal clears an obsolete plan even if saving the replacement envelope fails', async () => {
  const settings = { failSave: false };
  const h = harness(settings); await h.controller.ready;
  h.controller.setAvailability(true); h.drain(); await flush();
  h.calls[0].resolve(h.response(h.calls[0])); await flush();
  assert.ok((await h.cache.read(scope)).parts.itinerary.data);
  settings.failSave = true;
  const done = h.controller.refresh('manual', ['itinerary']); await flush();
  h.calls[1].resolve({ schemaVersion: 1, scope, checkedAtMs: 2000, parts: {
    itinerary: { status: 'absent', version: 'd'.repeat(64) },
  } });
  await done;
  assert.equal(await h.cache.read(scope), null);
  assert.equal(h.controller.getState().parts.itinerary.data, null);
  assert.equal(h.controller.getState().parts.booking.data.id, booking.id);
  assert.equal(h.controller.getState().parts.booking.persisted, false);
  h.controller.stop();
});

test('offline/background pause detaches subscriptions, bounded retry stops after purge', async () => {
  const h = harness(); await h.controller.ready;
  h.controller.setAvailability(true); h.drain(); await flush();
  h.calls[0].reject(new Error('NETWORK_ERROR')); await flush();
  assert.equal(h.controller.getState().parts.booking.status, 'error');
  h.controller.setAvailability(false); h.drain(); await flush();
  assert.equal(h.calls.length, 1); assert.equal(h.counts().detached, 2);
  const saved = await h.controller.refresh('manual'); assert.notEqual(saved.parts.booking.status, 'checked');
  h.controller.setAvailability(true, true); h.drain(); await flush();
  assert.equal(h.calls.length, 2); h.calls[1].reject(new Error('NETWORK_ERROR')); await flush();
  await h.controller.purge(); h.drain(); await flush();
  assert.equal(h.calls.length, 2); assert.equal(h.disk.size, 0);
});

test('a confirmed invalid session uses lifecycle callback; ordinary service failure never does', async () => {
  const revoked = [];
  const h = harness({ controller: { onInvalidSession: (event) => revoked.push(event) } });
  await h.controller.ready; h.controller.setAvailability(true); h.drain(); await flush();
  h.calls[0].reject(new Error('SERVICE_UNAVAILABLE')); await flush(); assert.equal(revoked.length, 0);
  const done = h.controller.refresh('manual'); await flush();
  h.calls[1].reject(Object.assign(new Error('SESSION_CHANGED'), { invalidSession: true })); await done;
  assert.deepEqual(revoked, [{ reason: 'SESSION_CHANGED' }]);
  assert.equal(h.counts().detached, 2);
});

test('a sibling phone deletion barrier retries without purging this session or saved trip, then recovers', async () => {
  let reason = 'ACCOUNT_DELETION_IN_PROGRESS';
  let h;
  const revoked = [];
  const api = createTripApi({
    getFirebase: () => ({ auth: { currentUser: { uid: scope.authUid, getIdToken: async () => 'fixture-token' } } }),
    endpoint: () => 'https://example.test/trip',
    fetchFn: async (_url, options) => ({
      ok: reason === null,
      json: async () => reason ? { reason } : h.response(JSON.parse(options.body)),
    }),
  });
  h = harness({ controller: { request: args => api.request(args), onInvalidSession: value => revoked.push(value) } });
  await h.controller.ready;
  const saved = await h.cache.read(scope);
  h.controller.setAvailability(true);
  h.drain(); await flush();
  assert.equal(revoked.length, 0);
  assert.equal(h.controller.getState().parts.booking.error, 'ACCOUNT_DELETION_IN_PROGRESS');
  assert.equal(h.controller.getState().parts.booking.data.id, booking.id);
  assert.deepEqual(await h.cache.read(scope), saved);
  assert.equal(h.counts().detached, 0);
  assert.equal(h.delays.size, 3);
  reason = null;
  await h.controller.refresh('manual');
  assert.equal(h.controller.getState().parts.booking.status, 'checked');
  assert.equal(h.delays.size, 0);
  assert.equal(revoked.length, 0);
  // This phone's own missing/revoked session remains a terminal lifecycle event.
  reason = 'SESSION_NOT_FOUND';
  await h.controller.refresh('manual');
  assert.deepEqual(revoked, [{ reason: 'SESSION_NOT_FOUND' }]);
  assert.equal(h.counts().detached, 2);
});

test('first signal before, during or after the first read is covered with bounded revalidation', async () => {
  for (const timing of ['before', 'during', 'after']) {
    const h = harness(); await h.controller.ready; h.controller.setAvailability(true);
    if (timing === 'before') h.signal('booking', 2);
    h.drain(); await flush();
    if (timing === 'during') h.signal('booking', 2);
    h.calls[0].resolve(h.response(h.calls[0], timing === 'before' ? { booking: { ...booking, pickupTime: '09:45' } } : {}));
    await flush();
    if (timing === 'after') h.signal('booking', 2);
    h.drain(); await flush();
    if (timing !== 'before') {
      assert.equal(h.calls.length, 2, timing);
      assert.deepEqual(h.calls[1].parts, ['booking']);
      h.calls[1].resolve(h.response(h.calls[1], { booking: { ...booking, pickupTime: '09:45' } }, 'd'));
      await flush();
    }
    assert.equal(h.controller.getState().parts.booking.data.pickupTime, '09:45');
    assert.equal((await h.cache.read(scope)).parts.booking.data.pickupTime, '09:45');
    const count = h.calls.length;
    await h.controller.purge(); h.signal('tour', 1); h.drain(); await flush();
    assert.equal(h.calls.length, count); assert.equal(h.disk.size, 0);
  }
});

test('partial unavailable retries only failed part and recovers without a new signal', async () => {
  const h = harness(); await h.controller.ready; h.controller.setAvailability(true); h.drain(); await flush();
  h.calls[0].resolve(h.response(h.calls[0])); await flush();
  const done = h.controller.refresh(); await flush();
  const partial = h.response(h.calls[1]); partial.checkedAtMs = 2000; partial.parts.tour = { status: 'unavailable' };
  h.calls[1].resolve(partial); await done;
  const successful = h.controller.getState().parts.booking;
  assert.equal(h.controller.getState().parts.tour.checkedAtMs, 1000);
  assert.deepEqual([...h.delays.values()], [1000]);
  h.drain(); await flush(); h.drain(); await flush();
  assert.deepEqual(h.calls[2].parts, ['tour']);
  const recovered = h.response(h.calls[2], { tour: { ...tour, name: 'Recovered tour' } }, 'd'); recovered.checkedAtMs = 3000;
  h.calls[2].resolve(recovered); await flush();
  assert.equal(h.controller.getState().parts.tour.data.name, 'Recovered tour');
  assert.equal(h.controller.getState().parts.tour.checkedAtMs, 3000);
  assert.equal(h.controller.getState().parts.booking, successful);
  assert.equal(h.delays.size, 0); h.controller.stop();
});

test('persistent partial failure has its own three-retry budget despite unrelated successes', async () => {
  const h = harness(); await h.controller.ready; h.controller.setAvailability(true); h.drain(); await flush();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const call = h.calls.at(-1); const response = h.response(call);
    response.parts.tour = { status: 'unavailable' }; call.resolve(response); await flush();
    if (attempt === 3) break;
    assert.deepEqual([...h.delays.values()], [1000 * 2 ** attempt]);
    const unrelated = h.controller.refresh('manual', ['booking', 'itinerary']); await flush();
    h.calls.at(-1).resolve(h.response(h.calls.at(-1))); await unrelated;
    assert.deepEqual([...h.delays.values()], [1000 * 2 ** attempt]);
    h.drain(); await flush(); h.drain(); await flush();
    assert.deepEqual(h.calls.at(-1).parts, ['tour']);
  }
  assert.equal(h.delays.size, 0); assert.equal(h.calls.length, 7);
  assert.equal(h.controller.getState().parts.tour.status, 'error'); h.controller.stop();
});

test('partial retries cancel on offline, background, invalid session and purge; absence never retries', async () => {
  for (const action of ['offline', 'background', 'invalid', 'purge', 'absent']) {
    const h = harness(); await h.controller.ready; h.controller.setAvailability(true); h.drain(); await flush();
    const response = h.response(h.calls[0]);
    response.parts.itinerary = action === 'absent' ? { status: 'absent', version: 'd'.repeat(64) } : { status: 'unavailable' };
    h.calls[0].resolve(response); await flush();
    if (action !== 'absent') assert.equal(h.delays.size, 1);
    if (action === 'offline') h.controller.setAvailability(false);
    if (action === 'background') h.controller.setAvailability(true, false);
    if (action === 'purge') await h.controller.purge();
    if (action === 'invalid') {
      const done = h.controller.refresh('manual', ['booking']); await flush();
      h.calls.at(-1).reject(Object.assign(new Error('SESSION_CHANGED'), { invalidSession: true })); await done;
    }
    const count = h.calls.length; h.drain(); await flush(); h.drain(); await flush();
    assert.equal(h.calls.length, count, action); assert.equal(h.delays.size, 0, action); h.controller.stop();
  }
});
