// Free walking, kept from the first walk viewer for the lab page only. The home
// page uses the rail camera and never loads this file.
//
// W A S D or arrows move, the mouse looks (pointer lock, or hold and drag where
// the browser refuses the lock), Shift runs, Space jumps, F flies (Q down, E up).
// An upright capsule is pushed out of every triangle it touches, so table tops
// and rails stop the visitor as walls do.
import * as THREE from 'three';
import { toThree } from './loadSet.js';
import { buildCollider } from './collider.js';

const BODY = 0.2;
const DOWN = new THREE.Vector3(0, -1, 0);

/**
 * @param {object} o
 * @param {THREE.PerspectiveCamera} o.camera
 * @param {HTMLElement} o.element   what takes the mouse
 * @param {object} o.set            what loadSet returned
 * @param {'world' | 'local'} [o.collide]
 * @param {(text: string) => void} [o.onNote]
 */
export function createWalk({ camera, element, set, collide = 'world', onNote }) {
  const info = set.info;
  const EYE = info.eye || 1.62;
  const RISE = info.rise || 0.36;
  const collider = buildCollider(set.solids, { mode: collide });
  const solids = collider.meshes;

  const keys = new Set();
  const vel = new THREE.Vector3();
  let onGround = false;
  let fly = false;
  let dragMode = false;
  let dragging = false;
  let locked = false;
  const ray = new THREE.Raycaster();
  ray.firstHitOnly = true;

  const capsule = new THREE.Line3(), capBox = new THREE.Box3(), onTri = new THREE.Vector3(), onCap = new THREE.Vector3();
  const push = new THREE.Vector3(), inv = new THREE.Matrix4(), before = new THREE.Vector3(), ahead = new THREE.Vector3(), probe = new THREE.Vector3();
  const fwd = new THREE.Vector3(), right = new THREE.Vector3(), move = new THREE.Vector3();

  function spawn(i) {
    const list = info.spawns || [];
    if (!list.length) return;
    const s = list[((i % list.length) + list.length) % list.length];
    const p = toThree(s.position);
    ray.set(new THREE.Vector3(p.x, p.y + 0.3, p.z), DOWN);
    ray.far = 60;
    const hit = ray.intersectObjects(solids, false)[0];
    const high = hit ? p.y - hit.point.y > 4 : true; // an aerial camera: arrive flying
    fly = high;
    camera.position.set(p.x, hit && !high ? hit.point.y + EYE : p.y, p.z);
    camera.rotation.set(0, -s.yaw, 0, 'YXZ');
    vel.set(0, 0, 0);
    onNote?.(String(s.name).replace(/^CAM_/, '').replace(/_/g, ' '));
  }

  function pushOut() {
    const feet = camera.position.y - EYE;
    for (let pass = 0; pass < 3; pass++) {
      let moved = false;
      for (const o of solids) {
        capsule.start.set(camera.position.x, feet + RISE + BODY, camera.position.z);
        capsule.end.set(camera.position.x, feet + EYE - 0.02, camera.position.z);
        capsule.applyMatrix4(inv.copy(o.matrixWorld).invert());
        capBox.makeEmpty(); capBox.expandByPoint(capsule.start); capBox.expandByPoint(capsule.end); capBox.expandByScalar(BODY);
        o.geometry.boundsTree.shapecast({
          intersectsBounds: (b) => b.intersectsBox(capBox),
          intersectsTriangle: (tri) => {
            const d = tri.closestPointToSegment(capsule, onTri, onCap);
            if (d >= BODY) return;
            push.copy(onCap).sub(onTri); push.y = 0;
            const flat = push.length();
            if (flat < 1e-5) return;
            push.multiplyScalar((BODY - d) / flat);
            capsule.start.add(push); capsule.end.add(push); camera.position.add(push); moved = true;
          },
        });
      }
      if (!moved) return true;
    }
    return false;
  }
  function tryStep(sx, sz) { // one small step; false if it runs into something
    before.copy(camera.position);
    camera.position.x += sx; camera.position.z += sz;
    const free = pushOut();
    ray.set(probe.copy(before).setY(before.y - EYE * 0.45), push.copy(camera.position).sub(before).setY(0).normalize());
    ray.far = Math.hypot(camera.position.x - before.x, camera.position.z - before.z) + 0.02;
    if (!free || (ray.far > 0.021 && ray.intersectObjects(solids, false)[0])) { camera.position.x = before.x; camera.position.z = before.z; return false; }
    return (camera.position.x - before.x) * sx + (camera.position.z - before.z) * sz > 0.4 * (sx * sx + sz * sz);
  }
  function walkBody(m) {
    const len = m.length();
    if (len < 1e-6) return;
    const steps = Math.max(1, Math.ceil(len / 0.08));
    for (let i = 0; i < steps; i++) {
      const x0 = camera.position.x, y0 = camera.position.y, z0 = camera.position.z;
      if (tryStep(m.x / steps, m.z / steps)) continue;
      const x1 = camera.position.x, z1 = camera.position.z; // blocked: is there a stair to lift the foot onto?
      let up = 0;
      for (const d of [0.16, 0.3]) {
        ray.set(ahead.set(x0 + (m.x / len) * d, y0 - EYE + RISE + 0.04, z0 + (m.z / len) * d), DOWN);
        ray.far = RISE;
        const h = ray.intersectObjects(solids, false)[0];
        if (h) up = Math.max(up, h.point.y - (y0 - EYE));
      }
      if (up < 0.04) continue;
      camera.position.set(x0, y0 + up, z0);
      if (tryStep(m.x / steps, m.z / steps)) vel.y = 0;
      else camera.position.set(x1, y0, z1);
    }
  }
  function groundUnder() { // the highest footing under the body's middle and edges
    let best = null;
    for (const [dx, dz] of [[0, 0], [0.12, 0], [-0.12, 0], [0, 0.12], [0, -0.12]]) {
      ray.set(probe.set(camera.position.x + dx, camera.position.y - EYE + RISE + 0.04, camera.position.z + dz), DOWN);
      ray.far = 50;
      const h = ray.intersectObjects(solids, false)[0];
      if (h && (!best || h.point.y > best.point.y)) best = h;
    }
    return best;
  }

  /** One frame of walking. `force` runs it without the mouse being captured (scripted tests). */
  function update(dt, force = false) {
    if (!(locked || dragMode || force)) return false;
    camera.getWorldDirection(fwd);
    if (!fly) fwd.y = 0;
    fwd.normalize();
    right.crossVectors(fwd, camera.up).normalize();
    move.set(0, 0, 0);
    if (keys.has('KeyW') || keys.has('ArrowUp')) move.add(fwd);
    if (keys.has('KeyS') || keys.has('ArrowDown')) move.sub(fwd);
    if (keys.has('KeyD') || keys.has('ArrowRight')) move.add(right);
    if (keys.has('KeyA') || keys.has('ArrowLeft')) move.sub(right);
    if (fly) { if (keys.has('KeyE')) move.y += 1; if (keys.has('KeyQ')) move.y -= 1; }
    const run = keys.has('ShiftLeft') || keys.has('ShiftRight');
    const speed = run ? (fly ? 28 : 5.2) : (fly ? 9 : 2.2);
    if (move.lengthSq() > 0) move.normalize().multiplyScalar(speed * dt);
    if (fly) { camera.position.add(move); return true; }
    walkBody(move);
    vel.y -= 9.8 * dt;
    const g = groundUnder();
    const feet = camera.position.y - EYE + vel.y * dt;
    if (g && feet <= g.point.y + 0.001) {
      const to = g.point.y + EYE; // up a step smoothly, not with a jerk
      camera.position.y = to > camera.position.y ? Math.min(to, camera.position.y + Math.max(0.02, (to - camera.position.y) * Math.min(1, dt * 14))) : to;
      vel.y = 0; onGround = true;
    } else {
      camera.position.y += vel.y * dt; onGround = false;
      if (camera.position.y < -30) spawn(0);
    }
    if (onGround && keys.has('Space')) { vel.y = 3.6; camera.position.y += 0.02; onGround = false; }
    return true;
  }

  /** A ray from the camera through the middle of the view: what is there, and how far. */
  function probeAhead(direction) {
    const dir = direction || camera.getWorldDirection(new THREE.Vector3());
    ray.set(camera.position, dir);
    ray.far = 200;
    const hit = ray.intersectObjects(solids, false)[0];
    return hit ? { distance: hit.distance, point: hit.point.clone() } : null;
  }

  const onKeyDown = (e) => {
    if (e.target instanceof HTMLElement && /^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName)) return;
    keys.add(e.code);
    if (e.code === 'KeyF') { fly = !fly; vel.set(0, 0, 0); onNote?.(fly ? 'flying' : 'walking'); }
    if (e.code === 'Escape' && dragMode) dragMode = false;
    if (/^Digit[1-9]$/.test(e.code)) spawn(Number(e.code.slice(5)) - 1);
  };
  const onKeyUp = (e) => keys.delete(e.code);
  const onLock = () => { locked = document.pointerLockElement === element; };
  const onLockError = () => { dragMode = true; onNote?.('Hold the mouse button and drag to look.'); };
  const onDown = () => { dragging = true; };
  const onUp = () => { dragging = false; };
  const onMouse = (e) => {
    if (!(locked || (dragMode && dragging))) return;
    camera.rotation.order = 'YXZ';
    camera.rotation.y -= e.movementX * (locked ? 0.002 : 0.0035);
    camera.rotation.x = Math.max(-1.5, Math.min(1.5, camera.rotation.x - e.movementY * (locked ? 0.002 : 0.0035)));
  };
  addEventListener('keydown', onKeyDown);
  addEventListener('keyup', onKeyUp);
  document.addEventListener('pointerlockchange', onLock);
  document.addEventListener('pointerlockerror', onLockError);
  element.addEventListener('mousedown', onDown);
  addEventListener('mouseup', onUp);
  addEventListener('mousemove', onMouse);

  async function enter() {
    try { await element.requestPointerLock(); } catch { onLockError(); }
  }

  spawn(0);
  return {
    update, spawn, enter, keys, collider, probeAhead,
    look: (yaw, pitch = 0) => camera.rotation.set(pitch, yaw, 0, 'YXZ'),
    get flying() { return fly; },
    set flying(v) { fly = !!v; vel.set(0, 0, 0); },
    get active() { return locked || dragMode; },
    dispose() {
      removeEventListener('keydown', onKeyDown);
      removeEventListener('keyup', onKeyUp);
      document.removeEventListener('pointerlockchange', onLock);
      document.removeEventListener('pointerlockerror', onLockError);
      element.removeEventListener('mousedown', onDown);
      removeEventListener('mouseup', onUp);
      removeEventListener('mousemove', onMouse);
      if (document.pointerLockElement === element) document.exitPointerLock();
      collider.dispose();
    },
  };
}
