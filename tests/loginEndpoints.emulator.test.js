'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
for (const name of ['FIREBASE_DATABASE_EMULATOR_HOST', 'FIREBASE_AUTH_EMULATOR_HOST']) {
  if (!/^127\.0\.0\.1:\d+$/.test(process.env[name] || '')) throw new Error(`${name} must point to a local emulator`);
}
const projectId = 'demo-llt-login';
process.env.FIREBASE_CONFIG = JSON.stringify({ projectId, databaseURL: `https://${projectId}-default-rtdb.firebaseio.com` });
process.env.GCLOUD_PROJECT = projectId;
process.env.REQUIRE_APP_CHECK_FOR_LOGIN = 'false';
const admin = require('../functions/node_modules/firebase-admin');
const express = require('../functions/node_modules/express');
const { verifyPassengerLogin } = require('../functions/src/domains/passenger-auth/passengerLoginFunction');
const { issueStaffEnrolment } = require('../functions/src/domains/driver-auth/staffEnrolment');
const { installDemoDatabaseRules } = require('./helpers/installDemoDatabaseRules');
const { verifyDriverLogin } = require('../functions/src/domains/driver-auth/driverLoginFunction');
const { createManualPassengerBooking } = require('../functions/src/domains/administration/administrationFunctions');
const { acquireManualBookingLock, releaseManualBookingLock } = require('../functions/src/infrastructure/database/operationLock');
const { recomputeTourProjection } = require('../functions/src/domains/admin-dashboard/dashboardProjectionFunctions');
const { getTourManifest } = require('../functions/src/domains/manifests/manifestFunction');
const { endAppSession, revokeAppSession } = require('../functions/src/domains/app-sessions/sessionFunctions');
const { updateNotificationDeviceRegistration, updateNotificationDevice, getSafetyAlertDetail } = require('../functions/src/domains/notifications/notificationDeviceFunctions');
const { verifyCurrentTourPhotoAccess } = require('../functions/src/domains/media/mediaAccess');
const { resolvePrivatePhotoMedia } = require('../functions/src/domains/media/privateMediaFunctions');
const { getPassengerTripSnapshot } = require('../functions/src/domains/passenger-trip/passengerTripFunctions');
const { assignDriverToTour } = require('../functions/src/domains/driver-assignment/driverAssignmentFunction');
const {
  acquireManualSourceRosterLease,
  releaseManualSourceRosterLease,
} = require('../functions/src/domains/administration/manualPassengerBooking');
const writer = admin.initializeApp(JSON.parse(process.env.FIREBASE_CONFIG), 'login-fixture-writer');
const db = writer.database();
let server; let origin;
test.before(async () => {
  await installDemoDatabaseRules({ projectId });
  const app = express();
  app.use(express.json());
  app.post('/passenger', verifyPassengerLogin);
  app.post('/driver', verifyDriverLogin);
  app.post('/manifest', getTourManifest);
  app.post('/manual', createManualPassengerBooking);
  app.post('/end', endAppSession);
  app.post('/revoke', revokeAppSession);
  app.post('/notifications', updateNotificationDeviceRegistration);
  app.post('/safety', getSafetyAlertDetail);
  app.post('/private-media', resolvePrivatePhotoMedia);
  app.post('/trip', getPassengerTripSnapshot);
  app.post('/assignment', assignDriverToTour);
  app.use((error, _req, res, _next) => res.status(500).json({ testHandlerError: error.message }));
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  // HTTP handlers finish their finally blocks after sending the response.
  await handlersIdle();
  if (server) await new Promise((resolve) => server.close(resolve));
  await Promise.all(admin.apps.map((app) => app.delete()));
});
const newIdentity = async ({ adminMfa = false, secondFactor = null } = {}) => {
  const response = await fetch(`http://${process.env.FIREBASE_AUTH_EMULATOR_HOST}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=emulator-key`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true }),
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  let token = body.idToken;
  if (adminMfa || secondFactor) {
    // Emulator-only synthetic verified claims. This tests server authorization,
    // not the external Identity Platform factor enrolment ceremony.
    const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
    payload.email_verified = true;
    payload.firebase = { ...payload.firebase, sign_in_provider: 'password', sign_in_second_factor: adminMfa ? 'totp' : secondFactor };
    token = [Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url'),
      Buffer.from(JSON.stringify(payload)).toString('base64url'), ''].join('.');
  }
  return { uid: body.localId, token };
};
const login = async (kind, identity, body, extraHeaders = {}) => {
  if (kind === 'driver' && body.enrolmentSecret === undefined && (await db.ref(`drivers/${body.driverId}`).get()).exists()) {
    const approval = await issueStaffEnrolment({ db, driverId: body.driverId, adminUid: 'synthetic-admin' });
    body = { ...body, enrolmentSecret: approval.secret };
  }
  const response = await fetch(`${origin}/${kind}`, { method: 'POST',
    headers: { ...extraHeaders, 'Content-Type': 'application/json', Authorization: `Bearer ${identity.token}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
  const result = { status: response.status, body: await response.json() };
  await handlersIdle();
  return result;
};

const waitForManualMutationCleanup = async (tourId, bookingRefs = []) => {
  let clearReads = 0;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [tourLock, control, ...bookingLocks] = await Promise.all([
      admin.database().ref(`manual_booking_creation_locks/tours/${tourId}`).once('value'),
      admin.database().ref(`sync_roster_control/${tourId}`).once('value'),
      ...bookingRefs.map(ref => admin.database().ref(`manual_booking_creation_locks/bookings/${ref}`).once('value')),
    ]);
    if (!tourLock.exists() && !control.val()?.owner && bookingLocks.every(lock => !lock.exists())) {
      clearReads += 1;
      if (clearReads >= 3) return;
    } else {
      clearReads = 0;
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.fail('Manual booking mutation fences were not released');
};

// Wait for the driver's post-response admission cleanup through the real DB.
const handlersIdle = async () => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const [policy, assignment] = await Promise.all([
      db.ref('driver_login_policy/v1/loginAdmissions').once('value'),
      db.ref('driver_assignment_active/v1').once('value'),
    ]);
    if (!policy.exists() && !Object.values(assignment.val() || {}).some((entry) => entry.loginAdmissions)) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail('Driver login admissions were not released');
};
const seedBooking = (ref) => db.ref().update({
  [`booking_identities/${ref}`]: { bookingRef: ref, email: 'passenger@example.invalid', tourId: 'LOGIN_TOUR' },
  [`bookings/${ref}`]: { bookingRef: ref, tourId: 'LOGIN_TOUR', passengerNames: ['Synthetic Passenger'] },
});
const passengerBody = (ref) => ({ bookingRef: ref, email: 'passenger@example.invalid' });
const seedPolicy = (enforceSingleDevice) => db.ref('driver_login_policy/v1').set({
  schemaVersion: 1, enforceSingleDevice, generation: 1, revision: 1,
  updatedAtMs: Date.now(), transitionPhase: 'stable',
});

test('retained credentials do not admit roster-only or superseded source bookings', async () => {
  await db.ref('tours/LOGIN_TOUR').set({isActive:true,name:'Synthetic tour'});
  for (const [ref,patch] of [['ROSTER_ONLY',{loginEligible:false}],
    ['ROSTER_OLD',{sourceRoster:{schemaVersion:1,state:'not_in_report',revision:'a'.repeat(64)}}]]) {
    await seedBooking(ref);
    await db.ref(`bookings/${ref}`).update(patch);
    const identity=await newIdentity();
    const result=await login('passenger',identity,passengerBody(ref));
    assert.equal(result.status,401);
    assert.equal(result.body.reason,'INVALID_CREDENTIALS');
    assert.equal((await db.ref(`app_sessions/${identity.uid}`).once('value')).exists(),false);
    assert.equal((await db.ref(`bookings/${ref}`).once('value')).exists(),true);
  }
});

test('full roster HTTP endpoint is driver-only and keeps roster-only passengers available to the assigned driver', async () => {
  const ids=['a','b'].map(char=>`srcpax_v1_${char.repeat(64)}`);
  const rev='c'.repeat(64);
  await db.ref().update({
    'tours/LOGIN_TOUR':{isActive:true,name:'Synthetic tour',rosterSync:{schemaVersion:1,state:'ready',generation:rev,reportDate:'2026-10-10'}},
    'bookings/HTTP_ROSTER':{tourId:'LOGIN_TOUR',loginEligible:false,
      passengerDetails:[{name:'Synthetic A'},{name:'Synthetic B'}],
      sourceRoster:{schemaVersion:1,state:'active',revision:rev,passengerIds:ids,
        passengerCount:2,passengerIdsJson:JSON.stringify(ids)}},
    'tour_manifests/LOGIN_TOUR/bookings/HTTP_ROSTER':{
      rosterRevision:rev,passengerIdsJson:JSON.stringify(ids),passengerStatusCodes:'BP'},
  });
  await seedBooking('HTTP_PASSENGER');
  const passenger=await newIdentity();
  assert.equal((await login('passenger',passenger,passengerBody('HTTP_PASSENGER'))).status,200);
  const denied=await login('manifest',passenger,{tourId:'LOGIN_TOUR'});
  assert.equal(denied.status,403);
  assert.equal(denied.body.reason,'NOT_AUTHORIZED');
  assert.equal(Object.hasOwn(denied.body,'bookings'),false);
  const driver=await newIdentity();
  await db.ref().update({
    'drivers/D-HTTP-ROSTER':{name:'Synthetic Driver',currentTourId:'LOGIN_TOUR',authUid:driver.uid},
    'tour_manifests/LOGIN_TOUR/assigned_drivers/D-HTTP-ROSTER':true,
  });
  assert.equal((await login('driver',driver,{driverId:'D-HTTP-ROSTER'})).status,200);
  const allowed=await login('manifest',driver,{tourId:'LOGIN_TOUR'});
  assert.equal(allowed.status,200);
  const booking=allowed.body.bookings.find(row=>row.id==='HTTP_ROSTER');
  assert.deepEqual(booking.passengerNames,['Synthetic A','Synthetic B']);
  assert.deepEqual(booking.passengerStatus,['BOARDED','PENDING']);
  assert.equal(booking.rosterRevision,rev);
  assert.equal(Object.hasOwn(booking,'sourceRoster'),false);
  assert.equal(Object.hasOwn(booking,'loginEligible'),false);
  await db.ref('tours/LOGIN_TOUR/rosterSync').remove();
});
test.beforeEach(() => seedPolicy(false));

test('manual source-roster lease contends across Admin connections and releases a cold-cache owner safely', async () => {
  const contenderApp = admin.initializeApp(JSON.parse(process.env.FIREBASE_CONFIG), 'manual-lease-contender');
  const releaseApp = admin.initializeApp(JSON.parse(process.env.FIREBASE_CONFIG), 'manual-lease-cold-release');
  const staleReaderApp = admin.initializeApp(JSON.parse(process.env.FIREBASE_CONFIG), 'manual-lease-stale-reader');
  const contenderDb = contenderApp.database();
  const releaseDb = releaseApp.database();
  const staleReaderDb = staleReaderApp.database();
  const tourId = `LEASE_${Date.now()}_${Math.floor(Math.random() * 100000)}`;
  const leaseRef = db.ref(`sync_roster_control/${tourId}`);
  await leaseRef.set({
    schemaVersion: 1, completedGeneration: 'fixture-generation', completedReportDate: '2026-10-09',
  });

  assert.equal(await acquireManualSourceRosterLease({ db, tourId, owner: 'manual-owner' }), true);
  assert.equal(await acquireManualSourceRosterLease({ db: contenderDb, tourId, owner: 'publisher-owner' }), false);
  const held = (await leaseRef.once('value')).val();
  assert.equal(held.owner, 'manual-owner');
  assert.equal(held.completedGeneration, 'fixture-generation');
  assert.equal(held.completedReportDate, '2026-10-09');

  // Warm another connection with the old owner before that owner releases.
  const staleHeld = await staleReaderDb.ref(`sync_roster_control/${tourId}`).get();
  assert.equal(staleHeld.val().owner, 'manual-owner');

  // A new Admin app has not read this path; release must still read the server
  // state before its transaction so it cannot mistake the owner for null.
  await releaseManualSourceRosterLease({ db: releaseDb, tourId, owner: 'manual-owner' });
  const released = (await leaseRef.once('value')).val();
  assert.equal(Object.hasOwn(released, 'owner'), false);
  assert.equal(Object.hasOwn(released, 'leaseUntilMs'), false);
  assert.equal(released.completedGeneration, 'fixture-generation');
  assert.equal(released.completedReportDate, '2026-10-09');
  assert.equal(await acquireManualSourceRosterLease({ db: staleReaderDb, tourId, owner: 'publisher-owner' }), true);
  await releaseManualSourceRosterLease({ db: db, tourId, owner: 'publisher-owner' });

  const operationLockPath = `manual_booking_creation_locks/tours/${tourId}`;
  assert.equal(await acquireManualBookingLock({
    db, path: operationLockPath, owner: 'manual-owner', nowMs: Date.now(),
  }), true);
  const staleOperationLock = await staleReaderDb.ref(operationLockPath).get();
  assert.equal(staleOperationLock.val().owner, 'manual-owner');
  await releaseManualBookingLock({ db: releaseDb, path: operationLockPath, owner: 'manual-owner' });
  assert.equal(await acquireManualBookingLock({
    db: staleReaderDb, path: operationLockPath, owner: 'publisher-owner', nowMs: Date.now(),
  }), true);
  await releaseManualBookingLock({ db, path: operationLockPath, owner: 'publisher-owner' });
  await leaseRef.remove();
  await db.ref(operationLockPath).remove();
});

test('manual HTTP creation is lease-fenced, preserves source counts, and separates login eligibility from the driver roster', async () => {
  const adminIdentity = await newIdentity({ adminMfa: true });
  const adminUid = adminIdentity.uid;
  const tourId = `MANUAL_HTTP_${Date.now()}`;
  const generation = 'd'.repeat(64);
  const sourceBookingRef = `SOURCE_${Date.now()}`;
  const absentBookingRef = `ABSENT_${Date.now()}`;
  const rosterOnlyRef = `ROSTER_${Date.now()}`;
  const loginEligibleRef = `EMAIL_${Date.now()}`;
  const heldLeaseRef = `HELD_${Date.now()}`;
  const updatingRef = `UPDATING_${Date.now()}`;
  await db.ref().update({
    [`admin_users/${adminUid}`]: true,
    [`tours/${tourId}`]: {
      tourCode: tourId.replaceAll('_', ' '), name: 'Synthetic manual test tour',
      isActive: true, startDate: '01/11/2026', endDate: '01/11/2026',
      maxParticipants: 53, sold: 1, bookedPassengerCount: 1, manifestPassengerCount: 1,
      manualPassengerCount: 0, currentParticipants: 0,
      rosterSync: { schemaVersion: 1, state: 'ready', generation, reportDate: '2026-10-10' },
    },
    [`bookings/${sourceBookingRef}`]: {
      bookingRef: sourceBookingRef, tourId, passengerNames: ['Synthetic source passenger'], seatNumbers: [1],
    },
    [`bookings/${absentBookingRef}`]: {
      bookingRef: absentBookingRef, tourId, passengerNames: ['Synthetic absent passenger'], seatNumbers: [2],
      sourceRoster: { schemaVersion: 1, state: 'not_in_report', revision: 'e'.repeat(64) },
    },
    [`tour_manifests/${tourId}/bookings/${sourceBookingRef}`]: { status: 'PENDING' },
    [`sync_roster_control/${tourId}`]: {
      schemaVersion: 1, completedGeneration: generation, completedReportDate: '2026-10-10',
    },
  });

  const manualCreate = (bookingRef, seatNumber, email = '') => login('manual', adminIdentity, {
    tourId, bookingRef, email, pickupDate: '2026-11-01', pickupTime: '08:30',
    pickupLocation: 'Synthetic Test Stop',
    passengers: [{ name: `Synthetic ${bookingRef}`, phone: '+44 7700 900001', seatNumber }],
  }, { Origin: 'http://localhost' });

  const activeSeat = await manualCreate(`ACTIVE_${Date.now()}`, 1);
  assert.equal(activeSeat.status, 409);
  assert.equal(activeSeat.body.reason, 'SEAT_ALREADY_ASSIGNED');
  await waitForManualMutationCleanup(tourId, []);
  const absentSeat = await manualCreate(rosterOnlyRef, 2);
  assert.equal(absentSeat.status, 201, JSON.stringify(absentSeat.body));
  assert.equal(absentSeat.body.loginEligible, false);
  await waitForManualMutationCleanup(tourId, [rosterOnlyRef]);
  const rosterOnlyBooking = (await db.ref(`bookings/${rosterOnlyRef}`).once('value')).val();
  assert.equal(rosterOnlyBooking.loginEligible, false);
  assert.equal((await db.ref(`booking_identities/${rosterOnlyRef}`).once('value')).exists(), false);
  assert.equal((await db.ref(`tours/${tourId}/manualPassengerCount`).once('value')).val(), 1);

  const emailBooking = await manualCreate(loginEligibleRef, 3, 'manual-passenger@example.invalid');
  assert.equal(emailBooking.status, 201, JSON.stringify(emailBooking.body));
  assert.equal(emailBooking.body.loginEligible, true);
  await waitForManualMutationCleanup(tourId, [loginEligibleRef]);
  const identityRecord = (await db.ref(`booking_identities/${loginEligibleRef}`).once('value')).val();
  assert.equal(identityRecord.normalizedEmail, 'manual-passenger@example.invalid');
  const passengerIdentity = await newIdentity();
  assert.equal((await login('passenger', passengerIdentity, {
    bookingRef: loginEligibleRef, email: 'manual-passenger@example.invalid',
  })).status, 200);

  const driverIdentity = await newIdentity();
  const driverId = `D_MANUAL_${Date.now()}`;
  await db.ref().update({
    [`drivers/${driverId}`]: { name: 'Synthetic test driver', currentTourId: tourId, authUid: driverIdentity.uid },
    [`tour_manifests/${tourId}/assigned_drivers/${driverId}`]: true,
  });
  assert.equal((await login('driver', driverIdentity, { driverId })).status, 200);
  const driverManifest = await login('manifest', driverIdentity, { tourId });
  assert.equal(driverManifest.status, 200, JSON.stringify(driverManifest.body));
  const driverBooking = driverManifest.body.bookings.find(booking => booking.id === rosterOnlyRef);
  assert.ok(driverBooking);
  assert.deepEqual(driverBooking.passengerNames, [`Synthetic ${rosterOnlyRef}`]);
  assert.deepEqual(driverBooking.seatNumbers, [2]);

  const tourAfterCreates = (await db.ref(`tours/${tourId}`).once('value')).val();
  assert.equal(tourAfterCreates.manualPassengerCount, 2);
  assert.equal(tourAfterCreates.sold, 1);
  assert.equal(tourAfterCreates.bookedPassengerCount, 1);
  assert.equal(tourAfterCreates.manifestPassengerCount, 1);
  assert.equal(tourAfterCreates.currentParticipants, 0);
  await recomputeTourProjection({
    db: admin.database(), tourId,
    order: { sourceEventAtMs: Date.now(), sourceEventId: `manual-count-test:${tourId}` },
  });
  const adminProjection = (await db.ref(`admin_dashboard/v1/tours/${tourId}`).once('value')).val();
  assert.equal(adminProjection.passengerCount, 3);
  assert.equal(adminProjection.passengerCountSource, 'tour.sold+tour.manualPassengerCount');
  const completedControl = (await db.ref(`sync_roster_control/${tourId}`).once('value')).val();
  assert.equal(completedControl.completedGeneration, generation);
  assert.equal(completedControl.completedReportDate, '2026-10-10');
  assert.equal(Object.hasOwn(completedControl, 'owner'), false);
  assert.equal(Object.hasOwn(completedControl, 'leaseUntilMs'), false);

  await db.ref(`sync_roster_control/${tourId}`).update({ owner: 'synthetic-publisher', leaseUntilMs: Date.now() + 60000 });
  const heldLease = await manualCreate(heldLeaseRef, 4);
  assert.equal(heldLease.status, 409);
  assert.equal(heldLease.body.reason, 'ROSTER_SYNC_IN_PROGRESS');
  assert.equal((await db.ref(`bookings/${heldLeaseRef}`).once('value')).exists(), false);
  assert.equal((await db.ref(`sync_roster_control/${tourId}/owner`).once('value')).val(), 'synthetic-publisher');
  await db.ref(`sync_roster_control/${tourId}`).update({ owner: null, leaseUntilMs: null });
  await waitForManualMutationCleanup(tourId, [heldLeaseRef]);

  await db.ref(`tours/${tourId}/rosterSync/state`).set('updating');
  const updating = await manualCreate(updatingRef, 4);
  assert.equal(updating.status, 409);
  assert.equal(updating.body.reason, 'ROSTER_SYNC_IN_PROGRESS');
  assert.equal((await db.ref(`bookings/${updatingRef}`).once('value')).exists(), false);
  await waitForManualMutationCleanup(tourId, [heldLeaseRef, updatingRef]);
  await db.ref().update({
    [`admin_users/${adminUid}`]: null,
    [`tours/${tourId}`]: null,
    [`bookings/${sourceBookingRef}`]: null,
    [`bookings/${absentBookingRef}`]: null,
    [`bookings/${rosterOnlyRef}`]: null,
    [`bookings/${loginEligibleRef}`]: null,
    [`booking_identities/${loginEligibleRef}`]: null,
    [`tour_manifests/${tourId}`]: null,
    [`sync_roster_control/${tourId}`]: null,
    [`drivers/${driverId}`]: null,
    [`app_sessions/${driverIdentity.uid}`]: null,
    [`app_sessions/${passengerIdentity.uid}`]: null,
  });
});

test('passenger HTTP login issues a complete session and supports an immediate repeat', async () => {
  const identity = await newIdentity();
  await db.ref().update({
    'booking_identities/LOGIN123': { bookingRef: 'LOGIN123', email: 'passenger@example.invalid', tourId: 'LOGIN_TOUR' },
    'bookings/LOGIN123': { bookingRef: 'LOGIN123', tourId: 'LOGIN_TOUR', passengerNames: ['Synthetic Passenger'] },
    'tours/LOGIN_TOUR': { isActive: true, name: 'Synthetic Tour', startDate: '14/09/2026', endDate: '20/09/2026' },
  });
  let previous;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await login('passenger', identity, { bookingRef: 'LOGIN123', email: 'passenger@example.invalid' });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.valid, true, JSON.stringify(result.body));
    assert.equal(result.body.session.principalType, 'passenger');
    assert.notEqual(result.body.session.sessionId, previous);
    previous = result.body.session.sessionId;
    const session = (await db.ref(`app_sessions/${identity.uid}`).once('value')).val();
    assert.equal(session.sessionId, previous);
    assert.equal(Object.hasOwn(session, 'driverId'), false, 'RTDB removes null fields');
    const mediaAccess = await verifyCurrentTourPhotoAccess({ db, authUid: identity.uid, tourId: 'LOGIN_TOUR' });
    assert.equal(mediaAccess.allowed, true, mediaAccess.reason);
    assert.equal(mediaAccess.principalId, session.principalId);
    assert.equal((await db.ref(`tours/LOGIN_TOUR/participants/${identity.uid}/sessionId`).once('value')).val(), previous);
    assert.equal((await db.ref(`app_session_locks/${identity.uid}`).once('value')).exists(), false);
    assert.equal((await db.ref('account_deletion_passenger_locks').once('value')).exists(), false);
    assert.equal((await db.ref(`app_session_role_claim_jobs/v1/${identity.uid}`).once('value')).exists(), false);
    const claims = (await writer.auth().getUser(identity.uid)).customClaims;
    assert.match(claims.privatePhotoOwnerKey, /^pax_v2_/);
  }
});

test('source booking transfer denies the retained old session until fresh login without deleting old history', async () => {
  const bookingRef = 'HTTP_SOURCE_TRANSFER';
  const oldTourId = 'HTTP_TRANSFER_OLD';
  const newTourId = 'HTTP_TRANSFER_NEW';
  const oldPassengerId = `srcpax_v1_${'d'.repeat(64)}`;
  const newPassengerId = `srcpax_v1_${'e'.repeat(64)}`;
  const oldRevision = 'f'.repeat(64);
  const newRevision = 'a'.repeat(64);
  const sourceRoster = (revision, passengerId) => ({ schemaVersion: 1, state: 'active', revision,
    passengerIds: [passengerId], passengerCount: 1, passengerIdsJson: JSON.stringify([passengerId]) });
  const boarding = { rosterRevision: oldRevision, passengerIdsJson: JSON.stringify([oldPassengerId]),
    passengerStatusCodes: 'B', status: 'BOARDED' };
  const oldMessage = { text: 'Synthetic retained history', timestamp: Date.now() };
  await db.ref().update({
    [`tours/${oldTourId}`]: { isActive: true, name: 'Synthetic former tour', tourCode: 'HTTP TRANSFER OLD',
      startDate: '14/09/2026', endDate: '20/09/2026' },
    [`tours/${newTourId}`]: { isActive: true, name: 'Synthetic destination tour', tourCode: 'HTTP TRANSFER NEW',
      startDate: '14/09/2026', endDate: '20/09/2026' },
    [`bookings/${bookingRef}`]: { bookingRef, tourId: ' http transfer old ', loginEligible: true,
      passengerNames: ['Synthetic transferred passenger'], passengerDetails: [{ name: 'Synthetic transferred passenger' }],
      sourceRoster: sourceRoster(oldRevision, oldPassengerId) },
    [`booking_identities/${bookingRef}`]: { bookingRef, email: 'passenger@example.invalid', tourId: oldTourId },
    [`tour_manifests/${oldTourId}/bookings/${bookingRef}`]: boarding,
    [`chats/${oldTourId}/messages/retained_transfer_history`]: oldMessage,
  });
  const identity = await newIdentity();
  const initial = await login('passenger', identity, passengerBody(bookingRef));
  assert.equal(initial.status, 200, JSON.stringify(initial.body));
  const oldSession = (await db.ref(`app_sessions/${identity.uid}`).get()).val();
  assert.equal(oldSession.tourId, oldTourId);
  const oldParticipant = (await db.ref(`tours/${oldTourId}/participants/${identity.uid}`).get()).val();
  const oldProfile = (await db.ref(`users/${identity.uid}`).get()).val();
  const mediaRequest = { tourId: oldTourId, ownerKey: oldSession.principalId, photoIds: ['missing_fixture_photo'] };
  // A missing photo returns 404 only after the real authenticated session guard
  // has granted access. No Storage emulator or signed URL stub is needed.
  const before = await login('private-media', identity, mediaRequest);
  assert.equal(before.status, 404, JSON.stringify(before.body));
  assert.equal(before.body.reason, 'NOT_FOUND');

  // Simulate only the authoritative importer write through the local Admin SDK.
  // Preserve the old runtime so denial cannot be explained by removed authority.
  await db.ref().update({
    [`bookings/${bookingRef}/tourId`]: ' http transfer new ',
    [`bookings/${bookingRef}/sourceRoster`]: sourceRoster(newRevision, newPassengerId),
    [`booking_identities/${bookingRef}/tourId`]: 'http transfer new',
    [`tour_manifests/${newTourId}/bookings/${bookingRef}`]: { rosterRevision: newRevision,
      passengerIdsJson: JSON.stringify([newPassengerId]), passengerStatusCodes: 'P', status: 'PENDING' },
  });
  assert.deepEqual((await db.ref(`app_sessions/${identity.uid}`).get()).val(), oldSession);
  assert.deepEqual((await db.ref(`users/${identity.uid}`).get()).val(), oldProfile);
  assert.deepEqual((await db.ref(`tours/${oldTourId}/participants/${identity.uid}`).get()).val(), oldParticipant);
  const oldAccess = await verifyCurrentTourPhotoAccess({ db, authUid: identity.uid, tourId: oldTourId });
  assert.equal(oldAccess.allowed, false);
  assert.equal(oldAccess.reason, 'SESSION_TOUR_MISMATCH');
  const deniedMedia = await login('private-media', identity, mediaRequest);
  assert.equal(deniedMedia.status, 403, JSON.stringify(deniedMedia.body));
  assert.deepEqual(deniedMedia.body, { success: false, reason: 'NOT_AUTHORIZED' });

  const trip = async sessionId => {
    const response = await fetch(`${origin}/trip`, { method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${identity.token}`,
        Origin: 'http://localhost:19006' },
      body: JSON.stringify({ expectedSessionId: sessionId, parts: ['booking', 'tour'], versions: {} }),
      signal: AbortSignal.timeout(15000) });
    return { status: response.status, body: await response.json(),
      corsOrigin: response.headers.get('access-control-allow-origin') };
  };
  const deniedTrip = await trip(oldSession.sessionId);
  assert.equal(deniedTrip.status, 403, JSON.stringify(deniedTrip.body));
  assert.deepEqual(deniedTrip.body, { success: false, reason: 'SESSION_SCOPE_MISMATCH' });
  assert.equal(deniedTrip.corsOrigin, 'http://localhost:19006');

  const fresh = await login('passenger', identity, passengerBody(bookingRef));
  assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
  assert.equal(fresh.body.session.tourId, newTourId);
  assert.notEqual(fresh.body.session.sessionId, oldSession.sessionId);
  assert.equal(fresh.body.session.principalId, oldSession.principalId);
  const freshTrip = await trip(fresh.body.session.sessionId);
  assert.equal(freshTrip.status, 200, JSON.stringify(freshTrip.body));
  assert.equal(freshTrip.body.scope.tourId, newTourId);
  assert.equal(freshTrip.body.parts.booking.data.tourId, newTourId);
  assert.equal(freshTrip.corsOrigin, 'http://localhost:19006');
  const staleTrip = await trip(oldSession.sessionId);
  assert.equal(staleTrip.status, 409);
  assert.equal(staleTrip.body.reason, 'SESSION_CHANGED');
  assert.deepEqual((await db.ref(`tour_manifests/${oldTourId}/bookings/${bookingRef}`).get()).val(), boarding);
  assert.deepEqual((await db.ref(`chats/${oldTourId}/messages/retained_transfer_history`).get()).val(), oldMessage);
});

test('two passenger phones share the booking identity while logout and revocation remain installation-local', async () => {
  await seedBooking('DEVICE123');
  await db.ref('tours/LOGIN_TOUR/tourCode').set('LOGIN_TOUR');
  const first = await newIdentity();
  const second = await newIdentity();
  assert.equal((await login('passenger', first, passengerBody('DEVICE123'))).status, 200);
  const before = (await db.ref(`app_sessions/${first.uid}`).once('value')).val();
  const admitted = await login('passenger', second, passengerBody('DEVICE123'));
  assert.equal(admitted.status, 200, JSON.stringify(admitted.body));
  assert.equal(admitted.body.valid, true);
  assert.equal(admitted.body.stablePassengerId, before.principalId);
  assert.notEqual(admitted.body.session.sessionId, before.sessionId);
  assert.deepEqual((await db.ref(`app_sessions/${first.uid}`).once('value')).val(), before);
  const security = (await db.ref('passenger_identity_security/DEVICE123').get()).val();
  assert.equal(security.deviceAuthorizationVersion, 2);
  assert.equal(security.authorizedAuthUids[first.uid], true);
  assert.equal(security.authorizedAuthUids[second.uid], true);
  const trip = await login('trip', second, { expectedSessionId: admitted.body.session.sessionId,
    parts: ['booking','tour'], versions: {} }, { Origin: 'http://localhost:19006' });
  assert.equal(trip.status, 200, JSON.stringify(trip.body));
  assert.equal(trip.body.parts.booking.data.id, 'DEVICE123');
  const media = await login('private-media', second, { tourId: before.tourId,
    ownerKey: before.principalId, photoIds: ['missing_fixture_photo'] });
  assert.equal(media.status, 404, JSON.stringify(media.body));
  const wrong = await newIdentity();
  const refused = await login('passenger', wrong, { bookingRef: 'DEVICE123', email: 'incorrect@example.invalid' });
  assert.equal(refused.status, 401);
  assert.equal((await db.ref(`app_sessions/${wrong.uid}`).get()).exists(), false);
  assert.equal((await db.ref(`passenger_identity_security/DEVICE123/authorizedAuthUids/${wrong.uid}`).get()).exists(), false);
  const ended = await login('end', second, { expectedSessionId: admitted.body.session.sessionId, reason: 'user_logout' });
  assert.equal(ended.status, 200, JSON.stringify(ended.body));
  assert.equal((await db.ref(`app_sessions/${second.uid}`).get()).exists(), false);
  assert.deepEqual((await db.ref(`app_sessions/${first.uid}`).get()).val(), before);
  const repeated = await login('passenger', second, passengerBody('DEVICE123'));
  assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
  const operator = await newIdentity({ adminMfa: true });
  await db.ref(`admin_users/${operator.uid}`).set(true);
  const revoked = await login('revoke', operator, { authUid: second.uid,
    expectedSessionId: repeated.body.session.sessionId, reason: 'staff_request' },
  { Origin: 'https://loch-lomond-travel-admin.web.app' });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  assert.equal((await db.ref(`app_sessions/${second.uid}`).get()).exists(), false);
  assert.deepEqual((await db.ref(`app_sessions/${first.uid}`).get()).val(), before);
  assert.equal((await db.ref('passenger_identity_security/DEVICE123').get()).val().authorizedAuthUids[first.uid], true);
  assert.equal((await db.ref(`app_session_locks/${second.uid}`).once('value')).exists(), false);
  assert.equal((await db.ref('account_deletion_passenger_locks').once('value')).exists(), false);
});

test('passenger contention preserves the other owner and succeeds immediately after release', async () => {
  const identity = await newIdentity();
  await seedBooking('BUSY123');
  const lock = { owner: 'other-operation', operation: 'issue', expiresAtMs: Date.now() + 60000 };
  await db.ref(`app_session_locks/${identity.uid}`).set(lock);
  const blocked = await login('passenger', identity, passengerBody('BUSY123'));
  assert.equal(blocked.status, 503);
  assert.equal(blocked.body.reason, 'SESSION_IN_PROGRESS');
  assert.deepEqual((await db.ref(`app_session_locks/${identity.uid}`).once('value')).val(), lock);
  await db.ref(`app_session_locks/${identity.uid}`).remove();
  assert.equal((await login('passenger', identity, passengerBody('BUSY123'))).status, 200);
});

test('assigned driver can repeat login while single-device policy rejects a different installation', async () => {
  await seedPolicy(true);
  const identity = await newIdentity();
  await db.ref().update({
    'drivers/D-ASSIGNED': { name: 'Synthetic Assigned Driver', currentTourId: 'LOGIN_TOUR', authUid: identity.uid },
    'tour_manifests/LOGIN_TOUR/assigned_drivers/D-ASSIGNED': true,
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await login('driver', identity, { driverId: 'D-ASSIGNED' });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.session.tourId, 'LOGIN_TOUR');
    assert.equal(result.body.identityClaimed, true);
  }
  const rejected = await login('driver', await newIdentity(), { driverId: 'D-ASSIGNED' });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.body.reason, 'DRIVER_ALREADY_LINKED');
  assert.equal((await db.ref('driver_login_claim_reservations').once('value')).exists(), false);
  await seedPolicy(false);
  assert.equal((await login('driver', await newIdentity(), { driverId: 'D-ASSIGNED' })).status, 200);
});

test('driver contention and unknown driver return structured failures and release admissions', async () => {
  const identity = await newIdentity();
  await db.ref('drivers/D-BUSY').set({ name: 'Synthetic Driver' });
  await db.ref(`app_session_locks/${identity.uid}`).set({ owner: 'another', operation: 'issue', expiresAtMs: Date.now() + 60000 });
  const busy = await login('driver', identity, { driverId: 'D-BUSY' });
  assert.equal(busy.status, 503);
  assert.equal(busy.body.reason, 'SESSION_IN_PROGRESS');
  await db.ref(`app_session_locks/${identity.uid}`).remove();
  assert.equal((await login('driver', identity, { driverId: 'D-BUSY' })).status, 200);
  const unknown = await login('driver', await newIdentity(), { driverId: 'D-UNKNOWN' });
  assert.equal(unknown.body.valid, false);
  assert.notEqual(unknown.status, 500);
});

test('switching passenger to driver and back removes former driver authority and completes claims', async () => {
  await seedPolicy(true);
  const identity = await newIdentity();
  await seedBooking('SWITCH123');
  await db.ref('drivers/D-SWITCH').set({ name: 'Synthetic Driver', authUid: identity.uid });
  assert.equal((await login('passenger', identity, passengerBody('SWITCH123'))).status, 200);
  assert.equal((await login('driver', identity, { driverId: 'D-SWITCH' })).status, 200);
  await writer.auth().setCustomUserClaims(identity.uid, { driverId: 'D-SWITCH', isDriver: true, unrelated: true });
  const result = await login('passenger', identity, passengerBody('SWITCH123'));
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal((await db.ref('drivers/D-SWITCH/authUid').once('value')).exists(), false);
  assert.equal((await db.ref(`users/${identity.uid}/driverId`).once('value')).exists(), false);
  assert.equal((await db.ref(`app_session_role_claim_jobs/v1/${identity.uid}`).once('value')).exists(), false);
  assert.equal((await db.ref('driver_login_claim_reservations').once('value')).exists(), false);
  const claims = (await writer.auth().getUser(identity.uid)).customClaims;
  assert.equal(claims.isDriver, undefined);
  assert.equal(claims.driverId, undefined);
  assert.equal(claims.unrelated, true);
  await seedPolicy(false);
});

test('driver HTTP login issues a complete session and supports an immediate repeat', async () => {
  await db.ref('driver_login_policy/v1').remove();
  const identity = await newIdentity();
  await db.ref('drivers/D-LOGIN').set({ name: 'Synthetic Driver' });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await login('driver', identity, { driverId: 'D-LOGIN' });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.valid, true, JSON.stringify(result.body));
    assert.equal(result.body.session.principalType, 'driver');
    assert.equal((await db.ref(`app_sessions/${identity.uid}/sessionId`).once('value')).val(), result.body.session.sessionId);
    assert.equal((await db.ref(`app_session_locks/${identity.uid}`).once('value')).exists(), false);
    assert.equal((await db.ref('driver_login_policy/v1/loginAdmissions').once('value')).exists(), false);
  }
});

test('a transient Auth claim failure releases login locks and the next passenger attempt recovers', async (t) => {
  await seedBooking('CLAIM123');
  const identity = await newIdentity();
  const auth = admin.auth();
  const original = auth.setCustomUserClaims.bind(auth);
  let fail = true;
  t.mock.method(auth, 'setCustomUserClaims', async (...args) => {
    if (fail) { fail = false; throw Object.assign(new Error('Synthetic transient Auth failure'), { code: 'auth/internal-error' }); }
    return original(...args);
  });
  const failed = await login('passenger', identity, passengerBody('CLAIM123'));
  assert.equal(failed.status, 503);
  assert.equal(failed.body.reason, 'ROLE_TRANSITION_IN_PROGRESS');
  assert.equal((await db.ref(`app_session_locks/${identity.uid}`).once('value')).exists(), false);
  assert.equal((await db.ref('account_deletion_passenger_locks').once('value')).exists(), false);
  const job = (await db.ref(`app_session_role_claim_jobs/v1/${identity.uid}`).once('value')).val();
  assert.equal(job.attemptCount, 1);
  assert.equal((await login('passenger', identity, passengerBody('CLAIM123'))).status, 200);
  assert.equal((await db.ref(`app_session_role_claim_jobs/v1/${identity.uid}`).once('value')).exists(), false);
});

test('cold-cache lease renewal and release preserve foreign owners and reject missing or expired leases', async () => {
  const { renewAppSessionLock, releaseAppSessionLock } = require('../functions/lib/appSessionLock');
  const { acquirePassengerAccountDeletionLock, renewPassengerAccountDeletionLock, releasePassengerAccountDeletionLock } = require('../functions/src/domains/account-deletion/accountDeletionCoordination');
  const reader = admin.database();
  const nowMs = Date.now();
  for (const [key, owner, expiresAtMs, expected] of [
    ['held', 'mine', nowMs + 60000, true], ['foreign', 'someone-else', nowMs + 60000, false],
    ['expired', 'mine', nowMs - 1000, false], ['missing', null, null, false],
  ]) {
    const authUid = `lease-${key}`;
    const record = owner ? { owner, operation: 'issue', expiresAtMs } : null;
    await db.ref(`app_session_locks/${authUid}`).set(record);
    assert.equal(await renewAppSessionLock({ db: reader, authUid, owner: 'mine', nowMs }), expected);
    if (!expected) assert.deepEqual((await db.ref(`app_session_locks/${authUid}`).once('value')).val(), record);
    if (key === 'foreign') {
      assert.equal(await releaseAppSessionLock({ db: reader, authUid, owner: 'mine' }), false);
      assert.deepEqual((await db.ref(`app_session_locks/${authUid}`).once('value')).val(), record);
    }
  }
  const held = await acquirePassengerAccountDeletionLock({ db, bookingRef: 'LEASE123', ownerId: 'mine', nowMs });
  const cold = { ...held, ref: reader.ref('account_deletion_passenger_locks/v1').child(held.key) };
  assert.equal(await renewPassengerAccountDeletionLock({ lock: cold, nowMs }), true);
  assert.equal(await releasePassengerAccountDeletionLock({ lock: { ...cold, ownerId: 'foreign' } }), false);
  assert.equal(await releasePassengerAccountDeletionLock({ lock: cold }), true);
  assert.equal(await renewPassengerAccountDeletionLock({ lock: cold, nowMs }), false);
});

test('chat status projection finalizes and releases leases from fresh Admin SDK caches', async () => {
  const { reconcileChatActorStatus } = require('../functions/lib/chatPresenceProjection');
  const { buildPassengerSessionRecord, buildPassengerParticipantRecord } = require('../functions/lib/appSession');
  const nowMs = Date.now();
  const session = buildPassengerSessionRecord({ authUid: 'chat-cache-test', principalId: `pax_v2_${'e'.repeat(32)}`, tourId: 'CHAT_TEST', nowMs });
  const record = { schemaVersion: 2, authUid: session.authUid, appSessionId: session.sessionId, principalId: session.principalId, principalType: 'passenger', actorKey: session.principalId, tourId: session.tourId, tourActorKey: `${session.tourId}|${session.principalId}`, scope: 'group', name: 'Synthetic passenger', isDriver: false, timestamp: nowMs, expiresAtMs: nowMs + 300000 };
  await db.ref().update({
    [`app_sessions/${session.authUid}`]: session,
    [`tours/${session.tourId}/participants/${session.authUid}`]: buildPassengerParticipantRecord({ session }),
    [`chat_presence_sessions/group/${session.sessionId}`]: record,
    [`chat_typing_sessions/group/${session.sessionId}`]: record,
  });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const fresh = admin.initializeApp(JSON.parse(process.env.FIREBASE_CONFIG), `chat-fresh-${attempt}`);
    try {
      const result = await reconcileChatActorStatus({ database: fresh.database(), tourId: session.tourId, actorKey: session.principalId, nowMs });
      assert.equal(result.ok, true);
      assert.equal(result.presence.online, true);
      assert.equal(result.typing.timestamp, nowMs);
      const state = (await db.ref(`chat_status_projection_state/group/${session.tourId}/${session.principalId}`).once('value')).val();
      assert.equal(state.leaseOwner, undefined);
      assert.equal(state.revision, attempt + 1);
    } finally { await fresh.delete(); }
  }
});

test('media mutation locks release from a fresh cache and cannot release a foreign owner', async () => {
  const { acquireMediaRecordLock, releaseMediaRecordLock } = require('../functions/src/domains/media/groupMediaFunctions');
  const fresh = admin.initializeApp(JSON.parse(process.env.FIREBASE_CONFIG), 'media-fresh-cache');
  try {
    for (const visibility of ['group', 'private']) {
      const acquired = await acquireMediaRecordLock({ db: fresh.database(), visibility, tourId: 'MEDIA_TEST', photoId: 'photo1', ownerKey: 'owner1', owner: 'first' });
      assert.equal(acquired.acquired, true);
      assert.equal(await releaseMediaRecordLock(acquired), true);
      assert.equal((await acquired.ref.once('value')).exists(), false);
      const foreign = await acquireMediaRecordLock({ db, visibility, tourId: 'MEDIA_TEST', photoId: 'photo1', ownerKey: 'owner1', owner: 'foreign' });
      assert.equal(await releaseMediaRecordLock({ ref: foreign.ref, owner: 'wrong' }), false);
      assert.equal((await foreign.ref.once('value')).val().owner, 'foreign');
    }
  } finally { await fresh.delete(); }
});

test('driver notification saves release locks and logout allows immediate re-login with live chat and location', async () => {
  const identity = await newIdentity();
  const tourId = 'DRIVER_CYCLE'; const driverId = 'D-CYCLE';
  await db.ref().update({
    [`drivers/${driverId}`]: { name: 'Synthetic Driver', currentTourId: tourId },
    [`tour_manifests/${tourId}/assigned_drivers/${driverId}`]: true,
    [`tours/${tourId}`]: { name: 'Synthetic Tour', isActive: true },
  });
  const signedIn = await login('driver', identity, { driverId });
  assert.equal(signedIn.status, 200, JSON.stringify(signedIn.body));
  const session = signedIn.body.session;
  const input = { action: 'reconcile', permissionState: 'granted', pushToken: 'ExponentPushToken[synthetic-cycle-token]',
    operationalEligible: true, tourId, appSessionId: session.sessionId, appSessionRevision: session.sessionRevision };
  for (let index = 0; index < 3; index += 1) {
    const saved = await login('notifications', identity, { ...input, action: index ? 'preferences' : 'reconcile' });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.device.operationalEligible, true);
    assert.equal((await db.ref(`notification_device_locks/${identity.uid}`).once('value')).exists(), false);
  }
  const nowMs = Date.now();
  const record = { schemaVersion: 2, authUid: identity.uid, appSessionId: session.sessionId, principalId: session.principalId,
    principalType: 'driver', actorKey: driverId, tourId, tourActorKey: `${tourId}|${driverId}`, scope: 'group',
    name: 'Synthetic Driver', isDriver: true, timestamp: nowMs, expiresAtMs: nowMs + 300000 };
  const { reconcileChatActorStatus } = require('../functions/lib/chatPresenceProjection');
  const { reconcileDriverLocationProjection } = require('../functions/lib/driverLocationProjection');
  const liveSharingSessionId = 'track_driver_cycle';
  const sourceKey = `${session.sessionId}|${liveSharingSessionId}`;
  await db.ref().update({
    [`driver_tracking_sessions/${sourceKey}`]: { schemaVersion: 1, authUid: identity.uid, appSessionId: session.sessionId,
      driverId, tourId, liveSharingSessionId, status: 'active', startedAtMs: nowMs, expiresAtMs: session.expiresAtMs },
    [`chat_presence_sessions/group/${session.sessionId}`]: record,
    [`chat_typing_sessions/group/${session.sessionId}`]: record,
    [`driver_location_sessions/${sourceKey}`]: { ...record, liveSharingSessionId, source: 'auto', mode: 'live', driverId,
      accuracy: 5, cleanupAtMs: nowMs + 300000, latitude: 56, longitude: -4 },
  });
  // Independent SDK connections reproduce competing source triggers during logout.
  const fresh = admin.initializeApp(JSON.parse(process.env.FIREBASE_CONFIG), 'driver-cycle-projections');
  try {
    // Drain every admitted trigger before closing an SDK connection, even when
    // one trigger fails; teardown must not obscure the original failure.
    const settled = await Promise.allSettled([
      reconcileChatActorStatus({ database: fresh.database(), tourId, actorKey: driverId }),
      reconcileChatActorStatus({ database: db, tourId, actorKey: driverId }),
      reconcileDriverLocationProjection({ database: fresh.database(), tourId }),
    ]);
    for (const result of settled) if (result.status === 'rejected') throw result.reason;
    assert.equal((await db.ref(`chats/${tourId}/presence/${driverId}`).once('value')).val().online, true);
    assert.equal((await db.ref(`tours/${tourId}/driverLocation`).once('value')).val().isSharing, true);
    const ended = await login('end', identity, { expectedSessionId: session.sessionId, reason: 'user_logout' });
    assert.equal(ended.status, 200, JSON.stringify(ended.body));
    assert.equal((await db.ref(`app_sessions/${identity.uid}`).once('value')).exists(), false);
    assert.equal((await db.ref(`chat_presence_sessions/group/${session.sessionId}`).once('value')).exists(), false);
    assert.equal((await db.ref(`driver_location_sessions/${sourceKey}`).once('value')).exists(), false);
    assert.equal((await db.ref(`tours/${tourId}/driverLocation`).once('value')).val().isSharing, false);
    const repeated = await login('driver', identity, { driverId });
    assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
    assert.notEqual(repeated.body.session.sessionId, session.sessionId);
  } finally { await fresh.delete(); }
});

test('notification mutation holds both locks until persistence completes and cannot release another owner', async () => {
  const { releaseNotificationDeviceLock } = require('../functions/lib/appSessionCleanup');
  const fresh = admin.initializeApp(JSON.parse(process.env.FIREBASE_CONFIG), 'notification-lock-cache');
  const authUid = 'notification-lock-test';
  const lockRef = db.ref(`notification_device_locks/${authUid}`);
  try {
    await lockRef.set({ owner: 'foreign', expiresAtMs: Date.now() + 30000 });
    assert.equal(await releaseNotificationDeviceLock({ lockRef: fresh.database().ref(`notification_device_locks/${authUid}`), owner: 'wrong' }), false);
    assert.equal((await lockRef.once('value')).val().owner, 'foreign');
    assert.equal(await releaseNotificationDeviceLock({ lockRef: fresh.database().ref(`notification_device_locks/${authUid}`), owner: 'foreign' }), true);
    let proceed; let entered;
    const held = new Promise((resolve) => { proceed = resolve; });
    const started = new Promise((resolve) => { entered = resolve; });
    const database = fresh.database();
    const wrapped = { app: database.app, ref: (path) => {
      const ref = database.ref(path);
      if (path === `notification_devices/${authUid}`) {
        const original = ref.once.bind(ref);
        ref.once = async (...args) => { entered(); await held; return original(...args); };
      }
      return ref;
    } };
    const operation = updateNotificationDevice({ db: wrapped, authUid, input: { action: 'preferences', permissionState: 'denied' } });
    await started;
    try {
      assert.equal((await lockRef.once('value')).exists(), true);
      assert.equal((await db.ref(`app_session_locks/${authUid}`).once('value')).exists(), true);
    } finally { proceed(); }
    assert.equal((await operation).status, 200);
    assert.equal((await lockRef.once('value')).exists(), false);
  } finally { await fresh.delete(); }
});

test('group and private photo variants reach ready across cold-cache transactions', async () => {
  const { generatePhotoVariantsForRecord } = require('../functions/src/domains/media/photoVariants');
  const sharp = require('../functions/node_modules/sharp');
  const source = await sharp({ create: { width: 32, height: 32, channels: 3, background: '#23439a' } }).png().toBuffer();
  for (const visibility of ['group', 'private']) {
    const collection = visibility === 'group' ? 'group_tour_photos/VARIANT_TEST' : 'private_tour_photos/VARIANT_TEST/owner1';
    const record = { storagePath: `${collection}/source.png`, userId: 'owner1', variantStatus: 'processing' };
    await db.ref(`${collection}/photo1`).set(record);
    const saved = new Map([[record.storagePath, source]]);
    const metadata = new Map([[record.storagePath, { generation: '1', size: String(source.length), metadata: {} }]]);
    let generation = 1;
    const bucket = { file: (objectPath) => ({
      download: async () => [saved.get(objectPath)],
      getMetadata: async () => {
        if (!metadata.has(objectPath)) throw Object.assign(new Error('Missing object'), { code: 404 });
        return [metadata.get(objectPath)];
      },
      setMetadata: async (value) => metadata.set(objectPath, { ...metadata.get(objectPath), ...value }),
      save: async (buffer, options) => {
        assert.equal(options.preconditionOpts.ifGenerationMatch, 0);
        if (metadata.has(objectPath)) throw Object.assign(new Error('Object exists'), { code: 412 });
        saved.set(objectPath, buffer);
        metadata.set(objectPath, { ...options.metadata, generation: String(++generation), size: String(buffer.length) });
      },
      delete: async (options) => {
        if (metadata.get(objectPath)?.generation !== String(options.ifGenerationMatch)) {
          throw Object.assign(new Error('Generation changed'), { code: 412 });
        }
        metadata.delete(objectPath); saved.delete(objectPath);
      },
    }) };
    const fresh = admin.initializeApp(JSON.parse(process.env.FIREBASE_CONFIG), `variant-${visibility}`);
    try {
      const result = await generatePhotoVariantsForRecord({ bucketName: 'synthetic', visibility, tourId: 'VARIANT_TEST', ownerKey: visibility === 'private' ? 'owner1' : null, photoId: 'photo1', photoRecord: record, database: fresh.database(), dbRoot: fresh.database().ref(collection), storageBucket: bucket });
      assert.equal(result.status, 'ready', JSON.stringify(result));
      const stored = (await db.ref(`${collection}/photo1`).once('value')).val();
      assert.equal(stored.variantStatus, 'ready');
      assert.ok(saved.get(stored.viewerStoragePath)?.length);
      assert.ok(saved.get(stored.thumbnailStoragePath)?.length);
      for (const path of [stored.viewerStoragePath, stored.thumbnailStoragePath]) {
        assert.equal(metadata.get(path).metadata.sourcePath, record.storagePath);
        assert.equal(metadata.get(path).metadata.sourceGeneration, '1');
        assert.equal(metadata.get(path).metadata.visibility, visibility);
      }
    } finally { await fresh.delete(); }
  }
});

test('authenticated admin assignment finishes its durable transition and exact replay preserves passenger history', async () => {
  const operator = await newIdentity({ adminMfa: true });
  await db.ref().update({
    [`admin_users/${operator.uid}`]: true,
    'drivers/D-ASSIGNMENT-COLD': { currentTourId: 'ASSIGNMENT_OLD', assignmentRevision: 0, name: 'Synthetic driver' },
    'tours/ASSIGNMENT_OLD': { tourCode: 'ASSIGNMENT OLD', name: 'Old synthetic tour', driverId: 'D-ASSIGNMENT-COLD', driverAssignmentRevision: 0 },
    'tours/ASSIGNMENT_NEXT': { tourCode: 'ASSIGNMENT NEXT', name: 'New synthetic tour', isActive: true, driverAssignmentRevision: 0 },
    'tour_manifests/ASSIGNMENT_OLD/assigned_drivers/D-ASSIGNMENT-COLD': true,
    'tour_manifests/ASSIGNMENT_NEXT/bookings/retained-history': { passengerCount: 2, boardingStatus: 'BOARDED' },
  });
  const input = { driverId: 'D-ASSIGNMENT-COLD', tourId: 'ASSIGNMENT_NEXT', operation: 'assign',
    expectedDriverRevision: 0, expectedTourRevision: 0, idempotencyKey: 'synthetic-admin-assignment-cold-replay' };
  const headers = { Origin: 'https://loch-lomond-travel-admin.web.app' };
  const assigned = await login('assignment', operator, input, headers);
  assert.equal(assigned.status, 200, JSON.stringify(assigned));
  assert.equal(assigned.body.success, true);
  assert.equal((await db.ref('drivers/D-ASSIGNMENT-COLD/currentTourId').get()).val(), 'ASSIGNMENT_NEXT');
  assert.equal((await db.ref('driver_assignment_active/v1/D-ASSIGNMENT-COLD').get()).exists(), false);
  const revision = (await db.ref('drivers/D-ASSIGNMENT-COLD/assignmentRevision').get()).val();
  const replay = await login('assignment', operator, input, headers);
  assert.equal(replay.status, 200, JSON.stringify(replay));
  assert.equal((await db.ref('drivers/D-ASSIGNMENT-COLD/assignmentRevision').get()).val(), revision);
  assert.deepEqual((await db.ref('tour_manifests/ASSIGNMENT_NEXT/bookings/retained-history').get()).val(),
    { passengerCount: 2, boardingStatus: 'BOARDED' });
});

test('safety HTTP reads and mutations require current admin allowlist and TOTP, with revoked identities rejected', async () => {
  const tourId = 'SAFETY_ADMIN_MFA';
  const headers = { Origin: 'https://loch-lomond-travel-admin.web.app' };
  for (const secondFactor of [null, 'phone', 'totp']) {
    const identity = await newIdentity({ secondFactor });
    const eventId = `event_${secondFactor || 'none'}`;
    const path = `tours/${tourId}/safetyAlerts/${eventId}`;
    await db.ref().update({ [`admin_users/${identity.uid}`]: true,
      [path]: { status: 'pending', message: 'Synthetic safety alert', timestampMs: Date.now() } });
    const before = (await db.ref(path).once('value')).val();
    for (const action of [undefined, 'acknowledge']) {
      const response = await login('safety', identity, { tourId, eventId, ...(action ? { action } : {}) }, headers);
      assert.equal(response.status, secondFactor === 'totp' ? 200 : 403, JSON.stringify(response.body));
      if (secondFactor !== 'totp') assert.deepEqual((await db.ref(path).once('value')).val(), before);
    }
    if (secondFactor !== 'totp') continue;
    assert.equal((await db.ref(`${path}/status`).once('value')).val(), 'acknowledged');
    await db.ref(`admin_users/${identity.uid}`).remove();
    assert.equal((await login('safety', identity, { tourId, eventId }, headers)).status, 403);
    await db.ref(`admin_users/${identity.uid}`).set(true);
    await admin.auth().updateUser(identity.uid, { disabled: true });
    assert.equal((await login('safety', identity, { tourId, eventId, action: 'resolve' }, headers)).status, 401);
    assert.equal((await db.ref(`${path}/status`).once('value')).val(), 'acknowledged');
  }
});
