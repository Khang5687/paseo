const { withProjectBuildGradle } = require("expo/config-plugins");

const MARKER = "// Paseo idle frames";

/** Applies android-idle-frames/react-android.gradle, which says what it does. */
function configureIdleFrames(contents) {
  if (contents.includes(MARKER)) return contents;
  return `${contents.trimEnd()}

${MARKER}
ext.idleFramesDir = new File(rootDir, "../android-idle-frames").canonicalPath
ext.idleFramesReactNative = new File(["node", "--print", "require.resolve('react-native/package.json')"].execute(null, rootDir).text.trim()).parent
apply from: "\${ext.idleFramesDir}/react-android.gradle"
`;
}

function withAndroidIdleFrames(config) {
  return withProjectBuildGradle(config, (modConfig) => {
    modConfig.modResults.contents = configureIdleFrames(modConfig.modResults.contents);
    return modConfig;
  });
}

module.exports = withAndroidIdleFrames;
module.exports.configureIdleFrames = configureIdleFrames;
