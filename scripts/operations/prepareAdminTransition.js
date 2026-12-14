'use strict';

// Temporary release for the October Functions contract. Keep the existing
// dashboard, mutations and feeds until their matching Functions are released.
const { execFileSync } = require('node:child_process');
const { mkdirSync, writeFileSync } = require('node:fs');
const { join, dirname, resolve } = require('node:path');
const root = resolve(__dirname, '../..');
const baseline = 'b79832f867304497198f0c42f13d3aa8baf538c1';
const reviewed = '57ebd91846abe56dffb0d8f064915b4a26a35e8c';
const git = (...args) => execFileSync('git', args, { cwd: root, maxBuffer: 8 * 1024 * 1024 });
const updates = [
  'package.json', 'package-lock.json', 'buildConfig.js', 'vite.config.js', 'eslint.config.js',
  'src/App.jsx', 'src/components/AdminMfaSetup.jsx', 'src/components/AdminMfaSetup.test.jsx',
  'src/services/adminMfaService.js', 'src/services/adminMfaService.test.js',
  'src/services/boundedRequest.js', 'src/services/adminBuildConfig.test.js', 'src/services/adminRequestHeaders.js',
  'src/features/tours/presentation/tourItineraryReadinessModel.js',
  'src/features/tours/presentation/tourItineraryReadiness.test.js',
];
if (process.argv.length !== 3) throw new Error('Supply one unused staging directory');
const destination = resolve(process.argv[2]);
const paths = git('ls-tree', '-rz', '--name-only', baseline, 'web-admin')
  .toString().split('\0').filter(Boolean).map(name => name.slice('web-admin/'.length));
mkdirSync(destination);
for (const name of new Set([...paths, ...updates])) {
  if (!name || name.includes('..') || name.startsWith('/') || name.includes('\\')) throw new Error('Invalid path');
  const file = join(destination, name);
  mkdirSync(dirname(file), { recursive: true });
  const revision = updates.includes(name) ? reviewed : baseline;
  writeFileSync(file, git('show', revision + ':web-admin/' + name), { flag: 'wx' });
}
console.log(JSON.stringify({ baseline, reviewed, destination }));
