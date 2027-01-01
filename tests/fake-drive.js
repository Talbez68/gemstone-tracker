// The fake Google Drive the two-device sync tests share, and that the MCP
// server's tests write to as a third "device". It lives in Node: it keeps a
// version number and a revision history per file, the way Drive does.
/* ---------------- the fake Google Drive ---------------- */
export class FakeDrive {
  constructor() { this.files = {}; this.n = 1; this.clock = Date.parse('2026-11-01T00:00:00Z'); this.gates = []; this.log = []; }
  id(p) { return p + this.n++; }
  stamp() { this.clock += 1000; return new Date(this.clock).toISOString(); }
  add(f) {
    const id = f.id || this.id('f');
    const t = this.stamp();
    this.files[id] = { parents: [], appProperties: {}, ...f, id, version: 1, modifiedTime: t,
      revisions: f.body != null ? [{ id: 'r' + this.n++, modifiedTime: t, body: f.body }] : [] };
    return this.files[id];
  }
  write(f, body) {
    f.body = body; f.version++; f.modifiedTime = this.stamp();
    f.revisions.push({ id: 'r' + this.n++, modifiedTime: f.modifiedTime, body });
  }
  byName(name) { return Object.values(this.files).find((f) => f.name === name); }
  data() { return JSON.parse(this.byName('gemstones.json').body); }
  meta(f) { return { id: f.id, name: f.name, version: String(f.version), modifiedTime: f.modifiedTime, trashed: !!f.trashed,
    parents: f.parents, appProperties: f.appProperties, webViewLink: 'https://drive.google.com/file/d/' + f.id + '/view' }; }
  /* hold the next matching request until release() */
  gate(match) { let release; const p = new Promise((r) => { release = r; }); const g = { match, p, release, hit: null }; g.hit = new Promise((r) => { g.onHit = r; }); this.gates.push(g); return g; }
  async handle(route, device) {
    const req = route.request(), url = new URL(req.url()), method = req.method(), p = url.pathname;
    const json = (o, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(o) });
    if (device.offline) return route.abort('internetdisconnected');
    this.log.push(device.name + ' ' + method + ' ' + p + url.search);
    for (const g of this.gates) if (!g.used && g.match(device, method, p, url)) { g.used = true; g.onHit(); await g.p; }
    if (p === '/drive/v3/about') return json({ user: { emailAddress: device.account || 'dad@example.com' } });
    if (p === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q') || '';
      const name = (q.match(/name='((?:[^'\\]|\\.)*)'/) || [])[1];
      const parent = (q.match(/'([^']+)' in parents/) || [])[1];
      const folder = q.includes("mimeType='application/vnd.google-apps.folder'");
      const hits = Object.values(this.files).filter((f) => !f.trashed
        && (name == null || f.name === name.replace(/\\(.)/g, '$1'))
        && (!parent || f.parents.includes(parent))
        && (!folder || f.mimeType === 'application/vnd.google-apps.folder'));
      return json({ files: hits.map((f) => this.meta(f)) });
    }
    if (p === '/drive/v3/files' && method === 'POST') {
      const m = JSON.parse(req.postData() || '{}');
      return json(this.meta(this.add({ name: m.name, mimeType: m.mimeType, parents: m.parents || [] })));
    }
    if (p === '/upload/drive/v3/files' && method === 'POST') {
      const buf = req.postDataBuffer().toString('latin1');
      const boundary = (req.headers()['content-type'].match(/boundary=(.+)$/) || [])[1];
      const parts = buf.split('--' + boundary).slice(1, -1).map((s) => s.slice(s.indexOf('\r\n\r\n') + 4, -2));
      const m = JSON.parse(Buffer.from(parts[0], 'latin1').toString('utf8'));
      const body = m.mimeType === 'application/json' || /\.json$/.test(m.name) ? Buffer.from(parts[1], 'latin1').toString('utf8') : parts[1];
      return json(this.meta(this.add({ name: m.name, mimeType: m.mimeType, parents: m.parents || [], body })));
    }
    let mm = p.match(/^\/upload\/drive\/v3\/files\/([^/]+)$/);
    if (mm && method === 'PATCH') {
      const f = this.files[mm[1]]; if (!f) return json({ error: 'nf' }, 404);
      this.write(f, req.postDataBuffer().toString('utf8'));
      return json(this.meta(f));
    }
    mm = p.match(/^\/drive\/v3\/files\/([^/]+)\/revisions$/);
    if (mm) { const f = this.files[mm[1]]; return json({ revisions: f.revisions.map((r) => ({ id: r.id, modifiedTime: r.modifiedTime })) }); }
    mm = p.match(/^\/drive\/v3\/files\/([^/]+)\/revisions\/([^/]+)$/);
    if (mm) { const r = this.files[mm[1]].revisions.find((x) => x.id === mm[2]); return route.fulfill({ status: 200, body: r.body }); }
    mm = p.match(/^\/drive\/v3\/files\/([^/]+)$/);
    if (mm) {
      const f = this.files[mm[1]];
      if (!f) return json({ error: 'not found' }, 404);
      if (method === 'DELETE') { delete this.files[mm[1]]; return json({}); }
      if (method === 'PATCH') {
        const add = url.searchParams.get('addParents'), rem = url.searchParams.get('removeParents');
        if (add) f.parents = f.parents.filter((x) => !(rem || '').split(',').includes(x)).concat(add);
        const m = JSON.parse(req.postData() || '{}'); if (m.appProperties) Object.assign(f.appProperties, m.appProperties);
        return json(this.meta(f));
      }
      if (url.searchParams.get('alt') === 'media') {
        return route.fulfill({ status: 200, body: typeof f.body === 'string' && /\.json$/.test(f.name) ? f.body : Buffer.from(f.body || '', 'latin1') });
      }
      return json(this.meta(f));
    }
    return json({});
  }
}


/* The same fake Drive, reached with fetch() from Node: what the MCP server
   (src/gemstones.ts) calls. It shows up in drive.log as device `name`. */
export function fetchFor(drive, name = 'mcp') {
  const dev = { name, offline: false };
  return async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const body = init.body == null ? null : Buffer.from(String(init.body), 'utf8');
    const headers = Object.fromEntries(Object.entries(init.headers || {}).map(([k, v]) => [k.toLowerCase(), v]));
    let res;
    const route = {
      request: () => ({ url: () => url, method: () => method, headers: () => headers,
        postData: () => (body ? body.toString('utf8') : null), postDataBuffer: () => body }),
      fulfill: async ({ status = 200, contentType, body: b }) => {
        res = new Response(b == null ? '' : b, { status, headers: contentType ? { 'Content-Type': contentType } : {} });
      },
      abort: async () => { throw new TypeError('Failed to fetch'); },
    };
    await drive.handle(route, dev);
    return res;
  };
}
