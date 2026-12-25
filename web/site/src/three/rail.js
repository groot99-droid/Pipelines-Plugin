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
//
// A room is not a corridor, so a route may also be a small map: give "links", a
// list of pairs of names, and a move takes the shortest way along them. Waypoints
// then need a "name" to be linked by:
//
//   stops: [{ id: 'bar', ... }, { name: 'aisle', position: [...] }, { id: 'hearth', ... }]
//   links: [['bar', 'aisle'], ['aisle', 'hearth']]
import * as THREE from 'three';
import { toThree } from './loadSet.js';

const UP = new THREE.Vector3(0, 1, 0);
const EASES = {
  cubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  gentle: (t) => t * t * (3 - 2 * t), // the same slow start and end, with a lower top speed
};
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
 * @param {{ reducedMotion?: boolean, loop?: boolean, speed?: number, links?: Array<[string, string]>,
 *   seconds?: [number, number], ease?: 'cubic' | 'gentle', level?: boolean, onStop?: Function, onMove?: Function }} [options]
 *   loop: the route closes on itself, so the last stop is next to the first
 *   links: the route is a map (see above); a move takes the shortest way along the links
 *   seconds: the shortest and the longest a move may take; default 1.4 and 7
 *   level (with links): the camera turns by heading and tilt only, so the horizon never rolls
 */
export function createRail(camera, route, options = {}) {
  const speed = options.speed || 2.4; // metres a second at the middle of a move
  const [minSeconds, maxSeconds] = options.seconds || [1.4, 7];
  const ease = EASES[options.ease] || EASES.cubic;
  let reduced = !!options.reducedMotion;
  const loop = !!options.loop;
  const nodes = route.map((n) => {
    const position = toThree(n.position);
    return { ...n, at: position, facing: n.id ? orientation(n, position) : null };
  });
  // The map, when the route has one: for every node, its neighbours and the distance to each.
  const graph = options.links ? nodes.map(() => []) : null;
  if (graph) {
    const byName = new Map(nodes.map((n, i) => [n.id || n.name, i]));
    for (const [a, b] of options.links) {
      const i = byName.get(a), j = byName.get(b);
      if (i === undefined || j === undefined) throw new Error(`A link names a node the route does not have: ${a}, ${b}`);
      const d = nodes[i].at.distanceTo(nodes[j].at);
      graph[i].push([j, d]);
      graph[j].push([i, d]);
    }
  }
  /** The shortest way along the links: the nodes after "from", ending at "to", and its length. */
  function shortest(from, to) {
    const dist = nodes.map(() => Infinity);
    const back = nodes.map(() => -1);
    const open = new Set(nodes.keys());
    dist[from] = 0;
    while (open.size) {
      let k = -1;
      for (const i of open) if (k < 0 || dist[i] < dist[k]) k = i;
      if (k === to || dist[k] === Infinity) break;
      open.delete(k);
      for (const [j, d] of graph[k]) if (dist[k] + d < dist[j]) { dist[j] = dist[k] + d; back[j] = k; }
    }
    const path = [];
    for (let k = to; k !== from && k >= 0; k = back[k]) path.unshift(k);
    return { path, length: dist[to] };
  }
  /** The curve a move follows, from a point through the nodes of a path. Null when there is nowhere to go. */
  function curveThrough(start, path, startNode = -1) {
    const points = [start.clone(), ...path.map((k) => nodes[k].at)];
    const kept = [0];
    for (let i = 1; i < points.length; i++) if (points[i].distanceToSquared(points[kept[kept.length - 1]]) > 1e-6) kept.push(i);
    if (kept.length < 2) return null;
    const curve = new THREE.CatmullRomCurve3(kept.map((i) => points[i]), false, 'centripetal');
    curve.arcLengthDivisions = 400;
    const length = curve.getLength();
    const lengths = curve.getLengths();
    // How far along the curve each kept point lies, 0 to 1, and which node it is.
    const marks = kept.map((i, n) => ({ node: i === 0 ? startNode : path[i - 1], at: lengths[Math.round((n / (kept.length - 1)) * (lengths.length - 1))] / length }));
    return { curve, length, marks, duration: Math.min(maxSeconds, Math.max(minSeconds, (length / speed) * 1.5)), travel: kept.length > 2 || length > 6 };
  }
  const baseFov = camera.fov;
  const stops = nodes.map((n, index) => ({ n, index })).filter((e) => e.n.id).map((e, order) => ({ ...e, order }));
  if (!stops.length) throw new Error('A rail needs at least one stop.');

  // "level": see goByMap. Angles are those of a camera turned about the upright axis, then tilted.
  const level = !!options.level;
  const euler = new THREE.Euler();
  const angles = (q) => { euler.setFromQuaternion(q, 'YXZ'); return { yaw: euler.y, pitch: euler.x }; };
  const heading = (t) => Math.atan2(-t.x, -t.z);
  const turn = (a, b) => { let d = (b - a) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2; return d; };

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
    if (graph) return goByMap(target);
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
    const duration = Math.min(maxSeconds, Math.max(minSeconds, (length / speed) * 1.5));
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

  // A move on a map always starts at a node and follows one curve, so every curve the camera can
  // ever be on is one that can be checked beforehand: node to stop, at rest (see plan()).
  // A new choice in the middle of a move does not leave the curve. The camera runs on along it
  // to the next node, slowing to a halt there, and a fresh move starts from that node.
  function goByMap(target) {
    if (!move) return begin(current.index, target);
    if (!move.leg && move.target === target) return true; // already on the way there
    const u = move.u;
    const marks = move.marks;
    let i = 0;
    while (i < marks.length - 2 && marks[i + 1].at <= u) i++;
    const ahead = marks[i + 1];
    const metres = Math.max(0, ahead.at - u) * move.length;
    // Slowing from the present speed to nothing over that distance takes twice the distance over the speed.
    const seconds = Math.min(Math.max(0.7, metres / 1.6), Math.max(0.35, (2 * metres) / Math.max(move.speed, 0.01)));
    move.leg = { from: u, to: ahead.at, node: ahead.node, t: 0, seconds, q: camera.quaternion.clone(), fov: camera.fov };
    move.target = target;
    options.onMove?.(describe(target));
    return true;
  }
  function begin(node, target) {
    const made = curveThrough(nodes[node].at, shortest(node, target.index).path, node);
    if (!made) { move = null; place(target); arrived(target); return true; }
    move = { t: 0, u: 0, speed: 0, length: made.length, duration: made.duration, target, curve: made.curve, marks: made.marks, startQ: camera.quaternion.clone(), startFov: camera.fov, travel: made.travel };
    // Turn by heading and tilt, never by roll. Look along the way only when that asks for
    // no great swing at either end; otherwise turn straight from the first view to the last.
    const from = angles(move.startQ), to = angles(target.n.facing);
    const first = heading(made.curve.getTangentAt(0.02, tangent));
    const last = heading(made.curve.getTangentAt(0.98, tangent));
    move.level = { from, to, flat: level, along: level && made.travel && Math.abs(turn(from.yaw, first)) < 1.75 && Math.abs(turn(last, to.yaw)) < 1.75 };
    options.onMove?.({ ...describe(target), seconds: made.duration });
    return true;
  }
  /** The rest of a move cut short: on along its curve to the next node, then on from there. */
  function runLeg(dt) {
    const leg = move.leg;
    leg.t = Math.min(1, leg.t + dt / leg.seconds);
    const e = leg.t * (2 - leg.t);
    const u = leg.from + (leg.to - leg.from) * e;
    if (dt > 0) move.speed = ((u - move.u) * move.length) / dt;
    move.u = u;
    move.curve.getPointAt(Math.min(1, Math.max(0, move.u)), camera.position);
    const target = move.target;
    const last = leg.node === target.index; // the node ahead is where we now want to be
    if (last) {
      camera.quaternion.copy(leg.q).slerp(target.n.facing, smooth(0, 1, leg.t));
      const fov = target.n.fov || baseFov;
      if (fov !== leg.fov) { camera.fov = leg.fov + (fov - leg.fov) * e; camera.updateProjectionMatrix(); }
    }
    if (leg.t < 1) return true;
    if (last) { move = null; place(target); arrived(target); } else begin(leg.node, target);
    return true;
  }

  /**
   * The move between two stops at rest, without making it: points along it in the sidecar's
   * axes, its length and how long it takes. For checking a route against the set.
   */
  function plan(fromId, toId, step = 0.02) {
    // On a map a move can also start at a waypoint, by its name (see goByMap).
    const named = graph ? nodes.findIndex((n) => !n.id && n.name === fromId) : -1;
    const a = named >= 0 ? { index: named, n: nodes[named] } : find(fromId);
    const b = find(toId);
    if (!a || !b || a.index === b.index) return null;
    let path;
    if (graph) path = shortest(a.index, b.index).path;
    else {
      const N = nodes.length;
      let dir = b.index >= a.index ? 1 : -1;
      if (loop) { const ahead = (b.index - a.index + N) % N; dir = ahead <= N - ahead ? 1 : -1; }
      path = [];
      for (let k = a.index; k !== b.index;) { k = (k + dir + N) % N; path.push(k); }
    }
    const made = curveThrough(a.n.at, path);
    if (!made) return null;
    const n = Math.max(2, Math.ceil(made.length / step));
    const p = new THREE.Vector3();
    const points = [];
    for (let i = 0; i <= n; i++) { made.curve.getPointAt(i / n, p); points.push([p.x, -p.z, p.y]); }
    return { from: a.n.id || a.n.name, to: b.n.id, via: path.map((k) => nodes[k].id || nodes[k].name || k), length: made.length, seconds: made.duration, points };
  }

  /** Advance the move. Returns true while the camera is travelling. */
  function update(dt) {
    if (!move) return false;
    if (move.leg) return runLeg(dt);
    move.t = Math.min(1, move.t + dt / move.duration);
    const k = ease(move.t);
    if (move.length) { move.speed = dt > 0 ? ((k - move.u) * move.length) / dt : move.speed; move.u = k; }
    move.curve.getPointAt(k, camera.position);
    const end = move.target.n.facing;
    if (move.level && !move.level.flat) camera.quaternion.copy(move.startQ).slerp(end, k); // a map without "level
    else if (move.level) {
      const { from, to, along } = move.level;
      let yaw, pitch;
      if (along) {
        const a = smooth(0, 0.3, move.t), b = smooth(0.55, 1, move.t);
        const ahead = heading(move.curve.getTangentAt(Math.min(0.999, Math.max(0.001, k)), tangent));
        const mid = from.yaw + turn(from.yaw, ahead) * a;
        yaw = mid + turn(mid, to.yaw) * b;
        pitch = from.pitch * (1 - a) * (1 - b) + to.pitch * b;
      } else {
        yaw = from.yaw + turn(from.yaw, to.yaw) * k;
        pitch = from.pitch + (to.pitch - from.pitch) * k;
      }
      camera.quaternion.setFromEuler(euler.set(pitch, yaw, 0, 'YXZ'));
    } else if (move.travel) {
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
    plan,
    next: () => goTo((move ? move.target.order : current.order) + 1),
    previous: () => goTo((move ? move.target.order : current.order) - 1),
    get moving() { return !!move; },
    get current() { return describe(move ? move.target : current); },
    get stops() { return stops.map(describe); },
    set reducedMotion(v) { reduced = !!v; },
    get reducedMotion() { return reduced; },
  };
}
