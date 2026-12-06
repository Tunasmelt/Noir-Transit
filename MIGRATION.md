# Next.js migration

## What changed

- Real Next.js App Router application with a React client game host.
- Removed the iframe shell, standalone HTML and duplicate public engine files.
- Imported Three.js through npm, pinned to 0.128.0 to preserve the engine's API and materials.
- Pinned Next.js 16.3.5 and React / React DOM 19.2.8; included the generated dependency lockfile.
- Moved game UI markup and styles into source modules and application CSS.
- Converted the imperative script into `createGame(root, THREE)`, returning an idempotent cleanup function.
- Added resource ownership for animation frames, timers, events, WebGL, audio and IndexedDB connections.
- Removed inline event-handler dependencies on global functions.
- Added loading/error/retry UI and handled rejected pointer-lock requests.
- Enabled React Strict Mode and configured an explicit Turbopack project root.
- Removed a duplicate `mkSconce` declaration which classic scripts accepted but the ES-module build rejected.
- Preserved the preceding story/puzzle/save-state fixes.

## Verification

- Dependency installation completed.
- Next.js production build passed.
- Nineteen engine progression and lifecycle checks passed.
- Production server starts when bound explicitly to 127.0.0.1 in this restricted container.
- Actual Chromium smoke tests passed in both production and development mode with Strict Mode enabled: game boots, renders one canvas and no iframe, starts the station scene, opens pause and journal, and reloads successfully.
- No page JavaScript errors were captured in either browser run.
- Landing and station screenshots were inspected at 1280×720. Browser testing used local Playwright/Chromium because the remote browser cannot access this workspace.
- This browser smoke check covers startup and menus, not a full normal-input playthrough of the story.

The existing game remains keyboard/mouse focused. This migration does not claim a complete art overhaul or a full normal-input playthrough of every level. `AUDIT.md` records the earlier game repair review; its packaging and browser-testing notes are historical and superseded by this migration report and README.
