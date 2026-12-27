const { withMainActivity } = require("expo/config-plugins");

// React Native's getInitialURL reads the link of the activity's intent, and Android keeps the intent
// the activity was first opened with. When it shut the app behind your back, it starts the activity
// again with that one: the icon opened a link from long ago once more, and a link tapped now, which
// comes right after through onNewIntent, was lost.
const ON_CREATE = "  override fun onCreate(savedInstanceState: Bundle?) {\n";
const SUPER_ON_CREATE = "    super.onCreate(null)\n";

const ON_NEW_INTENT = `  override fun onNewIntent(intent: android.content.Intent) {
    setIntent(intent)
    super.onNewIntent(intent)
  }

`;
// A saved state, even an empty one, says that Android starts the activity again. After Back closed
// the app there is none, and an app opened from Recents carries the flag. Before super.onCreate,
// which hands the intent to expo-linking.
const FORGET_OLD_LINK = `    val isFromRecents = (intent.flags and android.content.Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0
    if (savedInstanceState != null || isFromRecents) intent.data = null
`;

function configureStartLink(contents) {
  if (contents.includes(FORGET_OLD_LINK)) return contents;
  if (!contents.includes(ON_CREATE) || !contents.includes(SUPER_ON_CREATE)) {
    throw new Error("Could not find super.onCreate(null) in MainActivity");
  }
  if (contents.includes("override fun onNewIntent(")) {
    throw new Error("MainActivity already has an onNewIntent");
  }
  return contents
    .replace(ON_CREATE, `${ON_NEW_INTENT}${ON_CREATE}`)
    .replace(SUPER_ON_CREATE, `${FORGET_OLD_LINK}${SUPER_ON_CREATE}`);
}

module.exports = (config) =>
  withMainActivity(config, (mod) => {
    mod.modResults.contents = configureStartLink(mod.modResults.contents);
    return mod;
  });
module.exports.configureStartLink = configureStartLink;
