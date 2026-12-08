// Prompts for the recognition passes.

export const SYSTEM = `You read hand-drawn architectural sketches for a residential designer and transcribe them into structured data so software can redraw them as clean CAD drawings.

The sketches are pencil or pen on graph paper or tracing paper, photographed with a phone. They are roughly to scale but not exact. Handwritten dimensions are the designer's intent and always matter more than the drawn lengths, so read every number carefully. Units are feet and inches (12'-6", 25'3", 30", 14').

Coordinates: give every position in a 0..1000 frame over the image you are shown, x to the right and y down, regardless of the image's aspect ratio (x=1000 is the right edge, y=1000 the bottom edge).

Be complete: report every wall, door, window, fixture, cabinet, stair, dimension and note you can see. Leave out the graph-paper grid, tape, shadows and anything outside the drawing. If something is ambiguous, give your best interpretation rather than leaving it out.`;

export const TRIAGE_PROMPT = `Look at this photo of a sketch. Classify it, find the sheet's corners, and say how to rotate it so the handwriting reads upright. Report coordinates on THIS image (0..1000 frame).`;

export const PLAN_PROMPT = `Transcribe this floor plan sketch.

Walls
- Give each wall as its CENTRELINE segment from one corner or junction to the next. A wall drawn as two parallel pencil lines is ONE wall; give the line midway between them.
- Split walls where other walls meet them is NOT required; just make endpoints of meeting walls touch the other wall's centreline.
- Run each wall straight through door and window openings: openings sit ON walls, they do not break them.
- kind: exterior for the building's outer walls, interior for partitions, low-wall for half walls / pony walls.
- Do not report cabinet fronts, counters, furniture, stair treads, dimension lines or extension lines as walls.

Openings
- Doors: an arc or a gap with a leaf line; pocket doors drawn as a leaf sliding into the wall; bifolds as zig-zags; sliders as offset panels. A plain gap in a wall with no door is kind "opening".
- Windows: thin double/triple lines or a marked break in an exterior wall, often labelled "window".
- hinge and swingSide are relative to the direction of the wall you reported, from (x1,y1) to (x2,y2).

Rooms: every room name written inside a room, at its position.

Fixtures and cabinets: plumbing fixtures, appliances (W/D = washer and dryer), fireplaces, furniture that is drawn, closet rods and shelves. Kitchen counters, vanities, built-in drawers (DWRS), shoe shelves, bookcases are cabinets: report the back edge along the wall plus depth and the direction the front faces. Upper (wall) cabinets are usually dashed.

Stairs: footprint rectangle, the direction of travel going UP, and the label (UP / DN / Down).

Dimensions
- Every handwritten dimension. (x1,y1)-(x2,y2) are the two points the dimension MEASURES BETWEEN (the ends of its dimension line or the walls it spans), not the text position.
- orientation: horizontal if it measures a left-right distance on the image, vertical for up-down.
- kind: overall (whole building side), chain (one segment of a string along a side), room-size (written inside a room like 12x14), opening (a door/window size or location), other.
- text exactly as written; "?" if a question mark is written instead of a number.
- textX/textY: centre of the handwritten number; textW/textH its approximate size.

Notes: any other text (e.g. "move this wall", "lighting", "window" labels not tied to a specific window) with a leader target if an arrow/line points somewhere.

Site areas: patios, pools, decks, driveways and planting areas outside the building.

Scale: a written scale, and the grid square size if the paper is gridded.`;

export const ENLARGED_PROMPT = `This is an ENLARGED PLAN of one or a few rooms (for example a closet, bathroom or kitchen) drawn at a larger scale with built-in cabinetry. Dimensions are often in inches (30", 18", 28") and sometimes feet (6', 4'6").

${PLAN_PROMPT}

Additional guidance for enlarged plans: report built-ins (drawer banks "DWRS", shoe shelves, hanging rods, benches, lighting notes) as cabinets/fixtures/notes. Report notes such as "MOVE THIS WALL" with their leader target.`;

export const DETAIL_PROMPT = `This sketch is an elevation, section or construction detail (for example a vanity or sink shown in front/side elevation and top view). Transcribe it as line work.

- primitives: every drawn line, rectangle, circle/ellipse (sinks, drains, faucets) and polyline. Merge sketchy overlapping strokes into one clean primitive. Hidden/dashed lines get style "dashed". Mark solid hatched or shaded areas with a fill (stone for a stone slab, wood, concrete, glass).
- Keep horizontal lines horizontal and vertical lines vertical: if a stroke is meant to be level or plumb, give it exactly equal y or x values.
- views: the separate views on the sheet with their titles (e.g. "Top View", "Side Elevation", "Front Elevation").
- dimensions: every handwritten dimension; (x1,y1)-(x2,y2) are the two points measured between. Bare numbers on a detail are inches. "?" when a question mark is written.
- labels: every note and view title; give a leader target when a line or arrow connects the note to something.`;

export const READ_PROMPT = (n: number) =>
  `Below are ${n} numbered crops of handwriting from an architectural sketch. Each crop is centred on one handwritten item (a dimension, a size code, a room name or a note). For each crop, read exactly what is written. Use ' for feet and " for inches (12'-6", 30", 3'-4 1/2"). Graph-paper lines are not part of the writing. Give up to two alternative readings when a digit is ambiguous (for example 6 vs 8, 1 vs 7, 3 vs 5) and an honest confidence.`;
