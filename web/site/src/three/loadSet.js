// Loads one walkable set: a GLB whose light is baked into its textures, and the
// sidecar JSON that travels with it (sky, fog, gain, eye height, camera positions).
//
// The look matches the first walk viewer: sRGB output, no tone mapping, every baked
// surface drawn unlit, and the sidecar's "gain" multiplied into the solid surfaces.
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';

/** Sidecar positions are in Blender's axes (Z up). The model file is Y up. */
export function toThree(p, out = new THREE.Vector3()) {
  return out.set(p[0], p[2], -p[1]);
}
/** The opposite way, for reading a position off the model. */
export function fromThree(v) {
  return [round(v.x), round(-v.z), round(v.y)];
}
const round = (n) => Math.round(n * 1000) / 1000;

export function createRenderer({ canvas, maxPixelRatio = 2, antialias = true } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(globalThis.devicePixelRatio || 1, maxPixelRatio));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping; // the light is already in the textures
  return renderer;
}

/** The graphics card's name, where the browser gives it. */
export function rendererName(renderer) {
  const gl = renderer.getContext();
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
}

/** A material's own light as a plain colour, when it has one and no picture. */
function flat(m) {
  return m.emissive && m.emissive.r + m.emissive.g + m.emissive.b > 0 ? m.emissive.clone() : null;
}

/** A transfer that sends nothing for this long is given up, so a caller is never left waiting. */
const STALL_MS = 15000;

async function fetchBytes(url, onProgress) {
  const ctl = new AbortController();
  let timer;
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), STALL_MS); };
  const stalled = () => new Error(`The transfer of ${url} stopped.`);
  arm();
  let res;
  try { res = await fetch(url, { signal: ctl.signal }); } catch (err) { clearTimeout(timer); throw ctl.signal.aborted ? stalled() : err; }
  if (!res.ok) { clearTimeout(timer); throw new Error(`${res.status} for ${url}`); }
  const total = Number(res.headers.get('content-length')) || 0;
  const parts = [];
  let loaded = 0;
  try {
    if (!res.body) return new Uint8Array(await res.arrayBuffer());
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      parts.push(value);
      loaded += value.length;
      onProgress?.(loaded, total);
    }
  } catch (err) {
    throw ctl.signal.aborted ? stalled() : err;
  } finally {
    clearTimeout(timer);
  }
  const all = new Uint8Array(loaded);
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  return all;
}

/**
 * @param {object} o
 * @param {string} o.setUrl      the GLB
 * @param {string} o.sidecarUrl  its sidecar JSON
 * @param {THREE.WebGLRenderer} [o.renderer]  given, the materials are compiled before this resolves
 * @param {THREE.Camera} [o.camera]
 * @param {(loaded: number, total: number) => void} [o.onProgress]
 * @param {number} [o.anisotropy]  sharper textures on surfaces seen at a slant (floors); 1 is the first viewer's look
 */
export async function loadSet({ setUrl, sidecarUrl, renderer, camera, onProgress, anisotropy = 1 }) {
  const t0 = performance.now();
  const [info, bytes] = await Promise.all([
    fetchBytes(sidecarUrl).then((b) => JSON.parse(new TextDecoder().decode(b))),
    fetchBytes(setUrl, onProgress),
  ]);
  const tFetched = performance.now();

  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  const gltf = await loader.parseAsync(bytes.buffer, new URL('.', new URL(setUrl, location.href)).href);
  const tParsed = performance.now();

  const root = gltf.scene;
  const solids = []; // what a visitor cannot walk through
  const flames = [];
  const sparks = [];
  const textures = new Set();
  let triangles = 0;

  root.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    const tex = m.emissiveMap || m.map;
    if (tex) textures.add(tex);
    const g = o.geometry;
    triangles += (g.index ? g.index.count : g.attributes.position.count) / 3;
    const name = m.name || '';
    if (name === 'WALK_Glass' || (m.transparent && !tex)) {
      o.material = new THREE.MeshBasicMaterial({ color: 0x8fa6b0, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false });
    } else if (name.startsWith('WALK_Pane')) { // clear glassware: its baked shine, half see-through, but solid
      o.material = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false });
      solids.push(o);
    } else if (name.startsWith('WALK_Glow')) { // lightning
      o.material = new THREE.MeshBasicMaterial({ color: m.emissive ? m.emissive.clone() : 0xffffff, fog: false });
      o.frustumCulled = false;
      sparks.push(o);
    } else if (name.startsWith('WALK_Flame')) { // fire: its own light, added over what is behind, no obstacle
      // The packer turns a one-colour texture into a plain colour. A flame whose picture
      // was all black adds no light: draw it in that colour, or not at all.
      o.material = new THREE.MeshBasicMaterial({ map: tex || null, color: tex ? 0xffffff : flat(m) || 0x000000, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
      if (!tex && !flat(m)) o.visible = false;
      // A packed file keeps part of each mesh's size and place on its node, so the
      // flicker multiplies the node's own scale instead of replacing it.
      o.userData.flame = { phase: Math.random() * 10, card: name.startsWith('WALK_FlameCard'), scale: o.scale.clone() };
      flames.push(o);
    } else if (name.startsWith('WALK_Cut')) { // a cut-out picture: a banner, lettered glass
      o.material = new THREE.MeshBasicMaterial({ map: tex, alphaTest: 0.35, side: THREE.DoubleSide });
    } else if (name.startsWith('WALK_Water')) { // seen, never stood on
      o.material = new THREE.MeshBasicMaterial({ map: tex || null, color: tex ? 0xffffff : 0x223038, side: THREE.DoubleSide });
    } else if (name.startsWith('WALK_Block')) { // an invisible wall
      o.material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, side: THREE.DoubleSide });
      o.renderOrder = -1;
      o.userData.block = true;
      solids.push(o);
    } else {
      o.material = new THREE.MeshBasicMaterial({ map: tex || null, color: tex ? 0xffffff : flat(m) || 0x333333, side: THREE.DoubleSide });
      solids.push(o);
    }
    m.dispose();
  });

  const scene = new THREE.Scene();
  scene.add(root);
  const sky = new THREE.Color().setRGB(...(info.sky || [0, 0, 0]), THREE.SRGBColorSpace);
  scene.background = sky;
  const fog = info.fog || { density: 0, colour: [0, 0, 0] };
  if (fog.density > 0) {
    const fogCol = new THREE.Color().setRGB(...fog.colour, THREE.SRGBColorSpace).lerp(sky, 0.5);
    scene.fog = new THREE.FogExp2(fogCol, fog.density);
    scene.background = fogCol.clone().lerp(sky, 0.35);
  }

  let gain = 1;
  for (const o of solids) o.userData.base = o.material.color.clone();
  function setGain(g) {
    gain = g;
    for (const o of solids) o.material.color.copy(o.userData.base).multiplyScalar(g);
  }
  if ((info.gain || 1) !== 1) setGain(info.gain);

  if (anisotropy > 1 && renderer) {
    const level = Math.min(anisotropy, renderer.capabilities.getMaxAnisotropy());
    for (const t of textures) t.anisotropy = level;
  }

  // Texture memory on the graphics card: decoded RGBA, plus a third for the mip chain.
  let textureBytes = 0;
  let largest = 0;
  for (const t of textures) {
    const img = t.image;
    if (!img) continue;
    const w = img.width || img.videoWidth || 0;
    const h = img.height || img.videoHeight || 0;
    textureBytes += w * h * 4 * (t.generateMipmaps ? 4 / 3 : 1);
    largest = Math.max(largest, w, h);
  }

  root.updateMatrixWorld(true);
  let tCompiled = tParsed;
  if (renderer && camera) {
    await renderer.compileAsync(scene, camera);
    tCompiled = performance.now();
  }

  const camWorld = new THREE.Vector3();
  const flameWorld = new THREE.Vector3();
  /** Flicker and stutter. Call once a frame; returns true when something moved. */
  function animate(seconds, cam) {
    for (const o of sparks) o.visible = Math.sin(seconds * 31) + Math.sin(seconds * 47.3) + Math.sin(seconds * 12.1) > -1.9;
    if (flames.length && cam) cam.getWorldPosition(camWorld);
    for (const f of flames) {
      const { phase: p, card, scale: s } = f.userData.flame;
      if (card) { // a single card that turns to the visitor
        f.getWorldPosition(flameWorld);
        f.rotation.set(0, Math.atan2(camWorld.x - flameWorld.x, camWorld.z - flameWorld.z), 0);
        f.scale.set(s.x * (1 + 0.05 * Math.sin(seconds * 9 + p)), s.y * (1 + 0.06 * Math.sin(seconds * 11 + p * 2.3) + 0.03 * Math.sin(seconds * 23 + p)), s.z);
        f.material.opacity = 0.9 + 0.1 * Math.sin(seconds * 13 + p * 3.1);
      } else {
        f.scale.set(s.x * (1 + 0.08 * Math.sin(seconds * 9 + p)), s.y * (1 + 0.06 * Math.sin(seconds * 7.3 + p * 1.7)), s.z * (1 + 0.12 * Math.sin(seconds * 11 + p * 2.3) + 0.05 * Math.sin(seconds * 23 + p)));
        f.material.opacity = 0.85 + 0.15 * Math.sin(seconds * 13 + p * 3.1);
      }
    }
    return flames.length > 0 || sparks.length > 0;
  }

  function dispose() {
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry.disposeBoundsTree?.();
      o.geometry.dispose();
      o.material.dispose();
    });
    for (const t of textures) t.dispose();
  }

  return {
    scene, root, info, solids, flames, sparks, animate, dispose, setGain,
    get gain() { return gain; },
    animated: flames.length > 0 || sparks.length > 0,
    stats: {
      downloadBytes: bytes.length,
      triangles: Math.round(triangles),
      meshes: solids.length + flames.length + sparks.length,
      textures: textures.size,
      largestTexture: largest,
      textureBytes: Math.round(textureBytes),
      fetchMs: Math.round(tFetched - t0),
      parseMs: Math.round(tParsed - tFetched),
      compileMs: Math.round(tCompiled - tParsed),
    },
  };
}
