#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { checkNativeAppCheckConfig } = require('../security/checkNativeAppCheckConfig');

// EAS secret files are only materialised on the build worker. Expo also reads
// the plist on the dispatch runner when it resolves signed iOS entitlements.
function prepareIosFirebase(env = process.env, directory = process.cwd()) {
  const encoded = env.LLT_IOS_FIREBASE_PLIST_BASE64?.trim();
  if (!encoded || encoded.length > 65536) throw new Error('Missing or oversized LLT iOS Firebase file');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw new Error('Invalid LLT iOS Firebase file encoding');
  checkNativeAppCheckConfig({
    env: { ...env, EAS_BUILD_PLATFORM: 'ios', LLT_REQUIRE_PRODUCTION_APPCHECK: 'true' },
    read: () => bytes.toString('utf8'),
  });
  fs.writeFileSync(path.join(directory, 'GoogleService-Info.plist'), bytes, { flag: 'wx', mode: 0o600 });
}

if (require.main === module) prepareIosFirebase();
module.exports = { prepareIosFirebase };
