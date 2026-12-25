// The Ten Bells: one room, 12 m by 11 m, seen from inside. The street windows and
// the door are on the south wall, the bar runs down the east side with the back
// bar shelves behind it, the hearth is at the west end of the north wall. Two iron
// posts stand in the floor, with six tables and their chairs around them.
//
// Positions are in the sidecar's axes (Blender, Z up), in metres, read off the
// model with the lab page and its obstacle plan (shoot-home.mjs --explore --plan).
//
// This route is a map, not a line: "links" says which nodes have clear floor
// between them, and a move takes the shortest way along the links. Entries with a
// "name" are waypoints. Every move between two stops is checked against the set's
// geometry by shoot-home.mjs --route.
//
// A stop's "anchor" is the thing in the room its mark sits on.
const look = (position, degrees, pitch = 0) => {
  const yaw = (degrees * Math.PI) / 180;
  return [position[0] + Math.sin(yaw) * 5, position[1] + Math.cos(yaw) * 5, position[2] + Math.tan((pitch * Math.PI) / 180) * 5];
};
const AT_THE_DOOR = [-2.8, -4.6, 1.65];

export const ten_bells = {
  loop: false,
  seconds: [2, 4],
  ease: 'gentle',
  level: true,
  stops: [
    // Just inside the street door, looking across the whole room: hearth on the left, bar on the right.
    { id: 'open', label: 'At the door', position: AT_THE_DOOR, lookAt: look(AT_THE_DOOR, 31, -2), fov: 68 },
    // Standing at the bar, square on to the shelves under the "Fine Ales & Stout" board.
    { id: 'scenes', label: 'The back bar', position: [1.0, -1.8, 1.6], lookAt: [5.6, -1.8, 1.85], anchor: [5.2, -1.9, 2.72] },
    // A long look past the end of the counter at the boxing bill pasted on the far wall.
    { id: 'esc', label: 'The boxing bill', position: [1.9, 2.2, 1.65], lookAt: [5.98, 2.65, 2.0], fov: 28, anchor: [5.98, 2.65, 2.46] }, // on the wall above the sheet, so the mark's tag does not cover its headline
    // Over the card table by the fire: two hands and four cards on the table, all backs up, and the pack.
    { id: 'games', label: 'The card table', position: [-2.6, 1.2, 1.55], lookAt: [-4.2, 2.4, 0.75], anchor: [-4.55, 2.66, 0.82] }, // the table's far rim, so the tag does not lie across the cards
    // Close on the beer pumps at the counter.
    { id: 'tools', label: 'The beer pumps', position: [1.65, -0.9, 1.55], lookAt: [2.85, -0.5, 1.3], anchor: [2.85, -0.5, 1.3] },
    // In front of the fire.
    { id: 'work', label: 'The hearth', position: [-2.9, 3.0, 1.5], lookAt: [-3.6, 5.05, 1.0], anchor: [-3.6, 5.0, 1.45] },
    // Waypoints: the foot of the west aisle, and the gap between the south post and the middle table.
    { name: 'aisle', position: [-2.4, -2.5, 1.65] },
    { name: 'middle', position: [-0.9, -0.75, 1.6] },
  ],
  links: [
    ['open', 'aisle'], ['aisle', 'games'], ['aisle', 'scenes'],
    ['games', 'work'], ['games', 'middle'], ['middle', 'scenes'], ['middle', 'tools'],
    ['scenes', 'tools'], ['tools', 'esc'], ['games', 'esc'],
  ],
};
