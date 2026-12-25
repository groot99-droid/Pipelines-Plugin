// What the free walk collides with.
//
// A packed set stores each mesh as small whole numbers and keeps the true size
// and place on the mesh's node (a scale and an offset). The first viewer tested
// the visitor's body against each mesh in the mesh's own space, where a body
// 0.2 m wide is no longer 0.2 m once that space is scaled. So the default here
// is "world": every solid mesh is copied once into one plain mesh in real
// metres, and all tests run against that.
//
//   buildCollider(solids)                      one merged mesh, world space
//   buildCollider(solids, { mode: 'local' })   the first viewer's way, kept for comparison
import * as THREE from 'three';
import { MeshBVH, acceleratedRaycast } from 'three-mesh-bvh';

export function buildCollider(solids, { mode = 'world' } = {}) {
  const t0 = performance.now();
  if (mode === 'local') {
    for (const o of solids) {
      o.geometry.boundsTree = new MeshBVH(o.geometry);
      o.raycast = acceleratedRaycast;
    }
    return { mode, meshes: solids, triangles: count(solids), buildMs: Math.round(performance.now() - t0), dispose() { for (const o of solids) o.geometry.boundsTree = undefined; } };
  }

  let vertices = 0;
  let indices = 0;
  for (const o of solids) {
    const g = o.geometry;
    vertices += g.attributes.position.count;
    indices += g.index ? g.index.count : g.attributes.position.count;
  }
  const position = new Float32Array(vertices * 3);
  const index = new Uint32Array(indices);
  const v = new THREE.Vector3();
  let vAt = 0;
  let iAt = 0;
  for (const o of solids) {
    o.updateWorldMatrix(true, false);
    const g = o.geometry;
    const p = g.attributes.position; // fromBufferAttribute undoes the whole-number packing
    const base = vAt;
    for (let i = 0; i < p.count; i++, vAt++) {
      v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
      position[vAt * 3] = v.x; position[vAt * 3 + 1] = v.y; position[vAt * 3 + 2] = v.z;
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) index[iAt++] = base + g.index.getX(i);
    else for (let i = 0; i < p.count; i++) index[iAt++] = base + i;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.boundsTree = new MeshBVH(geometry);
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }));
  mesh.raycast = acceleratedRaycast;
  mesh.updateMatrixWorld(true);
  return {
    mode, meshes: [mesh], triangles: indices / 3, buildMs: Math.round(performance.now() - t0),
    dispose() { geometry.boundsTree = undefined; geometry.dispose(); mesh.material.dispose(); },
  };
}

function count(solids) {
  let n = 0;
  for (const o of solids) n += (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3;
  return n;
}
