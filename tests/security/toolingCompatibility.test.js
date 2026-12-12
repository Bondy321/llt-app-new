'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { createRequire } = require('node:module');
const test = require('node:test');

test('React Native discovers the clipboard podspec and generates its native module schema', () => {
  const rn = createRequire(require.resolve('react-native/package.json'));
  const { generateSchemaInfo } = rn('./scripts/codegen/generate-artifacts-executor/generateSchemaInfos.js');
  const libraryPath = path.dirname(require.resolve('@react-native-clipboard/clipboard/package.json'));
  const config = require('@react-native-clipboard/clipboard/package.json').codegenConfig;
  const result = generateSchemaInfo({ libraryPath, config }, 'ios');
  assert.equal(result.supportedApplePlatforms.ios, true);
  const modules = Object.values(result.schema.modules);
  assert.ok(modules.some(module => module.type === 'NativeModule'
    && module.spec.methods.some(method => method.name === 'getString')));
});

test('React Native debugger middleware can still resolve the Edge browser locator', () => {
  const middleware = createRequire(require.resolve('@react-native/dev-middleware'));
  assert.equal(typeof middleware('chromium-edge-launcher').Launcher.getFirstInstallation, 'function');
});

test('Istanbul accepts application sources and excludes tests with the installed file matcher', () => {
  const istanbul = createRequire(require.resolve('babel-plugin-istanbul'));
  const TestExclude = istanbul('test-exclude');
  const filter = new TestExclude({ include: ['components/**/*.js'], exclude: ['**/*.test.js'] });
  assert.equal(filter.shouldInstrument('components/map/MapScreenView.js'), true);
  assert.equal(filter.shouldInstrument('components/map/MapScreenView.test.js'), false);
});

test('Firebase tooling still selects archive files with include and exclude patterns', () => {
  const files = require('archiver-utils/file');
  const selected = files.expand({ cwd: path.resolve(__dirname, '../../functions') },
    ['*.json', '!package-lock.json']);
  assert.ok(selected.includes('package.json'));
  assert.ok(!selected.includes('package-lock.json'));
});

test('Firebase CLI Pub/Sub injects the expected trace context into an outgoing message', t => {
  const cli = createRequire(require.resolve('firebase-tools/package.json'));
  const pubsub = createRequire(cli.resolve('@google-cloud/pubsub'));
  const tracing = pubsub('./telemetry-tracing.js');
  const traceId = 'a'.repeat(32);
  const spanId = 'b'.repeat(16);
  const message = {};
  tracing.setGloballyEnabled(true);
  t.after(() => tracing.setGloballyEnabled(false));
  tracing.injectSpan({ spanContext: () => ({ traceId, spanId, traceFlags: 1 }) }, message);
  assert.equal(message.attributes.googclient_traceparent, '00-' + traceId + '-' + spanId + '-01');
});
