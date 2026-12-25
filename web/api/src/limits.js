// A budget per key (an address, or an account), refilled over a minute. Kept in memory: it protects one
// process, which is all this service runs as.
export function budget(perMinute, {clock = Date.now} = {}) {
  const hits = new Map();
  return key => {
    const now = clock(), h = hits.get(key) || {n: perMinute, t: now};
    h.n = Math.min(perMinute, h.n + ((now - h.t) / 60000) * perMinute);
    h.t = now;
    hits.set(key, h);
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.t > 120000) hits.delete(k);
    if (h.n < 1) return false;
    h.n--;
    return true;
  };
}

// The address a request came from. The platform's proxy sets X-Real-IP; the left of X-Forwarded-For is
// whatever the sender wrote, so it is never read.
export function clientAddress(req) {
  const real = req.headers["x-real-ip"];
  if (typeof real === "string" && /^[0-9a-fA-F:.]{3,45}$/.test(real.trim())) return real.trim();
  return req.socket.remoteAddress || "?";
}
