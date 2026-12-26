const { withMainActivity } = require("expo/config-plugins");

// Android keeps the intent an app was first opened with. When it shuts the app behind your back and
// you tap the icon, the new process gets that intent again, and a link in it opens once more, however
// long ago you tapped it. A saved state, even an empty one, says that Android starts the activity
// again. A link tapped now comes through onNewIntent and is not touched.
const FORGET = "if (savedInstanceState != null) intent?.data = null";
const ANCHOR = /^( *)super\.onCreate\(null\)$/m;

function configureOldStartLink(contents) {
  if (contents.includes(FORGET)) return contents;
  if (!ANCHOR.test(contents) || !contents.includes("savedInstanceState: Bundle?")) {
    throw new Error("Could not find super.onCreate(null) in MainActivity");
  }
  // Before super.onCreate, which hands the intent to expo-linking.
  return contents.replace(ANCHOR, (line, indent) => `${indent}${FORGET}\n${line}`);
}

module.exports = (config) =>
  withMainActivity(config, (mod) => {
    mod.modResults.contents = configureOldStartLink(mod.modResults.contents);
    return mod;
  });
module.exports.configureOldStartLink = configureOldStartLink;
