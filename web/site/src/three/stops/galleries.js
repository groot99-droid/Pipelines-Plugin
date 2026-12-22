// The galleries: one long hall, 12 m wide and 26 m long, running south to north.
// Doors: west and east at the middle of the long walls, south at the end wall.
// The skeleton stands on a platform at the north end. Framed pictures hang in
// groups along both long walls.
//
// Positions are in the sidecar's axes (Blender, Z up), in metres, read off the
// model with the lab page (plan view, and Alt and click). Entries without an id
// are waypoints: they keep the camera clear of the benches on the centre line,
// the plinths along the walls and the cleaning cart near the east door.
export const galleries = {
  loop: true,
  stops: [
    { id: 'hall', label: 'The hall', position: [0, -3.4, 1.65], lookAt: [0, 16, 1.9] },
    { position: [-1.7, 0.4, 1.65] },
    { id: 'wall-west', label: 'West wall', position: [-1.9, 4.0, 1.62], lookAt: [-6.1, 4.0, 1.78] },
    { position: [-2.1, 7.4, 1.65] },
    { id: 'door-west', label: 'West door', position: [-2.2, 10.0, 1.65], lookAt: [-6.1, 10.0, 1.75] },
    { position: [-1.9, 11.9, 1.65] },
    { id: 'skeleton', label: 'The skeleton', position: [0, 12.3, 1.65], lookAt: [0.2, 17.6, 2.0] },
    { position: [2.4, 12.0, 1.65] },
    { id: 'door-east', label: 'East door', position: [3.0, 9.9, 1.65], lookAt: [6.1, 10.0, 1.9], fov: 70 },
    { position: [2.6, 7.4, 1.65] },
    { id: 'wall-east', label: 'East wall', position: [1.9, 4.2, 1.62], lookAt: [6.1, 4.2, 1.78] },
    { position: [1.5, 0.4, 1.65] },
    { id: 'door-south', label: 'South door', position: [0, -1.6, 1.65], lookAt: [0, -6.1, 1.75] },
  ],
};
