# Visual revision — 19 September 2026

This revision keeps the deliberately low-resolution, grimy horror aesthetic. It improves the existing procedural models; it is not a photorealistic asset replacement.

## Rendering and controls
- Replaced the strong Bayer dot pattern with restrained grain and finer tonal steps. Default rendering height is 360 pixels; aspect ratio remains correct.
- Added live brightness, grain and 240/360/480 detail controls under Escape → Display.
- Replaced square rain particles with slanted line streaks, with near-camera exclusion, cloud cover and ground ripples.
- Rebalanced ambient and local lighting; added contact shadows, readable route signs and focal lights around story objects.
- PLAY starts directly. Journal stacks on narrow screens, has a close button and independent scrolling. Inventory uses dependable SVG icons.
- Pointer-lock reacquisition ignores the initial cursor-recentering burst to prevent camera jumps when closing menus.

## Models and scene staging
- Detailed rotary landlines: dial holes, handset, coiled cord and label.
- Generator: engine/frame, vents, gauge, fuel cap, exhaust and lever.
- Music box: lid, lining, brass inlay, drum, comb, crank and feet. Chimes and valve wheels now have distinct metal construction.
- Safe: casing, moving door, dial, handle, photo, letter and ring.
- Added furniture construction, door panels/hinges/handles, stove controls/oven, sink faucet/cabinet, fridge vents, crate hardware, radiator pipes, dumpster wheels and car lights/wipers.
- Improved the figure silhouette with clothing folds, hair and articulated arms.
- Added search papers to Thomas's apartment, building/exit signs, restock conduits, floor-21 under-door light, tank bands/rivets/pipework, and skyline roof equipment/colour variation.
- The photograph now depicts fictional Thomas and Eileen together on their rooftop. Texture generated with OpenAI image generation; included locally under public/assets. All other new model geometry was authored in Three.js; no remote model/API service is needed at runtime.

## Story and puzzle continuity
Thomas still lives in 8001; Eileen has been missing one year. Landing text and the 8007 moving-box dialogue reflect this. The photo is recognizable at the terrace door and in the memory route. The restock return faces the box search. Existing progression repairs remain intact: pages 10/34/56, 976345615, 24 boxes/six attempts, valves 2–1–3, four chimes, photo/frame fourth fragment, safe letter and metro ending. Eight journal pages remain distinct from evidence.

## Verification and limits
Production build and 19 engine regression checks pass, covering both endings, puzzle rewards, save reconstruction and React cleanup/remount. Browser screenshots cover all 11 zones, close-up puzzle props, desktop journal/pause, narrow-screen journal, and live display controls; captures report no JavaScript page errors. See docs/visual-review.html.

Scene inspection used debug teleports and synthetic camera positioning, not an uninterrupted normal-input playthrough. Debug teleports can leave an objective from a different story stage on screen. Software-rendered browser captures do not establish a hardware FPS target. Desktop keyboard/mouse gameplay remains required; responsive menus do not add touch movement. Display preferences currently apply for the session.
