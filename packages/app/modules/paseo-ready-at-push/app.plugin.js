const { withMainApplication } = require("expo/config-plugins");

const FACTORY = "ExpoReactHostFactory.getDefaultReactHost(";
const HOST = "sh.paseo.readyatpush.ReadyReactHost(";

/** Puts our host around Expo's: it can build the screen before there is a window. */
function configureReadyHost(contents) {
  if (contents.includes(HOST)) return contents;
  const start = contents.indexOf(FACTORY);
  if (start < 0) throw new Error("Could not find Expo's React host in MainApplication");
  let open = 0;
  let end = start + FACTORY.length - 1;
  do {
    if (contents[end] === "(") open += 1;
    if (contents[end] === ")") open -= 1;
    end += 1;
  } while (open > 0 && end < contents.length);
  if (open > 0) throw new Error("Expo's React host in MainApplication has no end");
  return `${contents.slice(0, start)}${HOST}${contents.slice(start, end)})${contents.slice(end)}`;
}

module.exports = (config) =>
  withMainApplication(config, (mod) => {
    mod.modResults.contents = configureReadyHost(mod.modResults.contents);
    return mod;
  });
module.exports.configureReadyHost = configureReadyHost;
