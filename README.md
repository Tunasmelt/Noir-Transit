# NOIR — Transit · Next.js

A working Next.js App Router / React application for the existing first-person Three.js horror game. The scene mounts directly in React, with no iframe or external HTML game page.

## Requirements

Node.js **20.9 or newer** and npm. A desktop browser with WebGL/hardware acceleration, keyboard and mouse. No API keys or backend accounts are required.

## Run locally

From the extracted `noir-transit-app` directory:

```sh
npm ci
npm run dev
```

Open **http://localhost:3000**.

## Production

```sh
npm run build
npm start
```

Open **http://localhost:3000**. Deploy as a Next.js application on Vercel or a Node.js host. This package uses normal Next.js production serving, not `output: export`.

If a restricted container cannot inspect network interfaces, bind explicitly:

```sh
npm start -- --hostname 127.0.0.1
```

## Controls

WASD: move · Mouse: look · E: interact/close note · F: flashlight · Shift: run · Tab: journal · Esc: pause/save. Click the scene to capture the mouse. Touch movement is not implemented.

## Project structure

```text
app/
  layout.js             Metadata and global styles
  page.js               App Router entry
  globals.css           Original game styling + boot/error states
  game/NoirGame.jsx      React mount boundary and loading/error UI
src/game/
  createGame.js         Three.js engine with per-mount resource ownership
  markup.js             Existing DOM game UI, owned by the engine
public/favicon.png
tests/progression.cjs  Engine progression and lifecycle regression tests
package.json
package-lock.json
next.config.mjs
```

React owns the host component and startup status. The engine owns the canvas and legacy HUD descendants within its ref. The existing imperative engine has been turned into an imported JavaScript module rather than rewritten wholesale into React state. This preserves the puzzles and the scene while giving it a real, repeatable component lifecycle.

On unmount the engine cancels scheduled work, removes listeners, closes audio and database connections, exits pointer lock and disposes graphics resources. React Strict Mode is enabled. Lazy imports keep browser-only initialization out of server rendering. Boot failures show a retry screen.

## Saves

Three manual slots and an autosave use browser IndexedDB. Saves remain local to the same browser and origin; changing from a local HTML file to localhost or a hosted domain does not automatically transfer them. No server persistence is claimed.

## Audio

Dialogue, effects, and ambience are served from `public/audio`. Eileen’s phone dialogue is filtered in the browser. The phone ring, footsteps, music-box pitches, and proximity-driven chase growl are synthesized in real time. The pause menu’s volume control applies to all audio.

## Tests

```sh
npm test
```

Runs regression checks against the actual engine, including audio asset coverage, scripted dialogue timing, both ending paths, puzzle rewards, the chase restart, save reconstruction, teardown/remount, and interaction reachability. The suite substitutes the GPU renderer, audio, and browser storage.

See `MIGRATION.md` for verification and `AUDIT.md` for the earlier gameplay audit and remaining game-design limitations.

## Visual revision

See `VISUAL-FIXES.md` and `docs/visual-review.html` for model, lighting, weather and UI changes with browser evidence. Display controls are available in the Escape menu.

## Latest makeover (22 September)

Original retro effects are restored by default. See `MAKEOVER.md` and `docs/makeover-review.html` for stair/door fixes, the lobby and metro rebuild, and current screenshots.
