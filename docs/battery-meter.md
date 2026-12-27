# Battery meter

What the desktop app costs in processor time while nobody asks anything of it: real Electron, a real daemon, made-up chats. `packages/desktop/e2e/battery-meter.spec.ts` holds the cases. Use it for a change that claims to save battery, and for one that adds something that runs by itself.

## Run it on GitHub

Push a commit to a branch `meter/<name>` with `Meter-Base: <sha>` as a trailer in its message. `.github/workflows/fork-battery-meter.yml` builds both commits and measures them on one machine in one run, on a Mac and on Linux, three launches each, in alternating order. The base must hold the meter too.

The run's summary has the tables. The artifacts `report-*` hold `report.json` and, for each case and build, a CPU profile, a trace and the list of animations that were playing. The artifacts `app-*` hold the source maps for the profile.

It takes about an hour once a Mac is free.

## Run it on your machine

Build a web export with `PASEO_WEB_PLATFORM=electron npx expo export --platform web --source-maps` in `packages/app` and the main process with `npm run build:main --workspace=@getpaseo/desktop`. Then, from `packages/desktop`:

```bash
PASEO_BATTERY_METER=1 \
E2E_WEB_DIST_DIR=../app/dist \
PASEO_BATTERY_BUILDS='[{"name":"now","web":"<absolute path>/packages/app/dist","main":"<absolute path>/packages/desktop/dist/main.js"}]' \
npx playwright test --config=playwright.config.ts --project=desktop --retries=0 battery-meter
```

Do nothing else on that machine meanwhile. The spec's header lists the settings.

## Memory growth

A commit with the trailer `Meter-Soak: 10` measures memory instead, for one build: ten minutes with an agent writing in the open chat, then ten of going from chat to chat. The table has a row a minute, each read after a garbage collection. Three heap snapshots are in the artifacts; open the first and the last in Chrome's DevTools and compare them to see what stayed. Machine code grows by some 10 MB while the page warms up; that is no leak.

## Read the numbers

- **Processor seconds per minute** is the number to compare: 60 is one core fully busy. It counts every process of the app, the daemon and, on a Mac, the window server's work for the window.
- Compare within one run only. GitHub's machines differ from run to run by more than most fixes save.
- A shared machine also changes its speed within a run, by up to 1.7 times between two launches, for every process alike. The meter times one small fixed job all through each case and corrects for it. The table of single launches shows the correction and what noise is left.
- Look at a case your change cannot touch, and at the daemon's column, before you believe a difference.
- "styles/s" counts frames and layouts, so no machine speed is in it.
- Linux runners draw without a graphics chip, so their GPU column is far too high. The Mac's column is real.
- "Going back to a chat" times the switch to a workspace that is still mounted. A saving that makes it more than 50 ms slower is not a saving.

## What it took to measure at all

- The spec talks to Electron through DevTools itself. Playwright turns focus emulation on, and with it a hidden window still counts as visible to the page.
- React DevTools costs more than most cases, so the meter starts the app with `PASEO_REACT_DEVTOOLS=0`.
- GitHub's Macs ask for reduced motion, which stops the running indicators. The meter overrides that in the page.
- An app that has just started works on for most of a minute. The first case waits for the end of it.
- The profile and the trace are recorded after the timed window.
