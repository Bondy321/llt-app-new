'use strict';

// Transitional bridge for the pre-launch mobile backend only. Invoke with a
// byte-for-byte export from .settings/rules.json and a NEW output filename.
// Never replace a different live version or leave this in the full cutover.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { tourPublicationGate, tourPublicationReadGrants } = require('../../functions/lib/tourPublicationRules');

const expected = '54084afe42c2b2dcec12e1b1c7b9c74541b1e14750fe97851baf312f77e2738c';
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const publisher = "(auth != null && auth.uid === 'llt-tour-publisher' && auth.lltTourPublisher === true && auth.owner != null)";
const scoped = value => '(' + Array.from({ length: 16 }, (_, i) =>
  '(auth.tourCount > ' + i + ' && ' + value + ' === auth.tour' + i + ')').join(' || ') + ')';

function generate(raw) {
  if (sha(raw) !== expected) throw new Error('Live rules have changed. Reconcile before generating a bridge.');
  const document = JSON.parse(raw);
  const rules = document.rules;
  const allow = (node, key, predicate) => {
    const old = node[key] ?? false;
    node[key] = '(' + old + ') || (' + publisher + ' && (' + predicate + '))';
  };
  // Source transactions preserve pre-existing live data, including legacy
  // fields that would no longer pass validation on a whole-node REST PUT.
  function sourceValidation(node) {
    for (const [key, value] of Object.entries(node)) {
      if (key === '.validate' && value !== true && value !== 'true') {
        node[key] = publisher + ' || (' + value + ')';
      } else if (value && typeof value === 'object') sourceValidation(value);
    }
  }
  const destinations = {
    tours: 'newData.exists()',
    pickupPoints: 'true', // Empty lists are stored as null.
    bookings: scoped("newData.child('tourId').val()"),
    booking_identities: "newData.child('tourId').val() === root.child('bookings').child($bookingRef).child('tourId').val()",
    sync_roster_archive: scoped("newData.child('sourceSnapshot/tourId').val()"),
  };
  for (const { path, predicate } of tourPublicationReadGrants()) {
    const root = path[0];
    const node = path.reduce((parent, key) => (parent[key] ||= {}), rules);
    allow(node, '.read', predicate);
    // The read predicate also checks any prior record and every lease.
    // A journal's new component must still match the exact same ordered IDs.
    let destination = destinations[root];
    if (root === 'sync_roster_control') {
      destination = 'newData.exists() && (' + predicate.replaceAll('data.', 'newData.') + ')';
    }
    if (!destination) throw new Error('Unexpected publisher path');
    allow(node, '.write', '(' + predicate + ') && (' + destination + ')');
    if (root === 'bookings' || root === 'tours') sourceValidation(node);
  }
  const control = rules.sync_roster_control.$tourId = {};
  const completion = '(' + tourPublicationGate() + ') && ' + scoped('$tourId');
  for (const [key, pattern] of [
    ['completedReportDate', '/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/'],
    ['completedGeneration', '/^[a-f0-9]{64}$/'],
  ]) {
    allow(control[key] = {}, '.write', completion + ' && newData.isString() && newData.val().matches(' + pattern + ')');
  }
  return JSON.stringify(document, null, 2) + '\n';
}

if (require.main === module) {
  const [, , input, output] = process.argv;
  if (!input || !output) throw new Error('Expected a live rules export and an unused output path');
  const generated = generate(fs.readFileSync(input));
  fs.writeFileSync(output, generated, { flag: 'wx' });
  console.log(JSON.stringify({ baseline: expected, output: sha(generated), bytes: Buffer.byteLength(generated) }));
}
module.exports = { generate };
