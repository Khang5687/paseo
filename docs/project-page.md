# Project page

The project page is one long page per sidebar project: its manager, what the manager says is
left, what waits on you, the manager's subagents, open PRs and the project's briefs and decisions
files. Route: `/project?key=<project viewKey>` (`packages/app/src/project-page/screen.tsx`). The
key is the sidebar project's `viewKey`, which can be a JSON string, so it rides in the query.

## How you open it

- Tap or click the project's name in the sidebar header. The rest of the row still folds the
  project. On a phone a hold on the name opens the project menu, the same as a hold on the row.
- **Project page**, the first row of the project's header menu.
- **Project page**, the first row of the phone chip's hold menu.

All three call `useOpenProjectPage` (`packages/app/src/project-page/open.ts`), the one place to
change how the page opens.

## Where each part comes from

| Part             | Source                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Manager          | Live agents labelled `role=main` whose workspace belongs to the project on its host (or, with no workspace, whose folder is inside the project folder). Each one gets a row with its state in the words and dot of its sidebar row (`chatState`), newest activity first, so after a swap the new manager is on top. Idle or closed chats count; archived and hidden ones do not. None: "No manager" and Open chat on the newest chat in the project that is not a subagent. |
| Earlier managers | The host's archived `role=main` agents in the project folder (`fetchAgentHistory`, needs the `archivedAgentsFilter` feature). Tap opens the archived chat.                                                                                                                                                                                                                                                                                                                  |
| Now              | The manager's last reply with a `Goal:` line or a `Left to do` section, from the tail of its timeline. Parsed by `replyNow` in `packages/protocol/src/reply-sections.ts`, the same parser Save before archive uses. A command to run (its `C91:` line and its code block) is not an item: it is a to-do under Needs you. No model call, so it is never newer than the manager's last reply.                                                                                 |
| Needs you        | Needs you's chats and to-dos, filtered to the project's workspaces. Same cards; Send sends one chat's answers. A chat that only waits on commands is left out: each of its commands is a to-do with a Run below, so each thing shows and counts once (`projectWaiting`).                                                                                                                                                                                                    |
| Subagents        | Live agents whose parent labels name a manager, on any host. Running first.                                                                                                                                                                                                                                                                                                                                                                                                 |
| Open PRs         | `forge.search` on the manager's host, open change requests. No check state yet: the forge result has no checks field.                                                                                                                                                                                                                                                                                                                                                       |
| Files            | `.md` files in `<project>/.agents/briefs`, `<project>/.agents/decisions`, `~/git/agent-home/decisions` files named `<project>-…`, and each manager's `brief=<repo>:<path>` file. Newest first. Tap opens the file as a tab in the manager's workspace.                                                                                                                                                                                                                      |

`model.ts` holds the pure parts and `model.test.ts` pins them; `now.ts` and `now.test.ts` do the
same for Now.

## Gotchas

- A chat belongs to the project its workspace or folder is in, never to its `project=` label.
  Agents write that label by hand and inconsistently (one repo's chats carry four different
  values), and chats you start yourself have none.
- The PR list is whatever `gh pr list` returns in the project folder on that host. A clone whose
  `gh` default repo is the upstream lists upstream PRs: run `gh repo set-default <owner>/<repo>`
  in that folder.
- File paths outside the workspace open because the file tab reads absolute paths as they are.

## Check route

`packages/app/e2e/browser/project-page.spec.ts` runs steps 2, 3, 5 and the Open chat tap at phone
width with a seeded
manager, subagent and brief, by touch (`node scripts/fork-check.mjs --pr 373 --e2e --no-static`);
its `project-page.png` lands in `packages/app/test-results/`. By hand:

1. Start a dev daemon on a spare port and web Metro (see [development.md](development.md)).
2. Open the web app at 390×844. Open the sidebar, tap the project name in its header row.
3. You should see the header "<project> · project page" (a back arrow on phone width), then the
   manager card with Open chat, Now, Needs you, Running subagents, Open PRs and Files.
4. Tap Open chat: the manager's chat opens. Go back, tap a file: it opens as a file tab.
5. Hold the project row's name on a phone or right-click it on desktop: the menu's first row is
   Project page.
