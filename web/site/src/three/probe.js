// A cheap question to ask before fetching the viewer script at all: can this
// browser draw the set with a graphics card? No three.js in here, so the shell
// can import it in the first view.
//
//   const g = graphicsCard();
//   if (g.ok) import('./index.js').then(({ mount }) => ...);
const SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

export function graphicsCard() {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return { ok: false, reason: 'no-webgl2', renderer: '' };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return SOFTWARE.test(renderer) ? { ok: false, reason: 'software', renderer } : { ok: true, reason: '', renderer };
  } catch {
    return { ok: false, reason: 'no-webgl2', renderer: '' };
  }
}
