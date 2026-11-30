/* Let's Read service worker: once something has played or shown, it works offline.
   - App shell (index.html + the built JS/CSS it names): cached at install, so the very
     first visit is enough to open the app offline.
   - Pictures, songs, music, voice clips, fonts: cache first. Media is fetched whole (no
     Range) so a 206 partial response is never what gets cached.
   - The clip manifest and word timings: network first (they change when content grows).
   - Never cache an HTML page under an asset URL. Old caches are deleted on activate. */
const CACHE = 'letsread-v5'; // (page loads skip the HTTP cache since 2026-11-23) v5: every song rewritten and re-sung (2026-11-23): the song files keep their names, so phones must drop the old ones
const CACHE_FIRST = [/^\/art\//, /^\/books\//, /^\/songs\//, /^\/music\//, /^\/audio\/(?!manifest|timings)/, /^\/api\/tts/, /^\/assets\//, /\.(?:woff2?|ttf)$/];
// (the clip lists: one per language, manifest-en.json..., and the old all-language one)
const NETWORK_FIRST = [/^\/audio\/manifest(-[a-z]+)?\.json$/, /^\/audio\/timings\.json$/];
const MEDIA = /^\/(songs|music|audio)\//;
// the pictures were all redrawn (soft 3D, 2026-11-26) under the same names: drop the old ones once,
// keeping the songs and voice clips (a phone offline would otherwise have to fetch them all again)
const PICTURES = '/__pictures-soft3d-1';
// single pictures redrawn later under the same names: each mark saves its files afresh once,
// fetched past the HTTP cache (2026-11-28: the ox read as a cow, the squid as an octopus, the
// mule as a donkey)
const REDRAWN = [['/__redrawn-2026-11-28', ['/art/ox.webp', '/art/squid.webp', '/art/mule.webp']]];

self.addEventListener('install', (e) => {
  self.skipWaiting();
  e.waitUntil(
    (async () => {
      const c = await caches.open(CACHE);
      // (no map music here: 752 KB that a first launch on a slow connection waited for; it is kept when it first plays)
      // (no clip list either: each language's is kept when its first lesson plays)
      const shell = ['/manifest.webmanifest', '/icon-192.png', '/icon-boot.webp', '/audio/timings.json'];
      const assets = [];
      try {
        // the page itself is the one just fetched past every cache, so it and the files it names
        // agree (c.add('/') went through the HTTP cache and could keep a 10-minute-old page)
        const html = await (await fetch('/', { cache: 'no-store' })).text();
        await c.put('/', new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }));
        for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) assets.push(m[1]);
      } catch {
        /* offline install: cache what we can */
      }
      // the app's own files carry their content in their names, so the copy the page just loaded (the HTTP
      // cache) is the right one: fetching them again past it cost a first launch 555 KB more
      await Promise.all([
        ...shell.map((u) => c.add(new Request(u, { cache: 'reload' })).catch(() => undefined)),
        ...assets.map((u) => c.add(u).catch(() => undefined)),
      ]);
      // a first install has no old copies to replace (it fetched them, and activate then dropped them)
      const fresh = !(await c.match(PICTURES));
      // here, not in activate: the old worker still serves the app while this runs, so nobody waits
      // (on activate the page's requests stalled behind it; listing 661 saved files alone took 1.6 s)
      for (const [mark, files] of REDRAWN) {
        if (await c.match(mark)) continue;
        if (fresh) {
          await c.put(mark, new Response('1'));
          continue;
        }
        await Promise.all(
          files.map(async (f) => {
            try {
              const res = await fetch(new Request(f, { cache: 'reload' }));
              if (res.ok && res.status === 200) return await c.put(f, res);
            } catch {
              /* offline */
            }
            await c.delete(f); // the next look at it fetches it
          }),
        );
        await c.put(mark, new Response('1'));
      }
    })(),
  );
});

self.addEventListener('activate', (e) =>
  e.waitUntil(
    (async () => {
      for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k);
      const c = await caches.open(CACHE);
      if (!(await c.match(PICTURES))) {
        for (const r of await c.keys()) if (/^\/(art|books)\//.test(new URL(r.url).pathname)) await c.delete(r);
        await c.put(PICTURES, new Response('1'));
      }
      await self.clients.claim();
    })(),
  ),
);

async function cacheFirst(req, url) {
  const c = await caches.open(CACHE);
  const key = MEDIA.test(url.pathname) ? url.href : req;
  const hit = await c.match(key);
  if (hit) return hit;
  // media: ask for the WHOLE file (a Range request would give a 206 the cache cannot store)
  const res = await fetch(MEDIA.test(url.pathname) ? new Request(url.href) : req);
  const type = res.headers.get('content-type') || '';
  if ((res.ok && res.status === 200 && !type.includes('text/html')) || res.type === 'opaque') c.put(key, res.clone()).catch(() => undefined);
  return res;
}

/**
 * Old versions of the app's own scripts and styles: every update left the last one behind (about 2.5 MB
 * each). Once per worker, after the page has opened, the ones the saved page no longer names go. Not in
 * activate: listing every saved file there held the app's first requests up.
 */
let swept = false;
async function sweep() {
  const c = await caches.open(CACHE);
  const page = await c.match('/');
  if (!page) return;
  const html = await page.text();
  for (const r of await c.keys()) {
    const p = new URL(r.url).pathname;
    // (only the page's own index-* files: a piece a script loads later is named by the script, not the page)
    if (p.startsWith('/assets/index-') && !html.includes(p)) await c.delete(r);
  }
}

/** the network, but no longer than ms: then whatever is kept (a stalled connection kept the app white for 22 s) */
function quick(fetching, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => resolve(null), ms);
    fetching.then(
      (r) => (clearTimeout(t), resolve(r)),
      (e) => (clearTimeout(t), reject(e)),
    );
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const isFont = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (sameOrigin && NETWORK_FIRST.some((r) => r.test(url.pathname))) {
    const net = fetch(req).then((res) => {
      // copy BEFORE handing it on: once the page has read the body, clone() throws
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
      }
      return res;
    });
    // a slow answer still updates the kept copy, after the page got that copy
    e.waitUntil(net.then(() => undefined, () => undefined));
    e.respondWith(
      quick(net, 1500)
        .then(async (res) => res ?? (await caches.match(req)) ?? net)
        .catch(() => caches.match(req)),
    );
    return;
  }
  if ((sameOrigin && CACHE_FIRST.some((r) => r.test(url.pathname))) || isFont) {
    e.respondWith(cacheFirst(req, url));
    return;
  }
  if (sameOrigin && req.mode === 'navigate') {
    const app = url.pathname === '/' || url.pathname === '/index.html';
    // past the HTTP cache: GitHub Pages says max-age=600, which kept phones on the old app for 10 minutes
    const net = fetch(new Request(req.url, { cache: 'no-cache', credentials: 'same-origin' })).then((res) => {
      // keep this page for offline. Copy it BEFORE handing it on: cloned later, the body was
      // already read, the copy threw, and phones opened offline on the page cached at install
      // (2026-11-23: an emulator ran today's build online and a build two releases old offline).
      // Only the app page itself: privacy.html must never be what opens offline.
      if (res.ok && app) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put('/', copy));
      }
      return res;
    });
    e.waitUntil(net.then(() => undefined, () => undefined));
    // the app page: the network gets 1.5 s, then the kept page opens (main.tsx reloads it when a newer
    // version is out); a stalled connection kept a fully installed app white for 22 s
    e.respondWith(
      quick(net, app ? 1500 : 10000)
        .then(async (res) => res ?? (app ? await caches.match('/') : undefined) ?? net)
        .catch(() => caches.match('/')),
    );
    if (app && !swept) {
      swept = true;
      e.waitUntil(sweep().catch(() => undefined));
    }
  }
});
