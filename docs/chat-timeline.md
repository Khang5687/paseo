# Chat timeline

Rules for expanding rows, scrolling and streaming text in the chat.

## Disclosures hold still

Expanding or collapsing anything keeps the tapped trigger at the same screen y in the first painted frame, with no animation.

- Every disclosure goes through `useDisclosureHold()`. A direct `setState` paints the expanded content over the next row for one frame on Android.
- A row remounts when it scrolls back or its container is reused. Keep open state outside the row, and decide its first painted shape in the commit that mounts it.
- The trigger can move only when the list has no scroll room for the change.

## Who owns the offset

One owner moves the scroll offset at a time: the end pin, the list's anchor row or the user's finger.

The keyboard owns nothing. It translates the list with the composer and never changes the list's size, padding or offset. A keyboard-sized inset commits after the motion and makes rows jump.

Do not use LegendList's `maintainScrollAtEnd`. It scrolls from JS after the mount, so new output paints below the viewport for a frame and the scroll lands short.

The native draw distance starts small and expands to 2000 px once the chat is placed. At 500 px, flinging over an expanded long turn blanked the viewport. Measure on a loaded host before lowering it.

## Scroll view corrections

`modules/paseo-scroll` subclasses React Native's scroll view on Android and iOS. Each correction, its upstream issue and its removal condition are commented in the source. iOS has no native test harness.

Delete an upstream workaround, including a LegendList patch hunk, when its fix ships.

## Streaming text

Providers deliver text in uneven lumps. A shorter daemon coalescing window only makes the lumps smaller and costs more messages, so the app paces what it renders.

- The store keeps the full text. Only the rendered slice is paced, so scroll geometry matches what you see.
- Text seen for the first time renders whole. Only growth is paced.
- Cost per delta must not grow with reply length or revealed history.
- A turn ending commits queued text before the turn status changes.
- The coalescer flushes a burst's first chunk at once, which adds a canonical timeline row. Tests on raw rows must allow for it.
- A new `StreamLayoutItem` field must be added to `areLayoutItemsEquivalent`, or rows stop being shared and re-render on every delta.
- Sum the length of every `assistant-message` element when you measure streaming. The last element changes identity during a turn.

## In the fork

### Chats that are not on screen

Rows of a chat that is not on screen wait up to five seconds for each other. Every commit runs every selector in the app, whichever chat it is for, so a commit per frame for a chat nobody sees costs as much as one for the open chat. The owner in `viewed-timeline-sync.ts` commits the waiting rows in the layout effect that shows the chat and when the app comes back, so the first frame has the newest words. A chat in a hidden window counts as not on screen. Code that reads or adds to a chat's messages without showing it calls `flushStreamAgent` first.

### Text that is being written

- The reveal moves on the indicators' step grid ([running-indicators.md](running-indicators.md)), thirty times a second, from a timer. Each step costs a React commit, layout, paint and a drawn window; the ring beside the chat already draws the window on that grid, so the text shares its frames. Do not reveal from `requestAnimationFrame`: React commits after the callback, so every step draws the window twice. Behind another Mac app a step comes five times a second and shows every word there is; coming back shows the rest at once.
- Text that arrives does not render the chat: nothing on the screen changes until the next step. While a turn runs, `live-head.ts` keeps back rows whose only news is more text in the last reply, and that reply's row reads its goal from the store. The rows catch up once a second for whoever reads the text from them, such as find in chat, and at once when anything else changes or the turn ends.
- Following the bottom asks for no frame. On web a change scrolls in the observer that reports it, before paint, and whatever moves the bottom again reports again. A second look in the next frame drew the window once more for every change.
- A stream write reaches only the readers of stream content. Thousands of `useSessionStore` selectors are mounted, and a running agent writes about 16 times a second. So `useSessionStore` skips a write that changes only `agentStreamTail`, `agentStreamHead` or `agentTimelineCursor`, and its type leaves those fields out; read them through `useSessionStreamStore`, which hears every write. `getState()` is whole and current on both.

### Show less

**Show less** is pressed at the end of the text, so `MessagePreview` passes `{ triggerEdge: "bottom" }` for it: the text shrinks above the trigger, and the rows below stay put.

### Finished turns

With "Collapse turns" on, a turn that ends folds under its summary line only while the list follows the end. A turn that ends while you are scrolled up stays open, since folding it would take the text under your eyes away, and folds when you return to the end (`packages/app/src/agent-stream/turn-collapse/disclosure.ts`). The test is the follow state, not the distance to the end: a list 40 px short of the end is still being read.

Each stretch of work folds under its own summary line, which counts the replies it folded beside the commands. A turn without work does not fold.

An answer the agent had finished before it went on by itself, as OMP does on its to-do reminder, stays visible whatever its length. The daemon marks the place with a `turn_continued` row after that answer; the row folds with the work after it, never counts as work, and has no place of its own when no work follows. Every other earlier reply stays or folds by its length and shape (`selectKeptReplySpans` in `turn-collapse/model.ts`).

### Inputs that mount focused

On Android an input with `autoFocus` takes focus when it attaches to the window, and Fabric attaches a new view before it applies the view's layout. React Native then reveals an empty rect at the top of the input's parent, which threw the timeline up to a screen away and dropped the end pin: a Run card's password box mounts focused, and mounts again after every Send. `PaseoScrollView` skips the focus scroll for a view that is not laid out yet. The input still reveals itself once laid out, when the focused text view brings its cursor on screen with its real rect.
