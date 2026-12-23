// The "flow" driver: each part of one logo moves to where it is in the next, while the paint changes over.
// Where the parts go was worked out beforehand and is kept in small motion maps, one per neighbouring pair:
// web/scripts/build-logo-flow.py makes them and says what is in them. Two logos with no map just crossfade.
const files = import.meta.glob('../../../../assets/brand/logos/flow/flow-*.png', { eager: true, query: '?url', import: 'default' });
const MAPS = {};                 // '1-2' -> address of the map from logo 1 to logo 2
for (const path of Object.keys(files)) MAPS[path.match(/flow-(\d-\d)\.png$/)[1]] = files[path];

const GL_OPTIONS = { alpha: false, antialias: false, depth: false, stencil: false, failIfMajorPerformanceCaveat: true };
const KEEP = 3;                  // pictures held on the graphics card: the two of a change and one to spare
const PATIENCE = 4000;           // milliseconds to wait for a lost context before giving up

const VERTEX = `
attribute vec2 corner;
varying vec2 at;                 // 0,0 is the top left of the logo
void main() {
  at = vec2(corner.x, 1.0 - corner.y);
  gl_Position = vec4(corner * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `
precision highp float;
varying vec2 at;
uniform sampler2D first, second, map;
uniform float t;
uniform bool moves;

// The map is two pictures of 300 x 200, one above the other. Stay half a pixel inside the one that is asked for.
vec2 look(vec2 p, float lower) {
  return texture2D(map, vec2(p.x, (clamp(p.y * 200.0, 0.5, 199.5) + lower * 200.0) / 400.0)).rg * 255.0;
}
// Half of the way a part goes. "m" is its place at the half-way moment.
vec2 go(vec2 m) { return (look(m, 0.0) - 128.0) / 4.0 / vec2(600.0, 400.0); }

void main() {
  if (!moves) {
    gl_FragColor = vec4(mix(texture2D(first, at).rgb, texture2D(second, at).rgb, smoothstep(0.0, 1.0, t)), 1.0);
    return;
  }
  // Which part is here now? It is at m + (2t - 1) * go(m). The maps never fold, so this closes in on it.
  vec2 m = at;
  for (int i = 0; i < 8; i++) m = at - (2.0 * t - 1.0) * go(m);
  vec2 way = go(m);
  vec2 when = look(m, 1.0) / 255.0;
  vec3 a = texture2D(first, at - 2.0 * t * way).rgb;
  vec3 b = texture2D(second, at + 2.0 * (1.0 - t) * way).rgb;
  gl_FragColor = vec4(mix(a, b, smoothstep(when.x, when.y, t)), 1.0);
}`;

/* ---------- Motion maps, shared by every logo on the page ---------- */
const loads = {};                // '1-2' -> Promise
const maps = {};                 // '1-2' -> picture, once it is here

function load(name) {
  return (loads[name] ??= (async () => {
    const el = new Image();
    el.src = MAPS[name];
    await el.decode();
    maps[name] = el;
  })().catch((e) => {
    delete loads[name];
    throw new Error(`motion map ${name}: ${e.message}`);
  }));
}

// The map for a change. One that was made for the opposite direction serves too, run backwards.
function route(from, to) {
  const a = from.key.split('-')[1];
  const b = to.key.split('-')[1];
  if (MAPS[`${a}-${b}`]) return { name: `${a}-${b}`, back: false };
  if (MAPS[`${b}-${a}`]) return { name: `${b}-${a}`, back: true };
  return null;
}

/* ---------- WebGL ---------- */
let able = null;
function supported() {
  if (able === null) {
    const gl = document.createElement('canvas').getContext('webgl', GL_OPTIONS);
    able = Boolean(gl) && gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT).precision > 0;
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  }
  return able;
}

function build(gl) {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.bindAttribLocation(program, 0, 'corner');
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
    throw new Error(`the shader does not build: ${gl.getProgramInfoLog(program)}`);
  }
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const place = (name) => gl.getUniformLocation(program, name);
  ['first', 'second', 'map'].forEach((name, unit) => gl.uniform1i(place(name), unit));
  return { t: place('t'), moves: place('moves') };
}

function create(stage, opts) {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl', GL_OPTIONS);
  if (!gl) throw new Error('no WebGL context');
  // Pictures are brought to the size of the canvas here, once, by the browser's own good scaling. The shader then
  // reads them pixel for pixel, so nothing seems to happen when a change begins or ends.
  const desk = document.createElement('canvas');
  const pen = desk.getContext('2d', { alpha: false });

  let place = build(gl);
  let pictures = new Map();      // picture -> texture, the one used last at the end
  let routes = new Map();        // name of a map -> texture
  let last = null;               // what is on screen: [from, to, t]
  let lost = false;
  let timer = 0;
  let size = opts;

  function texture(source, plain) {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    // Numbers, not colours: leave the values of a map alone.
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, plain ? gl.NONE : gl.BROWSER_DEFAULT_WEBGL);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    for (const way of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, way, gl.LINEAR);
    return made;
  }

  function picture(image) {
    let made = pictures.get(image);
    if (!made) {
      desk.width = canvas.width;
      desk.height = canvas.height;
      pen.imageSmoothingQuality = 'high';
      pen.drawImage(image.el, 0, 0, desk.width, desk.height);
      made = texture(desk, false);
    }
    pictures.delete(image);
    pictures.set(image, made);
    if (pictures.size > KEEP) {
      const [oldest, old] = pictures.entries().next().value;
      gl.deleteTexture(old);
      pictures.delete(oldest);
    }
    return made;
  }

  function mapped(name) {
    if (!maps[name]) return null;
    if (!routes.has(name)) routes.set(name, texture(maps[name], true));
    return routes.get(name);
  }

  // The canvas gets exactly the screen pixels its box covers, up to twice the CSS size. A box can start or end part
  // way through a pixel, and the browser then rounds each edge, so its place counts and not only its size.
  function setSize() {
    const { width, height, dpr } = size;
    const box = stage.getBoundingClientRect();
    const span = (start, end, css) => (dpr <= 2 ? Math.round(end * dpr) - Math.round(start * dpr) : Math.round(css * 2)) || 1;
    const w = span(box.left + scrollX, box.right + scrollX, width);
    const h = span(box.top + scrollY, box.bottom + scrollY, height);
    if (w === canvas.width && h === canvas.height) return;
    canvas.width = w;
    canvas.height = h;
    for (const old of pictures.values()) gl.deleteTexture(old);
    pictures.clear();
  }

  // The stage holds one thing: the canvas during a change, and at rest the plain picture itself.
  function put(el) {
    if (stage.firstChild !== el) stage.replaceChildren(el);
  }

  function draw(from, to, t) {
    last = [from, to, t];
    if (t <= 0 || from === to) return put(from.el);
    if (t >= 1) return put(to.el);
    if (lost) return put(t < 0.5 ? from.el : to.el);
    const way = route(from, to);
    if (way?.back) [from, to, t] = [to, from, 1 - t];
    const inputs = [picture(from), picture(to), way && mapped(way.name)];
    inputs.forEach((input, unit) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, input || inputs[0]);
    });
    gl.uniform1f(place.t, t);
    gl.uniform1i(place.moves, inputs[2] ? 1 : 0);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    put(canvas);
  }

  /* ---------- When the browser takes the context away ---------- */
  // Until it comes back, the nearer of the two plain pictures is shown.
  function onLost(e) {
    e.preventDefault();          // without this it never comes back
    lost = true;
    pictures = new Map();
    routes = new Map();
    if (last) draw(...last);
    timer = setTimeout(() => opts.fail('the WebGL context was lost and did not come back'), PATIENCE);
  }

  function onRestored() {
    clearTimeout(timer);
    try {
      place = build(gl);
      lost = false;
      if (last) draw(...last);
    } catch (e) { opts.fail(e); }
  }

  canvas.addEventListener('webglcontextlost', onLost);
  canvas.addEventListener('webglcontextrestored', onRestored);
  setSize();

  return {
    show(image) { draw(image, image, 0); },
    setProgress: draw,
    resize(width, height, dpr) {
      size = { width, height, dpr };
      setSize();
    },
    async prepare(from, to) {
      const way = from === to ? null : route(from, to);
      if (way) await load(way.name);
      if (lost) return;
      setSize();                 // the page may have moved it since
      if (way) mapped(way.name);
      picture(from);
      picture(to);
    },
    destroy() {
      clearTimeout(timer);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      gl.getExtension('WEBGL_lose_context')?.loseContext();     // frees everything it holds, now
      stage.replaceChildren();
    },
  };
}

export default { name: 'flow', supported, create };
