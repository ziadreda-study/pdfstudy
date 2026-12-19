// مذاكرتك bootstrap: paint the shell instantly, load heavy libs (pdfjs/worker/pdflib ~1.9MB) after first paint.
window.__OCR = true;
const wrap = document.getElementById('wrap');
const shell = document.createElement('div');
shell.id = 'shell';
shell.style.cssText = 'position:relative;width:100%;height:100%;display:flex;flex-direction:column';
wrap.parentNode.insertBefore(shell, wrap);
shell.appendChild(wrap);
shell.appendChild(document.getElementById('toast'));
const status = document.createElement('div');
status.id = 'status';
status.style.cssText = 'background:#111;color:#9f9;font:14px/1.5 sans-serif;padding:6px 10px;direction:rtl;white-space:pre-wrap;word-break:break-word;flex:0 0 auto';
status.textContent = '';status.style.display = 'none';
shell.insertBefore(status, wrap);
const size = () => {
    const land = window.innerWidth > window.innerHeight;
    wrap.classList.toggle('land', land);
    document.body.classList.toggle('land', land);
    wrap.style.height = Math.max(200, window.innerHeight - status.offsetHeight) + 'px';
};
document.getElementById('root').style.cssText = 'height:100%';
size();
addEventListener('resize', size);
addEventListener('orientationchange', () => setTimeout(size, 300));
const setStatus = (m, bad) => { status.textContent = m; status.style.color = bad ? '#ff8a8a' : '#9f9'; status.style.display = bad ? '' : 'none'; size(); };
window.__setStatus = setStatus;
addEventListener('error', (e) => setStatus('خطأ في الصفحة: ' + e.message, true));
addEventListener('unhandledrejection', (e) => setStatus('خطأ: ' + ((e.reason && (e.reason.message || e.reason)) || 'غير معروف'), true));

// show a lightweight "preparing" note right away (translated by i18n.js); heavy libs load below
status.textContent = 'جاري التحضير...'; status.style.color = '#9f9'; status.style.display = ''; size();

const ready = (async () => {
    const g = window;
    const pick = (m, k) => (m.default && m.default[k] ? m.default : (m[k] ? m : null));
    const [pdfjsMod, workerMod, pdflibMod] = await Promise.all([
        import('./pdfjs.js?v=6'), import('./worker.js?v=6'), import('./pdflib.js?v=6')]);
    g.pdfjsLib = g.pdfjsLib || pick(pdfjsMod, 'getDocument');
    g.pdfjsWorker = g.pdfjsWorker || pick(workerMod, 'WorkerMessageHandler');
    g.PDFLib = g.PDFLib || pick(pdflibMod, 'PDFDocument');
    const miss = ['pdfjsLib', 'pdfjsWorker', 'PDFLib'].filter((k) => !g[k]);
    if (miss.length) throw new Error('مكتبات ناقصة: ' + miss.join(', '));
    const appMod = await import('./app.js?v=66');
    appMod.default();
})();
ready.then(() => { const b = document.getElementById('booting'); if (b) b.remove(); setStatus('جاهز ✓ اختار ملف.'); }).catch((e) => { const b = document.getElementById('booting'); if (b) b.textContent = 'فشل التشغيل: ' + String(e); setStatus('فشل التشغيل: ' + String(e), true); });

/* ---------- build marker and self-heal ---------- */
const BUILD = ((document.querySelector('meta[name="build"]') || {}).content || '').trim();
(function () {
    ['build', 'build2'].forEach(function (id) {
        const el = document.getElementById(id);
        if (el && BUILD) el.textContent = (el.dataset.label || 'build') + ' ' + BUILD;
    });
})();
/* A copy stuck on an old service worker or an old disk cache never updates on its own. Compare the
   running build with the tiny version file the server has, and when they differ throw the worker and
   the caches away and reload once into the current build. It never loops: the target build is
   remembered before the reload, and a build that is already current returns immediately. */
(function () {
    if (!BUILD) return;
    const busy = () => { try { return !!document.querySelector('textarea.tx,#savebox,#sheet'); } catch (e) { return false; } };
    const heal = async () => {
        let remote = '';
        try {
            const r = await fetch('version.txt?t=' + Date.now(), { cache: 'no-store' });
            if (!r.ok) return;
            remote = (await r.text()).trim();
        } catch (e) { return; }
        if (!remote || remote === BUILD) return;
        try { if (localStorage.getItem('pdfstudy:heal') === remote) return; } catch (e) {}
        if (busy()) return;
        try { localStorage.setItem('pdfstudy:heal', remote); } catch (e) {}
        try { const rs = await navigator.serviceWorker.getRegistrations(); await Promise.all(rs.map(x => x.unregister())); } catch (e) {}
        try { const ks = await caches.keys(); await Promise.all(ks.map(k => caches.delete(k))); } catch (e) {}
        try { const u = new URL(location.href); u.searchParams.set('b', remote); location.replace(u.href); } catch (e) { location.reload(); }
    };
    setTimeout(heal, 1200);
})();

if ('serviceWorker' in navigator) {
    const hadController = !!navigator.serviceWorker.controller;
    /* a note being typed, or a panel open, must not be wiped by an update reload */
    const busy = () => { try { return !!document.querySelector('textarea.tx,#savebox,#sheet'); } catch (e) { return false; } };
    const reloadWhenFree = () => {
        if (window.__swReloaded) return;
        if (busy()) { setTimeout(reloadWhenFree, 3000); return; }
        window.__swReloaded = true; location.reload();
    };
    navigator.serviceWorker.register(new URL('sw.js', document.baseURI).href, { updateViaCache: 'none' }).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController) reloadWhenFree(); });
    /* the app is usually resumed from the home screen and a resume fetches nothing, so a new build
       could sit unused for days. Ask for an update every time it comes back to the front. */
    const check = () => {
        if (document.visibilityState !== 'visible') return;
        navigator.serviceWorker.getRegistration()
            .then(r => { if (r) r.update().catch(() => {}); })
            .catch(() => {});
    };
    document.addEventListener('visibilitychange', check);
    addEventListener('pageshow', check);
    setInterval(check, 1800000);
}

if (window.innerWidth >= 900) setTimeout(() => { const d = document.getElementById('dock'); if (d && !d.classList.contains('open')) document.getElementById('drawerBtn').click(); }, 400);

(async () => {
    if (!/[?&]shared=1/.test(location.search)) return;
    try {
        await ready;
        const c = await caches.open('share-inbox');
        const reqs = await c.keys();
        if (!reqs.length) { setStatus('مفيش ملف اتشارك.', true); return; }
        const dt = new DataTransfer();
        for (const r of reqs.slice(0, 1)) {
            const res = await c.match(r);
            const blob = await res.blob();
            dt.items.add(new File([blob], decodeURIComponent(res.headers.get('x-name') || 'shared'), { type: blob.type }));
            await c.delete(r);
        }
        history.replaceState(null, '', location.pathname);
        const ev = new Event('drop', { bubbles: true, cancelable: true });
        ev.dataTransfer = dt;
        document.dispatchEvent(ev);
        if (reqs.length > 1) setTimeout(() => { const t = document.getElementById('toast'); if (t) { t.textContent = 'اتفتح أول ملف بس من ' + reqs.length; t.style.display = 'block'; } }, 800);
    } catch (e) { setStatus('فشل فتح الملف المشارك: ' + e, true); }
})();
