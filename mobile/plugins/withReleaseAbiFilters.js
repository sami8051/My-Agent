// Local config plugin: release APKs contain only arm64-v8a and x86_64.
// The setting is applied to Gradle files, so it survives `expo prebuild`.
const { withAppBuildGradle, withGradleProperties } = require('expo/config-plugins');

const ARCHS = 'arm64-v8a,x86_64';

module.exports = function withReleaseAbiFilters(config) {
  config = withGradleProperties(config, (cfg) => {
    const props = cfg.modResults;
    const existing = props.find((entry) => entry.type === 'property' && entry.key === 'reactNativeArchitectures');
    if (existing) existing.value = ARCHS;
    else props.push({ type: 'property', key: 'reactNativeArchitectures', value: ARCHS });
    return cfg;
  });
  config = withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') return cfg;
    if (cfg.modResults.contents.includes('abiFilters "arm64-v8a", "x86_64"')) return cfg;
    cfg.modResults.contents = cfg.modResults.contents.replace(
      /defaultConfig\s*\{/,
      `defaultConfig {\n        ndk {\n            abiFilters "arm64-v8a", "x86_64"\n        }`,
    );
    return cfg;
  });
  return config;
};
