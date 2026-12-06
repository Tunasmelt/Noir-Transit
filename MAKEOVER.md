# NOIR makeover — 22 September 2026

This revision supersedes the rendering defaults described in VISUAL-FIXES.md.

## Original camera and effects restored
The default is again 240-pixel internal height, 11-level posterization, the original Bayer dithering, strong scanlines, vignette, darker blue ambient/hemisphere lighting and dread distortion. The original 72-degree first-person camera, mouse sensitivity and head bob remain. Widescreen aspect correction and the fix for pointer-lock camera jumps remain intact. Escape → Display offers optional sharper rendering, brightness and a dither toggle; the original treatment is selected on startup.

## Staircases and doors
Station steps, roof steps, porch and street subway entrance now use tread heights that match their walking surface. The porch has solid risers rather than floating slabs; its door now meets the porch floor. Station rails slope with the ascent. The roof stair ceiling is raised with extended walls and a closed lintel. Normal keyboard movement was exercised up the station and roof flights in the browser.

Door leaves were rebuilt with panels, plates, kick plates and lever handles on both sides, plus hinge barrels. Existing hinge origins, animations and puzzle locks remain. The 8004 journal page now follows the sliding door and restores to the correct position when loading a save.

## Architectural makeover
Haldane lobby: stained plaster, actual timber wainscoting with brass trim, inset stone floor, patterned runner, ceiling coffers, cage pendant, porter grille and resident wayfinding. Existing elevator/front/back-door story gates remain.

Both station scenes: structural ribs, tiled dado, cable runs, platform tactile strips, track sleepers, steel rails, route maps and enamel signs. Train cars gain roof seams, underframes, wheel assemblies and window trim. The previous detailed furniture, puzzle props, rooftop dressing, weather and photograph remain throughout the game, now viewed with the restored aesthetic.

## Validation
23 engine checks pass: the original 19 progression/lifecycle checks plus station, roof and porch tread checks and double-sided door plates. Production build passes. Browser captures cover the rebuilt lobby, station scenes, staircases, porch, roof door and apartment with the original effects active; no JavaScript page errors were reported. See docs/makeover-review.html.

Inspection uses debug positioning plus keyboard stair traversal. This is not a complete uninterrupted playthrough or a hardware performance benchmark. Gameplay remains desktop keyboard/mouse. The lobby's boarded staircase is intentionally closed: the story uses the elevator to reach floors 8 and 21.
