# NOIR — Transit: story and implementation audit

## Overall assessment

The uploaded archive was already a full imperative Three.js browser game inside a Next.js shell, not merely a short apartment demo. Eleven zones, the telephone puzzle, restock search, rooftop valves/chimes, photograph, safe, metro and two endings existed. Code comments and README claims still described an older vertical slice.

There is enough variety in the proposed loop to support an exploration horror game. The main design risk is that challenge becomes searching for tiny hotspots and repeating long walks, rather than interpreting clues. Several puzzle failure messages disclosed full solutions. Mood is well supported in code by grime, low-resolution textures, restricted color, procedural sound, rain and contrasting interiors. Aesthetic success, scene composition and movement feel have NOT been established by a visual playthrough here.

## High-impact findings and implemented repairs

| Original issue | Effect | Repair |
|---|---|---|
| All 24 crate colliders existed before crates appeared | Invisible obstacles in the generator room | Collider sets switch with the room transformation |
| Hidden ancestor groups were ignored by interaction selection | Invisible objects could participate in raycasts | Check visibility through the ancestor chain |
| Crate count incremented only for empty boxes | “Six tries” actually meant six wrong guesses | Every newly opened box counts; explicit remaining budget |
| Crate opening state was not saved | A load changed the search attempt | Persist all opened lids and the attempt count |
| Third-piece pickup never set its completion flag | Rooftop sequence could restart | Set persistent collection and music-completion flags |
| Consumed fragments treated as uncollected on load | Earlier fragments could reappear after key assembly | Derive visibility from both inventory and completed story state |
| Save restoration applied many states in one direction only | Loading an earlier save left later props active | Reconstruct doors, boxes, water, photograph, frame, safe, chimes and train both ways |
| Pending story timers survived loading | An old timeline could modify a newly loaded game | Cancel pending callbacks before applying a save |
| Save before answering phone restored silence | Apartment exit could remain locked | Restore the ringing phone in pre-answer apartment saves |
| Boarding flag loaded without the boarding door | Metro save could lose its usable exit | Restore arrived train and boarding interaction together |
| Fixed 4:3 projection stretched over widescreen | Distorted geometry | Update camera aspect and low-resolution target together |
| Inventory rendered only six items | Acquired items could disappear from HUD | Render and wrap all inventory items |
| Frame completion required choosing a particular dialogue option | Returning home directly did not finish the intended route | Third piece + photograph enables the frame |
| Note 8004 was a runtime object outside normal reconstruction | Incomplete restoration and story mismatch | Stable floor-owned note; door slides open slightly |

Additional repairs: prevent the same E press from immediately reopening a note, clear held keys on focus loss, freeze player movement during travel, pause core simulation/battery consumption under overlays, recover embedded collision positions, hide the debug button by default, and isolate engine startup from React effect cancellation.

## Puzzle and story alignment

- Eileen has been missing for **one year**. Earlier-month journal entries are retrospective.
- Apartment 8001 remains Thomas's home; 8007 is Eileen's former home. A line wrongly describing their move as “three floors” now says “down the corridor.”
- 8004 slides partly open and exposes a journal page on the door.
- The fridge clue now displays `10–34–56 w`; pages yield `976–345–615` in that order.
- The telephone drops fragment one and the old restock key. Ground-floor access follows collecting both.
- The generator leads into the existing hallway chase; returning changes the room and activates 24 searchable boxes.
- Six openings are available per attempt. Correctly recovered items survive a renewed attempt, avoiding a permanent soft lock. The next unopened box after exhausting six begins the new attempt. This recovery rule is an implementation choice because the story does not specify failure recovery.
- Symbols are visible on marked crate fronts and lids, with descriptive interaction prompts.
- Valves use `2 → 1 → 3`. Chimes use meter → wall → water → final high chime by the shared ledge. Error feedback points back to evidence instead of repeating the entire solution.
- A brass surround and local warm light improve chime/music-box identification without replacing the scene's dark palette.
- The photograph restores the frame, four fragments become a key, and the safe letter opens the metro route.
- The return-to-Eileen ending now contains a brief procedural train-car scene with changed views and passing window light, followed by credits. Its visual quality still needs browser review.
- The ledge ending remains non-graphic, with an explicit final choice and a return option. Neither ending adds a new explanation for Eileen's disappearance.

## Eight journal pages, separately tracked

Five ordinary Thomas journal pages:

1. 8004 — grief and the police search (existing text).
2. 8007 — private detective and desperation (existing text).
3. 8001 — the hours before dawn (new draft).
4. Restock generator wall — the last search (new draft).
5. Upper stair landing — other people's rooms (new draft).

Three hidden Thomas journal pages:

6. Marked crate — giving up (existing text).
7. Under music box — month twelve (existing text).
8. 8001, beside the bookshelf area — two old return tickets (new draft).

Eileen's fridge note, numbered pages, mechanical instructions and final letter are evidence/correspondence and do not inflate the eight-page journal count. New prose is a draft written to fill the user's specified eight-page structure, not previously supplied manuscript text. “w” is interpreted as Eileen's mark for her writing notebook; this was not defined in the manuscript.

## Verification

The actual engine was executed in a Node VM with its real Three.js geometry and real canvas texture generation. DOM, GPU renderer, browser storage and audio were substituted. Seventeen checks passed:

- World/box construction; camera aspect.
- No hidden pre-transformation crate blockers.
- 8004 journal collection.
- Incorrect versus correct telephone number and rewards.
- Restock collision-set replacement.
- Six openings, retry and preserved rewards.
- Mid-search save restoration.
- Dry tank rejection, wrong valve reset and correct pipe sequence.
- Incorrect/correct chime sequence and single third-fragment progression.
- Direct photograph/frame route and assembly.
- Safe letter, metro access and ending B completion.
- No fragment resurrection after consumption.
- Earlier save restoration and stale callback cancellation.
- Boarding save restoration.
- Exactly eight story pages.
- Ending A completion.

These are progression regression checks calling game actions directly. They do not establish that a player can navigate to every hotspot or that the UI, audio, WebGL output and browser IndexedDB function correctly in a real browser.

Visual playtesting was blocked: the available remote browser rejected the local URL, while a local Chromium download timed out. No screenshots or successful visual playthrough are claimed. JavaScript syntax validation passed. The Next.js dependency install/build was not run.

## Remaining review before release

- Play the entire route using normal movement, including stairs, tank reach, cupboard/safe access and all hotspots.
- Confirm landmark visibility and darkness on actual displays; inspect the added train scene.
- Check raycast occlusion: the engine still selects interactable meshes rather than using a comprehensive world-occlusion ray, so interactions through some scenery remain a risk.
- Check keyboard focus, pointer lock, browser saves and audio transitions in Chrome and Firefox.
- Evaluate pacing with a first-time player; automatic clues and traversal time need human feedback.
- Mobile touch controls, a comprehensive model replacement and voice acting are not included.
- Rendering context-loss handling, draw-call profiling and an accessibility/settings pass remain future work.

This is a substantial repair revision with limited prop/presentation changes, not a visually approved final release or a wholesale asset rebuild.
