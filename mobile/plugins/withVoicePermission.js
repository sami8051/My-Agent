// Local config plugin: keep android.permission.RECORD_AUDIO for voice messages.
// expo-image-picker with microphonePermission: false blocks RECORD_AUDIO for every
// package, including the microphone feature that expo-audio adds. This plugin runs
// last and keeps the microphone permission while camera and storage stay blocked.
const { withAndroidManifest } = require('expo/config-plugins');

const RECORD_AUDIO = 'android.permission.RECORD_AUDIO';

module.exports = function withVoicePermission(config) {
  return withAndroidManifest(config, (cfg) => {
    const manifest = cfg.modResults.manifest;
    const permissions = Array.isArray(manifest['uses-permission']) ? manifest['uses-permission'] : [];
    const kept = permissions.filter(
      (entry) => !(entry && entry.$ && entry.$['android:name'] === RECORD_AUDIO && entry.$['tools:node'] === 'remove'),
    );
    if (!kept.some((entry) => entry && entry.$ && entry.$['android:name'] === RECORD_AUDIO)) {
      kept.push({ $: { 'android:name': RECORD_AUDIO } });
    }
    manifest['uses-permission'] = kept;
    return cfg;
  });
};
