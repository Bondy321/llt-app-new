#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const BUNDLE_ID = 'com.lochlomondtravel.tourapp';
const IOS_APP_ID = '1:500767842880:ios:eaedd7a6ee4c6ca0a4f5a5';

const checkNativeToolchainConfig = (config = require('../../app.config').expo) => {
  const properties = config.plugins?.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties')?.[1];
  if (properties?.android?.kotlinVersion !== '2.4.0' || properties?.android?.minSdkVersion !== 24
    || !config.plugins.includes('./plugins/withFirebaseAndroidToolchain')) {
    throw new Error('RNFirebase 27 requires the reviewed Kotlin 2.4.0 / API 24 / KSP toolchain configuration');
  }
  const iosTarget = Number(properties?.ios?.deploymentTarget);
  if (properties?.ios?.useFrameworks !== 'dynamic' || !Number.isFinite(iosTarget) || iosTarget < 15.1) {
    throw new Error('RNFirebase 27 requires dynamic SPM frameworks and iOS 15.1 or newer');
  }
  return { kotlinVersion: '2.4.0', minSdkVersion: 24, useFrameworks: 'dynamic' };
};

const checkNativeAppCheckConfig = ({
  env = process.env, read = (name) => fs.readFileSync(path.resolve(name), 'utf8'),
  app = require('../../app.config').expo,
} = {}) => {
  const platform = env.EAS_BUILD_PLATFORM;
  if (!['ios', 'android'].includes(platform)) return { checked: false, reason: 'not-native-build' };
  checkNativeToolchainConfig(app);
  const projectId = env.EXPO_PUBLIC_FIREBASE_PROJECT_ID;
  if (!projectId) throw new Error('Native Firebase project ID is required');
  if (platform === 'android') {
    const config = JSON.parse(read(env.GOOGLE_SERVICES_JSON || './google-services.json'));
    const client = config.client?.find((item) => item.client_info?.android_client_info?.package_name === BUNDLE_ID);
    if (config.project_info?.project_id !== projectId || !client?.client_info?.mobilesdk_app_id?.includes(':android:')) {
      throw new Error('Android Firebase configuration does not match this project and package');
    }
  } else {
    const config = read(env.GOOGLE_SERVICES_PLIST || './GoogleService-Info.plist');
    const value = (key) => new RegExp(`<key>\\s*${key}\\s*</key>\\s*<string>([^<]+)</string>`, 'u').exec(config)?.[1];
    if (app.ios?.bundleIdentifier !== BUNDLE_ID
      || app.ios.entitlements?.['com.apple.developer.devicecheck.appattest-environment'] !== 'production'
      || !app.plugins.includes('@react-native-firebase/app')
      || !app.plugins.includes('@react-native-firebase/app-check')) {
      throw new Error('iOS App Attest requires the LLT bundle, production entitlement and Firebase plugins');
    }
    if (value('PROJECT_ID') !== projectId || value('BUNDLE_ID') !== BUNDLE_ID || !value('GOOGLE_APP_ID')?.includes(':ios:')) {
      throw new Error('iOS Firebase configuration does not match this project and bundle');
    }
    if (projectId === 'loch-lomond-travel' || ['testflight', 'production'].includes(env.EAS_BUILD_PROFILE)
      || env.LLT_REQUIRE_PRODUCTION_APPCHECK === 'true') {
      if (projectId !== 'loch-lomond-travel' || value('GOOGLE_APP_ID') !== IOS_APP_ID
        || value('GCM_SENDER_ID') !== '500767842880' || !value('API_KEY')?.trim()
        || env.EXPO_PUBLIC_FIREBASE_MESSAGING_SENDER_ID !== '500767842880'
        || !/^1:500767842880:(ios|web):[a-f0-9]+$/u.test(env.EXPO_PUBLIC_FIREBASE_APP_ID || '')) {
        throw new Error('iOS Firebase configuration must match the registered LLT iPhone app and JS project');
      }
    }
  }
  return { checked: true, platform, projectId };
};
if (require.main === module) {
  try { console.log(JSON.stringify(checkNativeAppCheckConfig())); }
  catch (error) { console.error(`Native App Check configuration: ${error.message}`); process.exitCode = 1; }
}
module.exports = { checkNativeAppCheckConfig, checkNativeToolchainConfig };
