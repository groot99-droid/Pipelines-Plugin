// Melt: the outline of one logo flows into the outline of the next, worked out in WebGL while the page runs.
// Each picture gets a distance field, once: how far every point is from the nearest edge of the drawing, negative
// inside the ink. Half way through a change the outline is a blend of the two fields. Both pictures are pulled along
// their own field until their edges sit on that outline, and then one soaks into the other.

// Fields are always this size, so a small logo moves the same way as a large one. Distances are in these pixels.
const W = 600;
const H = 400;

const VERT = 'attribute vec2 p;varying vec2 u;void main(){u=p*.5+.5;gl_Position=vec4(p,0,1);}';
const HEAD = `#define TEX texture2D
#define STEP smoothstep
#define V vec2
#define t s.x
#define OUT gl_FragColor
#define F float
#define D sampler2D
#define EACH(i,n) for(int i=-n;i<=n;i++)
precision highp float;varying V u;uniform D a,b,c,d;uniform V s;
const V S=V(${W},${H});
V pack(F v){v=floor(clamp(v,0.,1.)*65535.+.5);return V(floor(v/256.),mod(v,256.))/255.;}
F unpack(V v){return dot(v,V(65280,255))/65535.;}
F gap(vec4 v){return length((V(unpack(v.xy),unpack(v.zw))-u)*S);}
F field(D f,V p){return unpack(TEX(f,p).xy)*256.-128.;}
V slope(D f,V p){V e=V(1.5,0);
V g=V(field(f,p+e/S)-field(f,p-e/S),field(f,p+e.yx/S)-field(f,p-e.yx/S))/3.;
return g/max(1.,length(g));}
vec4 paper(D i,D f,V p){return vec4(TEX(i,p).rgb,1)*STEP(.5,3.,field(f,p));}
void main(){`;

// Ink is what is darker than paper. Blue counts too, so yellow petals stand out from a yellow ground.
const INK = `F v=0.;EACH(i,1)EACH(j,1){V o=V(i,j);
v+=dot(TEX(a,u+o/S).rgb,vec3(0,.6,.4))*exp(-dot(o,o));}
OUT=vec4(1.-STEP(.38,.74,v/3.));`;

// Pixels on an edge note where exactly it crosses.
const SEED = `F m=TEX(a,u).x-.5,l=9.;V q=V(0);EACH(i,1)EACH(j,1)if(i*j==0){
V o=V(i,j);F n=TEX(a,u+o/S).x-.5;
if(m*n<=0.&&m!=n){F k=m/(m-n);if(k<l){l=k;q=u+o*k/S;}}}
OUT=l>1.?vec4(0):vec4(pack(q.x),pack(q.y));`;

// Jump flooding: every pixel learns the nearest edge from neighbours at ever shorter steps.
const JUMP = `F l=1e9;vec4 r=vec4(0);EACH(i,1)EACH(j,1){
vec4 v=TEX(a,u+V(i,j)*s/S);if(v!=vec4(0)){F k=gap(v);
if(k<l){l=k;r=v;}}}OUT=r;`;

const DIST = `vec4 v=TEX(a,u);F k=v==vec4(0)?128.:gap(v);
OUT=vec4(pack((TEX(b,u).x>.5?-k:k)/256.+.5),min(k/8.,1.),1);`;

// Take the roughness off the field. The third channel is blurred much wider: it is low where edges crowd together,
// as in the line of small text.
const BLUR = `V v=V(0);F m=0.;EACH(i,4){V o=F(i)*s/S;F g=exp(-F(i*i)/4.5);
v+=g*V(unpack(TEX(a,u+o).xy),1);m+=TEX(a,u+o*V(5,2)).z/9.;}OUT=vec4(pack(v.x/v.y),m,1);`;

// a, b: the pictures; c, d: their fields. In order:
// - mid: the outer margin has no lettering in it, so it only fades.
// - f: the outline now. New strokes grow out of the old ones before the old ones dry up. The bend at half way is
//   rounded (a soft min(t, 1 - t)), or the change would jump in speed there.
// - l: how fine the drawing is here. Text is too fine to reshape, so it is written over from left to right.
// - p, q: where each picture is read, so that its edge falls on the outline.
// - n: when this place changes. Slow uneven waves through the ink; the paper changes all together.
// - w: how much of the second picture. Where one has no ink to give, the other gives it.
// - if (l > 0): the words change one after another, but the paper under them changes with the rest of the sheet.
const MELT = `F x=field(c,u),y=field(d,u);
V o=min(u,1.-u);F mid=STEP(.07,.11,min(o.x*1.5,o.y));
F f=mix(x,y,t)-.8*mid*(.51-length(V(t-.5,.1)))*abs(x-y);
F l=0.;if(max(TEX(c,u).z,TEX(d,u).z)<1.)EACH(i,1)EACH(j,1){V o=u+V(i,j)*V(14,10)/S;
l=max(l,1.-STEP(.22,.32,max(TEX(c,o).z,TEX(d,o).z)));}
F near=mid*exp(-f*f/150.)*(1.-l);
F ink=mid*(1.-STEP(-1.,2.,f));
o=u*S/60.;o+=.8*sin(o.yx*1.3+V(1,4));o+=.5*sin(o.yx*2.1+V(3,0));
F n=.5+.25*ink*(sin(o.x+.4*o.y)+sin(o.y*1.2-.5*o.x+2.));
F e=1.-.5*ink,w=STEP(n*(1.-e),n*(1.-e)+e,t);
V p=u,q=u;
if(near>.002){
V k=V(f-x,f-y);k*=near*exp(-k*k/900.);
p+=k.x*slope(c,u)/S;q+=k.y*slope(d,u)/S;
V i=exp(-abs(V(field(c,p),field(d,q))-f)*near*.4);
w=w*i.y/max(1e-5,w*i.y+(1.-w)*i.x);}
vec3 A=TEX(a,p).rgb,B=TEX(b,q).rgb;
if(l>0.){vec4 P=vec4(.001),Q=P;EACH(i,2)EACH(j,2){V o=u+V(i,j)*V(8,7)/S;
P+=paper(a,c,o);Q+=paper(b,d,o);}
vec3 G=P.rgb/P.w+.01,H=Q.rgb/Q.w+.01,M=mix(G,H,STEP(0.,1.,t));
A=min(A*mix(vec3(1),M/G,l),max(A,M));B=min(B*mix(vec3(1),M/H,l),max(B,M));
n=clamp(u.x*1.19-.12,0.,.95);w=mix(w,STEP(n,n+.05,t),l);}
OUT=vec4(mix(A,B,w),1);`;

const context = (canvas) => canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, failIfMajorPerformanceCaveat: true });

const release = (gl) => gl?.getExtension('WEBGL_lose_context')?.loseContext();

let able;

export default {
  name: 'melt',
  supported() {
    if (able === undefined) {
      const gl = context(document.createElement('canvas'));
      able = !!gl && gl.getShaderPrecisionFormat(gl.FRAGMENT_SHADER, gl.HIGH_FLOAT).precision >= 23;
      release(gl);
    }
    return able;
  },

  create(stage, opts) {
    const canvas = document.createElement('canvas');
    const gl = context(canvas);
    if (!gl) throw new Error('no WebGL');
    const sheet = document.createElement('canvas'); // where pictures are scaled before they go to the GPU
    const pen = sheet.getContext('2d');
    let programs;
    let spare;            // three work textures for making a field
    let ready = new Map(); // image -> { picture, field }, the most recently used last
    let last = null;      // what is on show, to draw again after the context comes back
    let timer = 0;

    function program(body) {
      const p = gl.createProgram();
      for (const [type, text] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, `${HEAD + body}}`]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, text);
        gl.compileShader(s);
        gl.attachShader(p, s);
        gl.deleteShader(s);
      }
      gl.bindAttribLocation(p, 0, 'p');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error('shader failed');
      gl.useProgram(p);
      ['a', 'b', 'c', 'd'].forEach((n, i) => gl.uniform1i(gl.getUniformLocation(p, n), i));
      return [p, gl.getUniformLocation(p, 's')];
    }

    function texture(filter, source) {
      const x = gl.createTexture();
      const at = gl.TEXTURE_2D;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(at, x);
      for (const k of ['MIN_FILTER', 'MAG_FILTER', 'WRAP_S', 'WRAP_T']) {
        gl.texParameteri(at, gl[`TEXTURE_${k}`], k[0] === 'M' ? filter : gl.CLAMP_TO_EDGE);
      }
      if (source) gl.texImage2D(at, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
      else gl.texImage2D(at, 0, gl.RGBA, W, H, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      return x;
    }

    // Draw with one program into a field-sized texture, or on the canvas if there is no target.
    function pass([p, s], target, inputs, x = 0, y = 0) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? spare.frame : null);
      if (target) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      gl.viewport(0, 0, target ? W : canvas.width, target ? H : canvas.height);
      gl.useProgram(p);
      inputs.forEach((tex, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex); });
      gl.uniform2f(s, x, y);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    // The picture at the size of the canvas, scaled as the browser scales an <img>: 'medium' gives the same pixels.
    function scaled(image) {
      const { width, height } = canvas;
      sheet.width = width;
      sheet.height = height;
      pen.imageSmoothingQuality = 'medium';
      pen.drawImage(image.el, 0, 0, width, height);
      return texture(gl.LINEAR, sheet);
    }

    function measure(image) {
      const [ink, seed, jump, dist, blur] = programs;
      let [x, y, mask] = spare.textures;
      const source = texture(gl.LINEAR, image.el); // unscaled: a browser's scaling is not the same twice
      const field = texture(gl.LINEAR);
      pass(ink, mask, [source]);
      pass(seed, x, [mask]);
      for (let step = 256; step >= 1; step /= 2) {
        pass(jump, y, [x], step, step);
        [x, y] = [y, x];
      }
      pass(dist, field, [x, mask]);
      pass(blur, y, [field], 1, 0);
      pass(blur, field, [y], 0, 1);
      gl.deleteTexture(source);
      return field;
    }

    function load(image) {
      const it = ready.get(image) || { field: measure(image) };
      it.picture ??= scaled(image);
      ready.delete(image);
      ready.set(image, it);
      // Pictures are large: keep three.
      for (const [old, { picture, field }] of ready) {
        if (ready.size <= 3) break;
        gl.deleteTexture(picture);
        gl.deleteTexture(field);
        ready.delete(old);
      }
      return it;
    }

    function setup() {
      ready = new Map();
      programs = [INK, SEED, JUMP, DIST, BLUR, MELT].map(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      spare = { frame: gl.createFramebuffer(), textures: [1, 2, 3].map(() => texture(gl.NEAREST)) };
    }

    // The browser puts the edges of the box on whole pixels. Counting between them keeps the canvas as sharp as an <img>.
    function resize(width, height, dpr) {
      const k = Math.min(dpr, 2);
      const box = stage.getBoundingClientRect();
      const count = (from, to) => Math.max(1, Math.round(to * k) - Math.round(from * k));
      const w = count(box.left, box.right);
      const h = count(box.top, box.bottom);
      if (w === canvas.width && h === canvas.height) return;
      canvas.width = w;
      canvas.height = h;
      for (const it of ready.values()) {
        gl.deleteTexture(it.picture);
        it.picture = null;
      }
    }

    function setProgress(from, to, t) {
      last = [from, to, t];
      const gone = gl.isContextLost();
      // At both ends the stage holds the picture itself, so the frame is the picture. With no GPU, the nearer one.
      const shown = t <= 0 || (gone && t < 0.5) ? from.el : t >= 1 || gone ? to.el : canvas;
      if (stage.firstChild !== shown) stage.replaceChildren(shown);
      if (gone) return;
      const a = load(from);
      const b = load(to);
      pass(programs[5], null, [a.picture, b.picture, a.field, b.field], t);
    }

    const redraw = () => last && setProgress(...last);
    const lost = (e) => {
      e.preventDefault();
      redraw();
      timer = setTimeout(() => opts.fail('context lost'), 4000);
    };
    const restored = () => {
      clearTimeout(timer);
      try {
        setup();
        redraw();
      } catch (e) { opts.fail(e); }
    };

    resize(opts.width, opts.height, opts.dpr);
    setup();
    const listening = new AbortController();
    canvas.addEventListener('webglcontextlost', lost, listening);
    canvas.addEventListener('webglcontextrestored', restored, listening);

    return {
      show: (image) => setProgress(image, image, 0),
      setProgress,
      resize,
      prepare(from, to) {
        if (gl.isContextLost()) return;
        load(from);
        load(to);
      },
      destroy() {
        clearTimeout(timer);
        listening.abort();
        release(gl);
        stage.replaceChildren();
      },
    };
  },
};
