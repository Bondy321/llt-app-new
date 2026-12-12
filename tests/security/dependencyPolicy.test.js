'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planPatches, applyPatches, hash } = require('../../scripts/security/dependencyPatches');
const { evaluateAudit, parseAudit } = require('../../scripts/security/audit');
const manifest = require('../../scripts/security/patchManifest.json');
const formatPolicy = manifest.patches.find(item => item.package === 'sprintf-js');
const { definitions } = require('../../scripts/security/patchDefinitions');
const root = path.resolve(__dirname, '../..');

function fixture(t, newline = '\n') {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'llt-security-policy-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const packageRoot = path.join(directory, 'node_modules/sprintf-js');
  fs.mkdirSync(path.join(packageRoot, 'src'), { recursive: true });
  let source = fs.readFileSync(path.join(root, 'node_modules/sprintf-js/src/sprintf.js'), 'utf8').replace(/\r\n/g, '\n');
  const anchor = 'switch (match[8]) {';
  const transform = definitions[`sprintf-js@${formatPolicy.version}`].transforms['src/sprintf.js'];
  source = source.replace(transform(anchor), anchor);
  assert.equal(hash(source), formatPolicy.files['src/sprintf.js'].before, 'fixture is attested upstream source');
  fs.writeFileSync(path.join(packageRoot, 'src/sprintf.js'), source.replace(/\n/g, newline));
  fs.writeFileSync(path.join(packageRoot, 'package.json'), JSON.stringify({ name: 'sprintf-js', version: formatPolicy.version }));
  fs.writeFileSync(path.join(directory, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: { 'node_modules/sprintf-js': { version: formatPolicy.version, integrity: formatPolicy.integrity } } }));
  return { directory, packageRoot, file: path.join(packageRoot, 'src/sprintf.js') };
}

test('patch installation validates before bytes, normalizes only CRLF, and is idempotent', t => {
  const data = fixture(t, '\r\n');
  assert.throws(() => applyPatches(data.directory, true), /Missing or changed/);
  assert.equal(applyPatches(data.directory).length, 1);
  assert.equal(hash(fs.readFileSync(data.file)), formatPolicy.files['src/sprintf.js'].after);
  assert.equal(planPatches(data.directory).changes.length, 0);
  assert.equal(applyPatches(data.directory, true).length, 1);
});

test('unexpected source bytes fail before any mutation', t => {
  const data = fixture(t);
  fs.appendFileSync(data.file, '\n// unexplained change\n');
  const before = fs.readFileSync(data.file);
  assert.throws(() => applyPatches(data.directory), /Unknown source bytes/);
  assert.deepEqual(fs.readFileSync(data.file), before);
});

test('file symlinks and redirected parent directories fail without external writes', t => {
  const data = fixture(t);
  const external = path.join(data.directory, 'external');
  fs.mkdirSync(external);
  const target = path.join(external, 'sprintf.js');
  fs.copyFileSync(data.file, target);
  const before = fs.readFileSync(target);
  fs.unlinkSync(data.file);
  try {
    fs.symlinkSync(target, data.file, 'file');
    assert.throws(() => applyPatches(data.directory), /symlink/);
    assert.deepEqual(fs.readFileSync(target), before);
    fs.unlinkSync(data.file);
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    // Windows without Developer Mode cannot create file symlinks. The
    // junction case below still proves realpath confinement locally; Linux
    // CI exercises the direct file symlink as well.
    t.diagnostic('Windows denies creating file symlinks; exercising redirected parent junction instead');
  }
  fs.rmdirSync(path.join(data.packageRoot, 'src'));
  fs.symlinkSync(external, path.join(data.packageRoot, 'src'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => applyPatches(data.directory), /symlink escapes/);
  assert.deepEqual(fs.readFileSync(target), before);
});

test('tampered patched bytes, missing files, and versions cannot receive attestation', t => {
  const data = fixture(t);
  applyPatches(data.directory);
  fs.appendFileSync(data.file, '// changed');
  assert.throws(() => applyPatches(data.directory, true), /Missing or changed/);
  fs.unlinkSync(data.file);
  assert.throws(() => applyPatches(data.directory), /Unknown source bytes/);
  fs.writeFileSync(path.join(data.packageRoot, 'package.json'), JSON.stringify({ name: 'sprintf-js', version: '0.0.0' }));
  assert.throws(() => applyPatches(data.directory), /Unreviewed security patch version/);
});

test('incomplete manifests and changed output hashes fail closed', t => {
  const data = fixture(t);
  assert.throws(() => planPatches(data.directory, { ...manifest, patches: [] }), /manifest/);
  const policy = structuredClone(manifest);
  policy.patches.find(item => item.package === 'sprintf-js').files['src/sprintf.js'].after = '0'.repeat(64);
  assert.throws(() => planPatches(data.directory, policy), /output differs/);
  policy.patches.find(item => item.package === 'sprintf-js').files['src/unknown.js'] = { before: null, after: '0'.repeat(64) };
  assert.throws(() => planPatches(data.directory, policy), /file set differs/);
});

test('unlocked nested installed copies and altered upstream integrity fail closed', t => {
  const data = fixture(t);
  const extra = path.join(data.directory, 'node_modules/other/node_modules/sprintf-js');
  fs.mkdirSync(extra, { recursive: true });
  assert.throws(() => applyPatches(data.directory), /Unlocked patch package/);
  fs.rmSync(path.join(data.directory, 'node_modules/other'), { recursive: true });
  const lock = JSON.parse(fs.readFileSync(path.join(data.directory, 'package-lock.json')));
  lock.packages['node_modules/sprintf-js'].integrity = 'changed';
  fs.writeFileSync(path.join(data.directory, 'package-lock.json'), JSON.stringify(lock));
  assert.throws(() => applyPatches(data.directory), /Unreviewed upstream integrity/);
});

const bracePolicy = manifest.patches.find(item => item.package === 'braces');
const installed = [{ location: 'node_modules/braces', package: 'braces', version: bracePolicy.version, advisory: bracePolicy.advisory }];
const direct = () => ({ name: 'braces', severity: 'high', via: [structuredClone(bracePolicy.auditRecord)], nodes: ['node_modules/braces'] });
const report = vulnerabilities => {
  const counts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: Object.keys(vulnerabilities).length };
  Object.values(vulnerabilities).forEach(finding => counts[finding.severity]++);
  return { auditReportVersion: 2, vulnerabilities, metadata: { vulnerabilities: counts } };
};

test('only exact advisory records, installed paths, and a fully resolved via graph pass', () => {
  const findings = { 'braces': direct(), expo: { name: 'expo', severity: 'high', via: ['braces'], nodes: ['node_modules/expo'] } };
  const audit = parseAudit(JSON.stringify(report(findings)), 1);
  assert.equal(evaluateAudit(audit, installed).blockers.length, 0);
  assert.equal(evaluateAudit(audit, installed).mitigated.length, 2);
  for (const mutate of [finding => finding.via[0].range = '<=3.0.4', finding => finding.via[0].source++, finding => finding.via[0].cvss.score = 10, finding => finding.nodes.push('node_modules/unknown/node_modules/braces')]) {
    const changed = structuredClone(audit);
    mutate(changed.vulnerabilities['braces']);
    assert.equal(evaluateAudit(changed, installed).blockers.length, 2);
  }
});

test('additional advisories, incomplete graphs and propagation cycles never pass as patched', () => {
  const additional = direct();
  additional.via.push({ ...bracePolicy.auditRecord, url: 'https://github.com/advisories/GHSA-new-unknown' });
  assert.equal(evaluateAudit(report({ 'braces': additional }), installed).blockers.length, 1);
  const cyclic = report({ a: { name: 'a', severity: 'high', via: ['b'], nodes: ['node_modules/a'] }, b: { name: 'b', severity: 'high', via: ['a'], nodes: ['node_modules/b'] } });
  assert.equal(evaluateAudit(cyclic, installed).blockers.length, 2);
  cyclic.vulnerabilities.a.via = ['missing'];
  assert.equal(evaluateAudit(cyclic, installed).blockers.length, 2);
  assert.equal(evaluateAudit(report({ 'braces': direct() }), []).blockers.length, 1);
});

test('anchored propagation cycles pass only when every branch reaches a verified direct fix', () => {
  const findings = {
    'braces': direct(),
    metro: { name: 'metro', severity: 'high', via: ['metro-config', 'braces'], nodes: ['node_modules/metro'] },
    'metro-config': { name: 'metro-config', severity: 'high', via: ['metro'], nodes: ['node_modules/metro-config'] },
  };
  const audit = parseAudit(JSON.stringify(report(findings)), 1);
  assert.equal(evaluateAudit(audit, installed).blockers.length, 0);
  const disconnected = structuredClone(audit);
  disconnected.vulnerabilities.a = { name: 'a', severity: 'high', via: ['b'], nodes: ['node_modules/a'] };
  disconnected.vulnerabilities.b = { name: 'b', severity: 'high', via: ['a'], nodes: ['node_modules/b'] };
  disconnected.vulnerabilities.metro.via.push('a');
  assert.deepEqual(evaluateAudit(disconnected, installed).blockers.map(item => item.name).sort(), ['a', 'b', 'metro', 'metro-config']);
  const changed = structuredClone(audit);
  changed.vulnerabilities['braces'].via[0].source++;
  assert.equal(evaluateAudit(changed, installed).blockers.length, 3);
});

test('inherited severity reflects every remaining direct advisory without hiding lower-severity findings', () => {
  const findings = {
    'braces': direct(),
    telemetry: { name: 'telemetry', severity: 'moderate', via: [{ ...bracePolicy.auditRecord, source: 999999, name: 'telemetry', dependency: 'telemetry', title: 'Unpatched telemetry advisory', range: '<2.8.0', severity: 'moderate', url: 'https://github.com/advisories/GHSA-unpatched' }], nodes: ['node_modules/telemetry'] },
    tooling: { name: 'tooling', severity: 'high', via: ['braces', 'telemetry'], nodes: ['node_modules/tooling'] },
  };
  const result = evaluateAudit(parseAudit(JSON.stringify(report(findings)), 1), installed);
  assert.equal(result.blockers.length, 0);
  assert.deepEqual(result.unresolved, [
    { name: 'telemetry', severity: 'moderate', reportedSeverity: 'moderate' },
    { name: 'tooling', severity: 'moderate', reportedSeverity: 'high' },
  ]);
  findings.telemetry.via[0].severity = 'high';
  findings.telemetry.severity = 'high';
  assert.equal(evaluateAudit(report(findings), installed).blockers.length, 2);
  findings.telemetry.via = ['missing'];
  assert.equal(evaluateAudit(report(findings), installed).blockers.length, 2);
});

test('malformed direct advisories are rejected even below the release severity threshold', () => {
  for (const via of [null, [], '']) {
    const finding = { name: 'tooling', severity: 'moderate', via: [via], nodes: ['node_modules/tooling'] };
    assert.throws(() => parseAudit(JSON.stringify(report({ tooling: finding })), 1), /Invalid npm direct advisory/);
  }
  const malformed = direct();
  delete malformed.via[0].severity;
  assert.throws(() => parseAudit(JSON.stringify(report({ 'braces': malformed })), 1), /Invalid npm direct advisory/);
});

test('network failures, invalid JSON, incomplete and contradictory audit reports fail closed', () => {
  for (const input of ['', '{}', '{"error":{"code":"ECONNRESET"}}', JSON.stringify({ ...report({}), auditReportVersion: 1 })]) assert.throws(() => parseAudit(input, 1));
  assert.throws(() => parseAudit(JSON.stringify(report({})), null, new Error('network')));
  assert.throws(() => parseAudit(JSON.stringify(report({})), 2));
  assert.throws(() => parseAudit(JSON.stringify(report({})), 1), /contradicts/);
  assert.throws(() => parseAudit(JSON.stringify(report({ 'braces': direct() })), 0), /contradicts/);
  const inconsistent = report({ 'braces': direct() }); inconsistent.metadata.vulnerabilities.total = 0;
  assert.throws(() => parseAudit(JSON.stringify(inconsistent), 1), /counts/);
});
