// Local config plugin: keep the TinyASR models uncompressed in the APK
// (TASK-19T 1). The models are merged as app assets by modules/tiny-asr's
// build.gradle; here the same noCompress list is applied to the app so it
// survives `expo prebuild`.
const { withAppBuildGradle } = require('expo/config-plugins');

const NO_COMPRESS_LINE = '        noCompress += ["tzf", "onnx", "tpar", "bin"]';

module.exports = function withTinyAsrAssets(config) {
  return withAppBuildGradle(config, (cfg) => {
    if (cfg.modResults.language !== 'groovy') return cfg;
    const contents = cfg.modResults.contents;
    if (contents.includes('noCompress += ["tzf", "onnx", "tpar", "bin"]')) return cfg;
    cfg.modResults.contents = contents.replace(
      /androidResources\s*\{/,
      `androidResources {\n${NO_COMPRESS_LINE}`,
    );
    return cfg;
  });
};
