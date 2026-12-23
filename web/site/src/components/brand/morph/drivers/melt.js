// Melt: the outline of one logo flows into the outline of the next, worked out in WebGL 2 while the page runs.
// Each picture gets a distance field, once: how far every point is from the nearest edge of the lettering, negative
// inside it. During a change the outline is a blend of the two fields, so it is always one clean edge. Inside it,
// each picture's colours are pulled along its own field until they fill the new shape, and soften while they mix.
//
// Colours are premultiplied by alpha everywhere: in the textures, in the sums and on the canvas. See-through stays
// see-through, and no dark or white rim can appear.

// Fields are always this wide, so a small logo moves the same way as a large one. Distances are in these pixels.
const W = 600;
// The canvas never holds more pixels than this. The pictures are 1200 wide, so more would show nothing new.
const MOST = 1.2e6;
// Two logos have the O on a scrap of cream paper. There the letter is the O and not the scrap, so between these
// two places (parts of the width) cream does not count as lettering. The scrap fades in and out behind.
const SCRAP = { 'logo-3-cartoon': [0.25, 0.5], 'logo-4-collage': [0.23, 0.48] };

const VERT = `#version 300 es
in vec2 p;out vec2 u;void main(){u=p*.5+.5;gl_Position=vec4(p,0,1);}`;
const TOP = `#version 300 es
precision highp float;in vec2 u;out vec4 o;
uniform sampler2D a,b,c,d,e,g;uniform vec2 s,S;uniform float px;
`;
// How much of a colour is lettering, 0 to 1. s: where cream does not count. Cream is warm, or else nearly white:
// the grey shine on a black letter is neither.
const HEAD = `${TOP}float ink(vec4 v){vec3 k=v.rgb/max(v.a,.01);
float m=min(k.r,min(k.g,k.b*1.25));
return u.x>s.x&&u.x<s.y?1.-smoothstep(.42,.62,m)*max(smoothstep(.02,.07,k.r-k.b),smoothstep(.7,.8,m)):1.;}
void main(){`;

const INK = `vec4 v=vec4(0);
for(int i=-1;i<=1;i++)for(int j=-1;j<=1;j++)v+=texture(a,u+vec2(i,j)*.5/S)*exp2(-float(i*i+j*j));
v/=4.;o=vec4(v.a*ink(v));`;

// The lettering alone, without the scrap of paper.
const LETTERS = 'o=texture(a,u);o*=ink(o);';

// Pixels on an edge note how far away it crosses, as an offset. z says that there is one.
const SEED = `float m=texture(a,u).x-.5,l=9.;vec2 q=vec2(0);
for(int i=0;i<4;i++){vec2 k=i<2?vec2(i*2-1,0):vec2(0,i*2-5);
float n=texture(a,u+k/S).x-.5;if(m*n<=0.&&m!=n){float r=m/(m-n);if(r<l){l=r;q=k*r;}}}
o=vec4(q,l<2.,0);`;

// Jump flooding: every pixel learns the nearest edge from neighbours at ever shorter steps.
const JUMP = `float l=1e9;o=vec4(0);
for(int i=-1;i<=1;i++)for(int j=-1;j<=1;j++){vec2 k=vec2(i,j)*s,p=u+k/S;vec4 v=texture(a,p);
if(v.z>0.&&p==clamp(p,0.,1.)){v.xy+=k;float r=dot(v.xy,v.xy);if(r<l){l=r;o=v;}}}`;

const DIST = `vec4 v=texture(a,u);float k=v.z>0.?length(v.xy):128.;
o=vec4(vec2(texture(b,u).x>.5?-k:k),0,1);`;

// x: the field with its roughness taken off. y: blurred much wider, without thorns, for the middle of a change.
const BLUR = `vec4 v=vec4(0);
for(int i=-10;i<=10;i++){float g=float(i*i);vec2 w=vec2(exp(-g/1.6),exp(-g/28.));
v+=vec4(texture(a,u+float(i)*s/S).xy*w,w);}
o=vec4(v.xy/v.zw,0,1);`;

// a, b: the pictures; c, d: their fields; e, g: their lettering alone.
const MELT = `
float t=s.x,h=4.*t*(1.-t);
vec2 X=texture(c,u).xy,Y=texture(d,u).xy;
// Half way the outline follows the wide fields. Far away is all the same: a stroke with nothing near it still
// grows from its spine in good time, and thin ones hold until the new ones have come.
float m=smoothstep(0.,.8,h);
float x=mix(X.x,X.y,m),y=mix(Y.x,Y.y,m);
vec2 k=12.*tanh(vec2(x,y)/12.);
x=mix(x,k.x,m);y=mix(y,k.y,m);
// New strokes come before the old ones go, so the letters stay solid. The root keeps the
// joins round and swells everything by a hair, which closes slits between two outlines that run side by side.
float f=mix(x,y,t)-.42*h*h*h*(sqrt((x-y)*(x-y)+16.)-1.);
float cover=clamp(.5-f/clamp(length(vec2(dFdx(f),dFdy(f))),px*.35,px*1.5),0.,1.);
// The new colours soak in from the outline to the heart, so that large shapes are never two pictures at once.
float n=.42+.2*(1.-exp(min(0.,X.y+Y.y)/50.)),w=mix(.02,.98,smoothstep(n-.17,n+.17,t));
// A part that only one picture has keeps that picture's colours while it grows or shrinks.
// In a large shape the border between the two is wide, so that no outline shows inside it.
vec2 own=1.003-smoothstep(vec2(0),7.+.8*max(vec2(0),-vec2(Y.x,X.x)-8.),vec2(X.x,Y.x));w=w*own.y/(w*own.y+(1.-w)*own.x);
// What is behind the lettering (a soft shadow, a scrap of paper): each picture's own, read from just outside it.
// The new one is laid over the old before that goes, so paper on paper never thins.
o=back(b,g,d,Y.x)*smoothstep(.12,.65,t);
o+=back(a,e,c,X.x)*(1.-smoothstep(.35,.88,t))*(1.-o.a);
if(cover>0.){vec4 A=fill(e,c,X.x,f,h),B=fill(g,d,Y.x,f,h);
vec4 v=A*(1.-w)+B*w;v.rgb/=max(v.a,.001);
o=vec4(v.rgb,1)*cover+o*(1.-cover);}
// The first and the last moments run into the pictures themselves, with every fine hair.
o=mix(texture(a,u),o,smoothstep(0.,.1,t));
o=mix(o,texture(b,u),smoothstep(.9,1.,t));`;

const MELT_HEAD = `${TOP}
vec2 slope(sampler2D f,vec2 p){vec2 e=vec2(1.5,0);
vec2 g=vec2(texture(f,p+e/S).x-texture(f,p-e/S).x,texture(f,p+e.yx/S).x-texture(f,p-e.yx/S).x)/3.;
return g/max(.6,length(g));}
// What lies behind the lettering, from just outside it. On the spine of a stroke there is no way out: there the
// paper round about (picture less lettering) fills in.
vec4 back(sampler2D i,sampler2D l,sampler2D f,float x){
vec2 p=u+slope(f,u)*max(0.,2.5-x)/S;vec4 v=textureLod(i,u,3.5)-textureLod(l,u,3.5);
return mix(v*min(4.,1./max(v.a,.01)),textureLod(i,p,0.),smoothstep(.5,2.,texture(f,p).x));}
// A smaller copy of a picture, read four times so that its pixels do not show as squares.
vec4 soft(sampler2D i,vec2 p,float l){vec2 e=vec2(.5,-.5)*exp2(l)*px/S;
return(textureLod(i,p+e.xx,l)+textureLod(i,p+e.xy,l)+textureLod(i,p+e.yx,l)+textureLod(i,p+e.yy,l))*.25;}
// The colour a picture gives at a point of the new shape: pulled along its field, never from outside its own ink.
// Well inside its ink nothing is pulled. The further it is pulled, the softer, by the same share of the logo at
// any size; where the picture has nothing, the colours round about.
vec4 fill(sampler2D i,sampler2D f,float x,float to,float h){
float k=(min(to,-1.5)-x)*smoothstep(-14.,-3.,x);vec2 p=u+slope(f,u)*k/S;
float l=max(0.,log2((1.+abs(k)*.5)/px)+h-.6);
vec4 v=vec4(0);
for(int n=0;n<4&&v.a<.99;n++){v+=(1.-v.a)*soft(i,p,l);l+=1.6;}
return v/max(v.a,.004);}
void main(){`;

const context = (canvas) => canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, failIfMajorPerformanceCaveat: true });
// Fields need more than 8 bits. Either of these lets them be drawn.
const floats = (gl) => gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
const release = (gl) => gl?.getExtension('WEBGL_lose_context')?.loseContext();

let able;

export default {
  name: 'melt',
  supported() {
    if (able === undefined) {
      const gl = context(document.createElement('canvas'));
      able = !!gl && !!floats(gl);
      release(gl);
    }
    return able;
  },

  create(stage, opts) {
    const canvas = document.createElement('canvas');
    const gl = context(canvas);
    if (!gl) throw new Error('no WebGL 2');
    const sheet = document.createElement('canvas'); // where pictures are scaled before they go to the GPU
    const pen = sheet.getContext('2d');
    let programs;
    let spare;            // the frame buffer and three work textures for making a field
    let H;                // height of a field
    let ready = new Map(); // image -> { picture, letters, field }, the most recently used last
    let last = null;      // what is on show, to draw again after the context comes back
    let timer = 0;

    function program(head, body) {
      const p = gl.createProgram();
      for (const [type, text] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, `${head + body}}`]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, text);
        gl.compileShader(s);
        gl.attachShader(p, s);
        gl.deleteShader(s);
      }
      gl.bindAttribLocation(p, 0, 'p');
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) {
        throw new Error(`shader failed: ${gl.getAttachedShaders(p).map((s) => gl.getShaderInfoLog(s)).join(' ').trim()}`);
      }
      gl.useProgram(p);
      ['a', 'b', 'c', 'd', 'e', 'g'].forEach((n, i) => gl.uniform1i(gl.getUniformLocation(p, n), i));
      return [p, ...['s', 'S', 'px'].map((n) => gl.getUniformLocation(p, n))];
    }

    // A picture with its smaller copies if there is a source, or else an empty field.
    function texture(filter, source) {
      const x = gl.createTexture();
      const at = gl.TEXTURE_2D;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(at, x);
      gl.texParameteri(at, gl.TEXTURE_MIN_FILTER, source ? gl.LINEAR_MIPMAP_LINEAR : filter);
      gl.texParameteri(at, gl.TEXTURE_MAG_FILTER, filter);
      gl.texParameteri(at, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(at, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      if (source) {
        gl.texImage2D(at, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, source);
        gl.generateMipmap(at);
      } else gl.texImage2D(at, 0, gl.RGBA16F, W, H, 0, gl.RGBA, gl.HALF_FLOAT, null);
      return x;
    }

    // Draw with one program into a field, or on the canvas if there is no target.
    function pass([p, s, S, px], target, inputs, x = 0, y = 0, w = W, h = H) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? spare.frame : null);
      if (target) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, target, 0);
      gl.viewport(0, 0, target ? w : canvas.width, target ? h : canvas.height);
      gl.useProgram(p);
      inputs.forEach((tex, i) => { gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tex); });
      gl.uniform2f(s, x, y);
      gl.uniform2f(S, W, H);
      gl.uniform1f(px, W / canvas.width);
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

    // The lettering alone: for most logos that is the whole picture.
    function lettering(image, picture) {
      const scrap = SCRAP[image.key];
      if (!scrap) return picture;
      const letters = texture(gl.LINEAR, sheet); // the right size; its contents are drawn over
      pass(programs[6], letters, [picture], ...scrap, sheet.width, sheet.height);
      gl.bindTexture(gl.TEXTURE_2D, letters);
      gl.generateMipmap(gl.TEXTURE_2D);
      return letters;
    }

    function drop(it) {
      if (it.letters !== it.picture) gl.deleteTexture(it.letters);
      gl.deleteTexture(it.picture);
      it.picture = it.letters = null;
    }

    function measure(image) {
      if (!H) {
        H = Math.round((W * image.height) / image.width);
        spare = { frame: gl.createFramebuffer(), textures: [1, 2, 3].map(() => texture(gl.NEAREST)) };
      }
      const [ink, seed, jump, dist, blur] = programs;
      let [x, y, mask] = spare.textures;
      const source = texture(gl.LINEAR, image.el); // unscaled: a browser's scaling is not the same twice
      const field = texture(gl.LINEAR);
      pass(ink, mask, [source], ...(SCRAP[image.key] || [2, 2]));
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
      if (!it.picture) {
        it.picture = scaled(image);
        it.letters = lettering(image, it.picture);
      }
      ready.delete(image);
      ready.set(image, it);
      // Pictures are large: keep three.
      for (const [old, gone] of ready) {
        if (ready.size <= 3) break;
        drop(gone);
        gl.deleteTexture(gone.field);
        ready.delete(old);
      }
      return it;
    }

    function setup() {
      ready = new Map();
      H = 0;
      if (!floats(gl) && !gl.isContextLost()) throw new Error('no float textures');
      programs = [INK, SEED, JUMP, DIST, BLUR].map((body) => program(HEAD, body)).concat([program(MELT_HEAD, MELT), program(HEAD, LETTERS)]);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    }

    // The browser puts the edges of the box on whole pixels. Counting between them keeps the canvas as sharp as an <img>.
    function resize(width, height, dpr) {
      const box = stage.getBoundingClientRect();
      const count = (from, to) => Math.max(1, Math.round(to * dpr) - Math.round(from * dpr));
      let w = count(box.left, box.right);
      let h = count(box.top, box.bottom);
      const k = Math.sqrt(MOST / (w * h));
      if (k < 1) { w = Math.floor(w * k); h = Math.floor(h * k); }
      if (w === canvas.width && h === canvas.height) return;
      canvas.width = w;
      canvas.height = h;
      ready.forEach(drop);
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
      pass(programs[5], null, [a.picture, b.picture, a.field, b.field, a.letters, b.letters], t);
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
