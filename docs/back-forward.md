# Back and Forward

Two arrows at the top left of the wide headers (iPad, Mac, web) move through the places you opened, in the order you opened them. Holding Back, or right-clicking it with a mouse, lists the last 8 places. Slack's arrows and Safari's held Back button are the models.

Code: `packages/app/src/navigation/visit-history/`.

- **A place** is a chat (a workspace, the sidebar's unit), a project page, the Board or Needs you. New workspace, Notes and Schedules are not places: Back from one of them returns to the last place you were in. Tabs inside a chat are not places either.
- **Recording.** `VisitHistoryHost` watches the route, so it does not matter what opened a place. The same place twice in a row counts once. Opening a new place drops what was ahead, as in a browser.
- **In memory, per window, 50 places.** A restart starts empty.
- **Gone places** are stepped over when you press, not removed: an archived chat, or a chat or project whose host is not loaded. A chat you unarchive is back in the history. From an archived chat, the first Back shows the list you [picked it from](agent-lifecycle.md#reading-an-archived-chat). An arrow is greyed out when no live place is left on its side.
- **Order opened, not the navigation stack.** The Board's own Back key and the browser's Back button are ordinary moves here, recorded like any other. Reading them as "history back" would throw away the Board after Board, Full chat, and Back could no longer return to it.
- **Needs you opens where you left it.** Opening a chat takes the page off the stack, so its scroll place lives in `needs-you/open.ts`. The buttons that open the page start it at the top.
- **The stack stays short.** `navigateToRootPage` returns to a Board, Needs you or project page that is still in the stack above the chat, and pushes only when it is not there. Going back and forth between two pages never stacks copies. See [expo-router.md](expo-router.md) for why the host route must not be popped.
- **Cmd+[ and Cmd+]** keep their meaning: the previous and next chat in the sidebar ([keyboard-shortcuts.md](keyboard-shortcuts.md)).
- **The arrows are wide only.** The phone header has no room for them. A chat that Needs you opened gets one key there, an arrow with the page's icon, like the [Board's](control-board.md). The key shows in the chat a card opened, while Needs you is the place right before it (`useCameFromNeedsYou`); a chat the Board opened earlier then has no Board key, so there is one way back. The page forgets that chat when it shows again, so the chat picked in the list later gets no key.
- **Android's Back walks the same places** (`android-back.ts`), on every width. What is open closes first: the keyboard, a sheet, the sidebar, the explorer, a page's own step. With no place left it leaves the app, also when another page still lies under the chat. On a page that is no place it pops the stack, as Android does. In a place it never pops: the page that would come up counts as a new place, and Back would go round for ever. So a finite number of Backs always leaves the app.
- **Not in Settings.** Its sidebar has its own Back to where you came from; a second Back on the same row reads as a choice.
- **Long press on touch, right click with a mouse.** With a mouse a long press is left unset, since react-native-web cancels the click of a held button.

A new wide header gets the arrows from `MenuHeader`. One that builds its own `ScreenHeader` puts `<VisitHistoryButtons />` after `<SidebarMenuToggle />`.

## Check route

`npx playwright test --project=browser e2e/browser/back-forward.spec.ts` from `packages/app` taps through it at 1180×820 with a held Back button, and leaves `back-list.png` in its output folder. By hand, in the web app at 1180×820 with touch:

1. Open two chats, then the Board. On the Board tap Open chat, Full chat, then the header's Back: the same round of the Board is back, with the chat still open beside its question.
2. Tap the Board's own Back: the chat is back.
3. Hold Back: the list shows the Board and both chats, newest first, each chat with its project. Tap one. Forward is lit now.
4. Archive a chat you visited. Both arrows step over it and the list leaves it out.
5. Turn the iPad upright (820×1180): the arrows stay left of the title.
6. On Needs you scroll down and tap Open chat, then Back: the page is back with that chat in the same spot.
7. At 390×844 there are no arrows. A chat opened from Needs you has the arrow with the inbox at the top right, which goes back to it; a chat opened from the sidebar does not.
8. On an Android phone: open two chats, then Needs you, then a card's chat. Back shows Needs you, the second chat, the first chat, then the phone's home screen. Open the sidebar or a file over a chat first: Back closes it and stays in the chat.
