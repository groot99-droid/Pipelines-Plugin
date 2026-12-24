// Joins the pieces of a Blender file in the browser. No page code here: the parts are tested in Node.
// GitHub takes no file over 100 MB, so a bigger file lies there in pieces; one after the other they are the file.

/** Up to this size a file may be collected in the browser when it cannot be streamed to disk, and is checked by sha256. */
export const LIMIT = 300 * 1048576;

const MB = 1048576;
/** @param {number} bytes */
export const sizeText = (bytes) => (bytes >= 1024 * MB ? `${(bytes / MB / 1024).toFixed(2)} GB` : `${(bytes / MB).toFixed(1)} MB`);

/** The name a piece has when it is saved from its address. @param {string} url */
export const pieceName = (url) => url.split('/').pop() ?? '';

/** The commands that join saved pieces. @param {string[]} pieces @param {string} name */
export const joinCommands = (pieces, name) => ({
  windows: `copy /b ${pieces.join('+')} ${name}`,
  unix: `cat ${pieces.join(' ')} > ${name}`,
});
/** The commands that print the sha256 of a file. @param {string} name */
export const checkCommands = (name) => ({ windows: `certutil -hashfile ${name} SHA256`, unix: `shasum -a 256 ${name}` });

/** What went wrong: 'limited', 'refused', 'network', 'short', 'long', 'sum' or 'write'. */
export class JoinError extends Error {
  /** @param {string} code @param {{ piece?: number, status?: number, got?: number }} [more] */
  constructor(code, more = {}) {
    super(code);
    this.name = 'JoinError';
    this.code = code;
    this.piece = more.piece ?? 0;
    this.status = more.status ?? 0;
    this.got = more.got ?? 0;
  }
}

/**
 * Fetches the pieces in order and hands every chunk on, one at a time. Counts the bytes of each piece and of the whole.
 * A plain GET: an extra header would make the browser ask first (OPTIONS), and the host refuses that.
 * @param {object} o
 * @param {string[]} o.urls
 * @param {number[]} o.sizes the size of each piece
 * @param {(chunk: Uint8Array) => unknown} o.write
 * @param {AbortSignal} o.signal
 * @param {(got: number, piece: number) => void} [o.onProgress]
 * @param {string} [o.sha256] checked when given
 * @param {typeof fetch} [o.get]
 * @returns {Promise<number>} the bytes written
 */
export async function joinPieces({ urls, sizes, write, signal, onProgress = () => {}, sha256 = '', get = fetch }) {
  const sum = sha256 ? new Sha256() : null;
  let got = 0;
  for (let i = 0; i < urls.length; i++) {
    const piece = i + 1;
    signal.throwIfAborted();
    let res;
    try { res = await get(urls[i], { credentials: 'omit', redirect: 'error', signal }); }
    catch (e) { signal.throwIfAborted(); throw new JoinError('network', { piece, got }); }
    if (!res.ok || !res.body) {
      res.body?.cancel().catch(() => {});
      throw new JoinError(res.status === 429 ? 'limited' : 'refused', { piece, status: res.status, got });
    }
    const reader = res.body.getReader();
    const end = got + sizes[i];
    onProgress(got, piece);
    try {
      for (;;) {
        let part;
        try { part = await reader.read(); }
        catch { signal.throwIfAborted(); throw new JoinError('network', { piece, got }); }
        if (part.done) break;
        if (got + part.value.length > end) throw new JoinError('long', { piece, got: got + part.value.length });
        sum?.add(part.value);
        try { await write(part.value); }
        catch { signal.throwIfAborted(); throw new JoinError('write', { piece, got }); }
        got += part.value.length;
        signal.throwIfAborted();
        onProgress(got, piece);
      }
    } catch (e) {
      reader.cancel().catch(() => {});
      throw e;
    }
    if (got !== end) throw new JoinError('short', { piece, got });
  }
  if (sum && sum.hex() !== sha256) throw new JoinError('sum', { piece: urls.length, got });
  return got;
}

/** Collects chunks without keeping them all as arrays: every 8 MB goes into a Blob, which a browser may keep on disk. */
export class Collector {
  /** @type {Blob[]} */ blobs = [];
  /** @type {Uint8Array<ArrayBuffer>[]} */ chunks = [];
  held = 0;
  /** @param {Uint8Array} chunk */
  add(chunk) {
    this.chunks.push(/** @type {Uint8Array<ArrayBuffer>} */ (chunk));
    this.held += chunk.length;
    if (this.held >= 8 * MB) this.pack();
  }
  pack() {
    if (this.chunks.length) this.blobs.push(new Blob(this.chunks));
    this.chunks = [];
    this.held = 0;
  }
  done() {
    this.pack();
    return new Blob(this.blobs, { type: 'application/octet-stream' });
  }
}

// ---------- sha256 ----------
// crypto.subtle takes only a whole file at once, which would be a second copy of it in memory. This one is
// fed as the bytes pass by and keeps 64 of them.

const K = new Uint32Array(64);
const START = new Uint32Array(8);
{
  // The constants of the standard: the first 32 bits of the fractions of the roots of the first 64 primes.
  const frac = (/** @type {number} */ x) => ((x - Math.floor(x)) * 0x100000000) >>> 0;
  for (let p = 2, n = 0; n < 64; p++) {
    let prime = true;
    for (let d = 2; d * d <= p; d++) if (p % d === 0) prime = false;
    if (!prime) continue;
    if (n < 8) START[n] = frac(Math.sqrt(p));
    K[n++] = frac(Math.cbrt(p));
  }
}

export class Sha256 {
  h = START.slice();
  w = new Uint32Array(64);
  rest = new Uint8Array(64);
  held = 0;
  total = 0;

  /** @param {Uint8Array} data */
  add(data) {
    this.total += data.length;
    let at = 0;
    if (this.held) {
      const take = Math.min(64 - this.held, data.length);
      this.rest.set(data.subarray(0, take), this.held);
      this.held += take;
      at = take;
      if (this.held < 64) return this;
      this.block(this.rest, 0);
      this.held = 0;
    }
    for (; at + 64 <= data.length; at += 64) this.block(data, at);
    this.rest.set(data.subarray(at));
    this.held = data.length - at;
    return this;
  }

  /** @param {Uint8Array} b @param {number} at */
  block(b, at) {
    const { w, h } = this;
    for (let i = 0; i < 16; i++, at += 4) w[i] = (b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3];
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15], y = w[i - 2];
      w[i] = (w[i - 16] + w[i - 7] + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3))
        + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) | 0;
    }
    let a = h[0] | 0, c1 = h[1] | 0, c2 = h[2] | 0, d = h[3] | 0, e = h[4] | 0, f = h[5] | 0, g = h[6] | 0, z = h[7] | 0;
    for (let i = 0; i < 64; i++) {
      const t = (z + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
      const u = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & c1) ^ (a & c2) ^ (c1 & c2))) | 0;
      z = g; g = f; f = e; e = (d + t) | 0; d = c2; c2 = c1; c1 = a; a = (t + u) | 0;
    }
    h[0] += a; h[1] += c1; h[2] += c2; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += z;
  }

  hex() {
    const total = this.total;
    const pad = new Uint8Array((this.held < 56 ? 64 : 128) - this.held);
    pad[0] = 0x80;
    const view = new DataView(pad.buffer);
    view.setUint32(pad.length - 8, Math.floor(total / 0x20000000));
    view.setUint32(pad.length - 4, (total * 8) >>> 0);
    this.add(pad);
    return [...this.h].map((x) => x.toString(16).padStart(8, '0')).join('');
  }
}
