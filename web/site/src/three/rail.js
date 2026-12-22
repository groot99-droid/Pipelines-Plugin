// The rail camera: the visitor does not walk. The camera travels a fixed route
// between named stops, and passes through unnamed waypoints on the way so it
// never cuts a corner through a wall.
//
// A route is an ordered list. An entry with an "id" is a stop; one without is a
// waypoint. Positions are in the sidecar's axes (Blender, Z up), the same numbers
// the sidecar's own camera positions use:
//
//   { id: 'door-north', label: 'North door', position: [0, 12.6, 1.65], lookAt: [0, 19, 1.6] }
//   { id: 'entrance',   label: 'Entrance',   position: [4.6, 10, 1.65], yaw: -1.5708, pitch: 0 }
//   { position: [2, 11, 1.65] }                      // waypoint
import * as THREE from 'three';
import { toThree } from './loadSet.js';

const UP = new THREE.Vector3(0, 1, 0);
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const smooth = (a, b, t) => { const x = Math.min(1, Math.max(0, (t - a) / (b - a))); return x * x * (3 - 2 * x); };

/** Stops made from a sidecar's camera positions. */
export function stopsFromSidecar(info) {
  return (info.spawns || []).map((s, i) => ({
    id: s.name || `view-${i + 1}`,
    label: String(s.name || `View ${i + 1}`).replace(/^(CAM|RF_Cam)_/, '').replace(/^[A-Z0-9]+_(?=[A-Z])/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' '),
    position: s.position,
    yaw: s.yaw,
  }));
}

function orientation(node, position) {
  const q = new THREE.Quaternion();
  if (node.lookAt) {
    const m = new THREE.Matrix4().lookAt(position, toThree(node.lookAt), UP);
    q.setFromRotationMatrix(m);
  } else {
    q.setFromEuler(new THREE.Euler(node.pitch || 0, -(node.yaw || 0), 0, 'YXZ'));
  }
  return q;
}

/**
 * @param {THREE.PerspectiveCamera} camera
 * @param {Array<object>} route
 * @param {{ reducedMotion?: boolean, loop?: boolean, speed?: number, onStop?: Function, onMove?: Function }} [options]
 *   loop: the route closes on itself, so the last stop is next to the first
 */
export function createRail(camera, route, options = {}) {
  const speed = options.speed || 2.4; // metres a second at the middle of a move
  let reduced = !!options.reducedMotion;
  const loop = !!options.loop;
  const nodes = route.map((n) => {
    const position = toThree(n.position);
    return { ...n, at: position, facing: n.id ? orientation(n, position) : null };
  });
  const baseFov = camera.fov;
  const stops = nodes.map((n, index) => ({ n, index })).filter((e) => e.n.id).map((e, order) => ({ ...e, order }));
  if (!stops.length) throw new Error('A rail needs at least one stop.');

  let current = stops[0]; // the stop we are at, or last left
  let move = null;
  const tangent = new THREE.Vector3();
  const qTangent = new THREE.Quaternion();
  const mLook = new THREE.Matrix4();
  const origin = new THREE.Vector3();

  function place(stop) {
    camera.position.copy(stop.n.at);
    camera.quaternion.copy(stop.n.facing);
    const fov = stop.n.fov || baseFov;
    if (camera.fov !== fov) { camera.fov = fov; camera.updateProjectionMatrix(); }
  }
  function arrived(stop) {
    current = stop;
    move = null;
    options.onStop?.(describe(stop));
  }
  const describe = (stop) => ({ id: stop.n.id, label: stop.n.label || stop.n.id, index: stop.order, count: stops.length });
  const find = (id) => (typeof id === 'number' ? stops[((id % stops.length) + stops.length) % stops.length] : stops.find((s) => s.n.id === id));

  /** Travel to a stop. Returns false when there is no such stop. */
  function goTo(id, { immediate = false } = {}) {
    const target = find(id);
    if (!target) return false;
    if (immediate || reduced) { // a cut, not a move
      place(target);
      arrived(target);
      return true;
    }
    if (!move && target === current) { place(target); options.onStop?.(describe(target)); return true; }
    // The path: from where the camera is now, through every node between, to the target.
    // On a looped route the shorter way round is taken.
    const N = nodes.length;
    const from = move ? move.nearest() : current.index;
    let step = target.index >= from ? 1 : -1;
    if (loop) { const ahead = (target.index - from + N) % N; step = ahead <= N - ahead ? 1 : -1; }
    const path = move ? [from] : [];
    for (let k = from; k !== target.index;) { k = (k + step + N) % N; path.push(k); }
    const points = [camera.position.clone(), ...path.map((k) => nodes[k].at)];
    if (points.length < 2) points.push(target.n.at);
    const clean = points.filter((p, i) => i === 0 || p.distanceToSquared(points[i - 1]) > 1e-6);
    if (clean.length < 2) { place(target); arrived(target); return true; }
    const curve = new THREE.CatmullRomCurve3(clean, false, 'centripetal');
    const length = curve.getLength();
    const duration = Math.min(7, Math.max(1.4, (length / speed) * 1.5));
    const startQ = camera.quaternion.clone();
    const startFov = camera.fov;
    const travel = clean.length > 2 || length > 6; // long enough to look where we are going
    move = {
      t: 0, duration, target, curve, startQ, startFov, travel,
      nearest() { // the route node closest to the camera, among those on this path
        let best = target.index, d = Infinity;
        for (const k of path) {
          const dd = nodes[k].at.distanceToSquared(camera.position);
          if (dd < d) { d = dd; best = k; }
        }
        return best;
      },
    };
    options.onMove?.(describe(target));
    return true;
  }

  /** Advance the move. Returns true while the camera is travelling. */
  function update(dt) {
    if (!move) return false;
    move.t = Math.min(1, move.t + dt / move.duration);
    const k = ease(move.t);
    move.curve.getPointAt(k, camera.position);
    const end = move.target.n.facing;
    if (move.travel) {
      move.curve.getTangentAt(Math.min(0.999, Math.max(0.001, k)), tangent);
      tangent.y = 0;
      if (tangent.lengthSq() > 1e-6) {
        mLook.lookAt(origin, tangent.normalize(), UP);
        qTangent.setFromRotationMatrix(mLook);
        camera.quaternion.copy(move.startQ).slerp(qTangent, smooth(0, 0.3, move.t)).slerp(end, smooth(0.55, 1, move.t));
      } else camera.quaternion.copy(move.startQ).slerp(end, k);
    } else camera.quaternion.copy(move.startQ).slerp(end, k);
    const fov = move.target.n.fov || baseFov;
    if (fov !== move.startFov) { camera.fov = move.startFov + (fov - move.startFov) * k; camera.updateProjectionMatrix(); }
    if (move.t >= 1) { const t = move.target; place(t); arrived(t); }
    return true;
  }

  return {
    goTo,
    update,
    next: () => goTo((move ? move.target.order : current.order) + 1),
    previous: () => goTo((move ? move.target.order : current.order) - 1),
    get moving() { return !!move; },
    get current() { return describe(move ? move.target : current); },
    get stops() { return stops.map(describe); },
    set reducedMotion(v) { reduced = !!v; },
    get reducedMotion() { return reduced; },
  };
}
