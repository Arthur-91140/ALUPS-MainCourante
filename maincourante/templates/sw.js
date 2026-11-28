// Service worker ALUPS-MainCourante (version {{ version }})
// L'application fonctionne sans reseau : la coquille et les fichiers sont en
// cache, les donnees vivent dans IndexedDB. Les appels /api ne sont jamais
// mis en cache ici.
const VERSION = "mc-{{ version }}";
const RACINE = "{{ racine }}";
const FICHIERS = {{ fichiers|tojson }};

self.addEventListener("install", (e) => {
    e.waitUntil((async () => {
        const cache = await caches.open(VERSION);
        const urls = [RACINE + "/", ...FICHIERS];
        await Promise.all(urls.map(async (u) => {
            try {
                const rep = await fetch(u, { cache: "reload", credentials: "same-origin" });
                if (!rep.ok) return;
                // Cle versionnee (?v=) et cle nue pour les modules JS, qui
                // s'importent entre eux sans version
                if (u.includes("?")) await cache.put(u.split("?")[0], rep.clone());
                await cache.put(u, rep);
            } catch (err) { /* fichier optionnel absent */ }
        }));
        await self.skipWaiting();
    })());
});

self.addEventListener("activate", (e) => {
    e.waitUntil((async () => {
        for (const nom of await caches.keys()) {
            if (nom !== VERSION) await caches.delete(nom);
        }
        await self.clients.claim();
    })());
});

self.addEventListener("fetch", (e) => {
    const req = e.request;
    if (req.method !== "GET") return;
    const url = new URL(req.url);
    if (url.origin !== location.origin || !url.pathname.startsWith(RACINE + "/")) return;
    const chemin = url.pathname.slice(RACINE.length);
    if (chemin.startsWith("/api/") || chemin.startsWith("/admin")) return;

    if (req.mode === "navigate") {
        // Coquille : reseau d'abord (deploiement), cache si hors ligne
        e.respondWith((async () => {
            try {
                const rep = await fetch(req);
                if (rep.ok && chemin === "/") {
                    const cache = await caches.open(VERSION);
                    cache.put(RACINE + "/", rep.clone());
                }
                return rep;
            } catch (err) {
                return (await caches.match(RACINE + "/")) || Response.error();
            }
        })());
        return;
    }

    if (chemin.startsWith("/static/")) {
        // La version (?v=) fait partie de la cle : un fichier change par un
        // deploiement n'est jamais servi depuis une ancienne copie, meme
        // avant la mise a jour du service worker (pages d'administration
        // comprises). Hors ligne, n'importe quelle copie vaut mieux que rien.
        e.respondWith((async () => {
            const cache = await caches.open(VERSION);
            const cle = url.pathname + url.search;
            const trouve = await cache.match(cle);
            if (trouve) return trouve;
            try {
                const rep = await fetch(req);
                if (rep.ok) cache.put(cle, rep.clone());
                return rep;
            } catch (err) {
                return (await caches.match(url.pathname, { ignoreSearch: true })) || Response.error();
            }
        })());
    }
});
