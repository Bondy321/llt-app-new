'use strict';

const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { promisify } = require('node:util');
const { createLocalBuildTarArchive } = require('firebase-tools/lib/deploy/apphosting/util');

test('Firebase CLI can package files and node-gyp can install headers from the resulting download', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'llt-tar-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const headerPath = path.join('include', 'node', 'node.h');
  const releaseDirectory = `node-${process.version}`;
  const fixtureDirectory = path.join(root, releaseDirectory, 'include', 'node');
  await fs.mkdir(fixtureDirectory, { recursive: true });
  const header = '#define LLT_HEADER_TEST 1\n';
  await fs.writeFile(path.join(root, releaseDirectory, headerPath), header);
  const archive = await createLocalBuildTarArchive({ backendId: 'llt-archive-test' }, root, [releaseDirectory]);
  t.after(() => fs.unlink(archive));

  // Serve a local Node distribution so the real node-gyp download, checksum and
  // stream extraction paths run on both platforms without external requests.
  const files = new Map([[`${releaseDirectory}-headers.tar.gz`, await fs.readFile(archive)]]);
  if (process.platform === 'win32') {
    const architecture = process.arch === 'ia32' ? 'x86' : process.arch;
    files.set(`win-${architecture}/node.lib`, Buffer.from('test import library'));
  }
  const checksums = [...files].map(([name, data]) =>
    `${createHash('sha256').update(data).digest('hex')}  ${name}`).join('\n');
  files.set('SHASUMS256.txt', Buffer.from(`${checksums}\n`));
  const server = http.createServer((request, response) => {
    const body = files.get(request.url.replace(`/${process.version}/`, ''));
    response.writeHead(body ? 200 : 404).end(body);
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));

  const headersDirectory = path.join(root, 'headers');
  const mirror = `http://127.0.0.1:${server.address().port}`;
  await promisify(execFile)(process.execPath, [
    require.resolve('node-gyp/bin/node-gyp.js'), 'install',
    `--dist-url=${mirror}`, `--devdir=${headersDirectory}`, '--noproxy=127.0.0.1',
  ], { timeout: 30000, windowsHide: true });
  assert.equal(await fs.readFile(path.join(headersDirectory, process.versions.node, headerPath), 'utf8'), header);
});
