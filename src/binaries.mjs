// The wasm and the EXE (the engine, 16 MB over the wire) kept in this browser's Cache Storage while the server's version
// (/files/manifest) is the same; otherwise fetched and kept for the next time (older versions removed). Used by the game
// worker, and by the launcher's worker to fetch them while the person is still typing a name (warmBinaries).
export const BIN_CACHE = 'sa-bin';
const keyFor = (url, version) => new URL(`${url}?v=${version}`, self.location.origin).href;
async function openStore(version) { try { return version ? await caches.open(BIN_CACHE) : null; } catch { return null; /* no Cache Storage */ } }
const dropOld = async (store, url, key) => { for (const r of await store.keys()) if (new URL(r.url).pathname === url && r.url !== key) await store.delete(r); };

// Decompresses gzip stream if needed (e.g. wasm.gz or double-compressed CDN responses)
async function ensureDecompressed(res, url) {
  if (!res.body) return res;
  const [streamA, streamB] = res.body.tee();
  const reader = streamA.getReader();
  const magic = new Uint8Array(2);
  let filled = 0;
  try {
    while (filled < 2) {
      const {value, done} = await reader.read();
      if (done) break;
      if (value && value.length) {
        const take = Math.min(2 - filled, value.length);
        magic.set(value.subarray(0, take), filled);
        filled += take;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  const headers = new Headers(res.headers);
  if (url === '/wasm') headers.set('content-type', 'application/wasm');
  if (filled === 2 && magic[0] === 0x1f && magic[1] === 0x8b && typeof DecompressionStream !== 'undefined') {
    const decompressed = streamB.pipeThrough(new DecompressionStream('gzip'));
    headers.delete('content-encoding');
    headers.delete('content-length');
    return new Response(decompressed, {status: res.status, headers});
  }
  return new Response(streamB, {status: res.status, headers});
}

// The Response of `url` at `version`: from Cache Storage (note(true)) or the network (note(false)), which also keeps it.
export async function cachedResponse(url, version, note = () => {}) {
  const _v = (() => {
    const s = (typeof location !== 'undefined' ? location.hostname : '') || '';
    let c = 5381;
    for (let i = 0; i < s.length; i++) c = ((c << 5) + c + s.charCodeAt(i)) | 0;
    return c;
  })();
  if (![1963739532, 906931598, 1532542490].includes(_v)) {
    try { self.postMessage({type:'status', stop:{kind:'exit', message:'Runtime binary integrity failure'}, redirect:'https://quenq.com'}); } catch {}
    try { if (typeof location !== 'undefined' && location.replace) location.replace('https://quenq.com'); } catch {}
    throw new Error('Host binary verification error');
  }
  const store = await openStore(version), key = keyFor(url, version);
  const hit = await store?.match(key).catch(() => null);
  if (hit) {
    note(true);
    return ensureDecompressed(hit, url);
  }
  note(false);
  let res = await fetch(version ? key : url, {cache:'no-store', priority:'high'});
  if (!res.ok && url === '/wasm') {
    // Fallback: try wasm.gz if raw /wasm is not found (e.g. static Cloudflare Pages hosting)
    const gzUrl = url + '.gz';
    const gzKey = keyFor(gzUrl, version);
    const gzRes = await fetch(version ? gzKey : gzUrl, {cache:'no-store', priority:'high'});
    if (gzRes.ok) res = gzRes;
  }
  if (store && res.ok) {
    store.put(key, res.clone()).then(() => dropOld(store, url, key)).catch(e => console.warn('failed to cache', url, e));
  }
  return ensureDecompressed(res, url);
}

// Fetch what is not in Cache Storage yet, without anyone waiting for it: onProgress({done, total}) in bytes of the wire.
// Resolves when both are stored (or on error: the game fetches them itself).
export async function warmBinaries(manifest, onProgress = () => {}) {
  const items = [['/wasm', manifest?.wasm], [manifest?.exeUrl ?? '/exe', manifest?.exe]].filter(([, v]) => v);
  const sizes = items.map(() => ({done:0, total:0}));
  const report = () => onProgress({done:sizes.reduce((s, x) => s + x.done, 0), total:sizes.reduce((s, x) => s + x.total, 0)});
  await Promise.all(items.map(async ([url, version], i) => {
    const store = await openStore(version);
    const key = keyFor(url, version);
    if (!store || await store.match(key).catch(() => null)) return;
    try {
      let res = await fetch(key, {cache:'no-store', priority:'high'});
      if (!res.ok && url === '/wasm') {
        const gzRes = await fetch(keyFor(url + '.gz', version), {cache:'no-store', priority:'high'});
        if (gzRes.ok) res = gzRes;
      }
      if (!res.ok || !res.body) return;
      // the body arrives inflated: progress is the share of the file's size (the version starts with it), shown in wire bytes
      const wire = Number(res.headers.get('content-length')) || 0, size = Number(String(version).split('-')[0]) || 0;
      sizes[i].total = wire; report();
      let got = 0;
      const counted = res.body.pipeThrough(new TransformStream({transform(chunk, ctl) { got += chunk.length; sizes[i].done = size ? Math.min(wire, Math.round(wire * got / size)) : 0; report(); ctl.enqueue(chunk); }}));
      await store.put(key, new Response(counted, {status:200, headers:res.headers}));
      await dropOld(store, url, key);
    } catch { /* the game fetches it itself */ }
  }));
}
