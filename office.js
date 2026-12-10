/* office.js — real-layout rendering for PowerPoint (.pptx) and Word (.docx) in مذاكرتك.
   Renders each slide/page offscreen with its own layout, rasterises it at the exact pixel size the
   viewer asks for, and measures the text back out so selection / ترجم / شرح / search / highlighter work. */
(function () {
  'use strict';
  var LIB_URL = 'office-lib.js';
  var CSS_URL = 'office.css';
  var libPromise = null;
  var pptxPromise = null;
  var fontsPromise = null;

  function ensureCss() {
    if (document.getElementById('office-css')) return;
    var l = document.createElement('link');
    l.id = 'office-css'; l.rel = 'stylesheet'; l.href = CSS_URL;
    document.head.appendChild(l);
  }

  function loadScript(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement('script');
      s.src = src; s.async = true;
      s.onload = function () { res(); };
      s.onerror = function () { rej(Error(src + ': load failed')); };
      document.head.appendChild(s);
    });
  }
  function loadLib(need) {
    ensureCss();
    if (!libPromise) libPromise = loadScript('office-lib.js');
    var p = libPromise;
    if (need === 'pptx') {
      if (!pptxPromise) pptxPromise = loadScript('office-pptx.js');
      p = Promise.all([p, pptxPromise]);
    }
    return p.then(function () {
      var L = window.OfficeLib;
      if (!L || !L.toCanvas) throw Error('office-lib: not initialised');
      if (need === 'pptx' && !L.pptxInit) throw Error('office-pptx: not initialised');
      return L;
    });
  }

  /* Office font names are mapped to metrically identical open fonts so line breaks, spacing and
     pagination stay the same on devices that have no Calibri / Cambria installed. */
  var FONTS = [
    ['Carlito', 'Calibri'],
    ['Caladea', 'Cambria'],
    ['Arimo', 'Arial'],
    ['Tinos', 'Times New Roman'],
    ['Cousine', 'Courier New']
  ];
  function loadOfficeFonts() {
    if (fontsPromise) return fontsPromise;
    var q = FONTS.map(function (f) { return 'family=' + encodeURIComponent(f[0]) + ':wght@400;700'; }).join('&');
    var url = 'https://fonts.googleapis.com/css2?family=Carlito:wght@400;700&family=Caladea:wght@400;700&family=Arimo:wght@400;700&family=Tinos:wght@400;700&family=Cousine:wght@400;700&display=swap';
    fontsPromise = fetch(url, { mode: 'cors' })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(function (css) {
        if (!css) return;
        FONTS.forEach(function (f) {
          css = css.split("'" + f[0] + "'").join("'" + f[1] + "'");
          css = css.split('"' + f[0] + '"').join("'" + f[1] + "'");
          css = css.split('font-family: ' + f[0]).join('font-family: ' + f[1]);
        });
        var st = document.createElement('style');
        st.id = 'office-fonts';
        st.textContent = css;
        document.head.appendChild(st);
        if (document.fonts && document.fonts.load) {
          return Promise.all(FONTS.map(function (f) {
            return document.fonts.load('400 16px "' + f[1] + '"').catch(function () {})
              .then(function () { return document.fonts.load('700 16px "' + f[1] + '"').catch(function () {}); });
          }));
        }
      })
      .then(function () { return document.fonts ? document.fonts.ready : null; })
      .catch(function () { /* offline: fall back to system fonts */ });
    return fontsPromise;
  }

  function host() {
    var h = document.getElementById('officeHost');
    if (!h) { h = document.createElement('div'); h.id = 'officeHost'; document.body.appendChild(h); }
    return h;
  }
  function resetHost() { var h = host(); h.innerHTML = ''; return h; }
  /* one paint so the offscreen layout (fonts, wrapping, page heights) is final before it is measured */
  function settle() {
    return new Promise(function (res) {
      requestAnimationFrame(function () { setTimeout(res, 30); });
    });
  }

  /* ---------- text measured back out of the rendered page ---------- */
  function extract(root, wPt) {
    var base = root.getBoundingClientRect();
    if (!base.width || !base.height) return [];
    var k = wPt / base.width;
    var out = [];
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    var n;
    while ((n = walker.nextNode())) {
      var val = n.nodeValue;
      if (!val || !val.trim()) continue;
      var el = n.parentElement;
      if (!el) continue;
      var cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) === 0) continue;
      var fs = parseFloat(cs.fontSize) || 16;
      var re = /\S+/g, m;
      while ((m = re.exec(val))) {
        var r = document.createRange();
        r.setStart(n, m.index);
        r.setEnd(n, m.index + m[0].length);
        var rects = r.getClientRects();
        for (var i = 0; i < rects.length; i++) {
          var rc = rects[i];
          if (rc.width < 0.5) continue;
          var x = (rc.left - base.left) * k, y = (rc.top - base.top) * k;
          var w = rc.width * k, h = fs * k * 0.95;
          var last = out[out.length - 1];
          if (last && Math.abs(last._line - y) < h * 0.6 && x > last.x &&
              x - (last.x + last.w) < fs * k * 1.4) {
            last.s += ' ' + m[0];
            last.w = x + w - last.x;
            if (h > last.h) last.h = h;
          } else {
            out.push({ s: m[0], x: x, y: y, w: w, h: h, _line: y });
          }
        }
      }
    }
    for (var j = 0; j < out.length; j++) delete out[j]._line;
    return out;
  }

  /* ---------- one page/slide as a viewer page ---------- */
  function makePage(node, wPt, hPt, lib, keep) {
    var page = {
      boxes: [],
      text: '',
      _node: node,
      _keep: keep,
      getViewport: function (o) { return { width: wPt * o.scale, height: hPt * o.scale }; },
      render: function (o) {
        var ctx = o.canvasContext, viewport = o.viewport;
        var pxW = viewport.width, pxH = viewport.height;
        var nodeW = node.offsetWidth || (wPt / 0.75);
        var nodeH = node.offsetHeight || (hPt / 0.75);
        var pr = Math.max(0.2, pxW / nodeW);
        var grab = function () {
          try {
            page.boxes = extract(node, wPt);
          } catch (e) {
            page.boxes = [];
            try { (window.__officeDebug = window.__officeDebug || []).push({ err: String(e && e.message || e), wPt: wPt, nodeW: nodeW }); } catch (_) {}
          }
          page.text = page.boxes.map(function (b) { return b.s; }).join(' ');
        };
        grab();
        return {
          promise: lib.toCanvas(node, {
            pixelRatio: pr,
            width: nodeW,
            height: nodeH,
            backgroundColor: '#ffffff'
          }).then(function (c) {
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, pxW, pxH);
            ctx.drawImage(c, 0, 0, pxW, pxH);
            ctx.restore();
            if (!page.boxes.length) grab();
            try { (window.__officeDebug = window.__officeDebug || []).push({ ok: 1, wPt: wPt, nodeW: nodeW, nodeH: nodeH, pxW: Math.round(pxW), items: page.boxes.length }); } catch (_) {}
          })
        };
      }
    };
    return page;
  }

  /* ---------- pptx ---------- */
  function readPptxSize(JSZip, buf) {
    return JSZip.loadAsync(buf).then(function (z) {
      var f = z.file('ppt/presentation.xml');
      if (!f) return { w: 960, h: 540 };
      return f.async('string').then(function (x) {
        var m = x.match(/<p:sldSz[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
        if (!m) return { w: 960, h: 540 };
        return { w: (+m[1]) / 12700, h: (+m[2]) / 12700 };
      });
    }).catch(function () { return { w: 960, h: 540 }; });
  }

  /* PowerPoint's default paragraph alignment is left; the preview library falls back to centre when
     a paragraph has no explicit algn, so make it explicit before rendering. */
  function fixAlign(lib, buf) {
    return lib.JSZip.loadAsync(buf).then(function (z) {
      var jobs = [];
      z.forEach(function (path, file) {
        if (file.dir) return;
        if (!/^ppt\/(slides|slideLayouts|slideMasters)\/[^/]+\.xml$/.test(path)) return;
        jobs.push(file.async('string').then(function (x) {
          x = x.replace(/<a:pPr([^>]*)>/g, function (m, attrs) {
            return /\balgn=/.test(attrs) ? m : '<a:pPr algn="l"' + attrs + '>';
          });
          x = x.replace(/<a:p>(?!<a:pPr)/g, '<a:p><a:pPr algn="l"/>');
          z.file(path, x);
        }));
      });
      return Promise.all(jobs).then(function () { return z.generateAsync({ type: 'arraybuffer' }); });
    }).catch(function () { return buf; });
  }

  /* Some generators declare parts in [Content_Types].xml that are not actually in the zip.
     The preview library aborts on the first missing part and then reports zero slides, so drop
     those overrides first. */
  function pruneContentTypes(lib, buf) {
    return lib.JSZip.loadAsync(buf).then(function (z) {
      var f = z.file('[Content_Types].xml');
      if (!f) return buf;
      return f.async('string').then(function (ct) {
        var changed = false;
        var out = ct.replace(/<Override\b[^>]*\/>/g, function (m) {
          var pm = m.match(/PartName="([^"]+)"/);
          if (!pm) return m;
          var name = pm[1].replace(/^\//, '');
          if (z.file(name)) return m;
          changed = true;
          return '';
        });
        if (!changed) return buf;
        z.file('[Content_Types].xml', out);
        return z.generateAsync({ type: 'arraybuffer' });
      });
    }).catch(function () { return buf; });
  }

  function renderPptx(buf) {
    return loadLib('pptx').then(function (lib) {
      return Promise.all([loadOfficeFonts(), readPptxSize(lib.JSZip, buf), fixAlign(lib, buf)]).then(function (r) {
        return pruneContentTypes(lib, r[2]).then(function (d) { return [r[1], d]; });
      }).then(function (r) {
        var size = r[0], data = r[1];
        var wPt = Math.round(size.w), hPt = Math.round(size.h);
        var baseW = 1280;
        var baseH = Math.round(baseW * hPt / wPt);
        var h = resetHost();
        var wrap = document.createElement('div');
        wrap.style.cssText = 'position:relative;width:' + baseW + 'px;height:' + baseH + 'px;overflow:hidden;background:#fff';
        h.appendChild(wrap);
        var previewer = lib.pptxInit(wrap, { width: baseW, height: baseH, mode: 'list' });
        return previewer.preview(data).then(function () { return settle(); }).then(function () {
          var nodes = [].slice.call(wrap.querySelectorAll('[class*="pptx-preview-slide-wrapper"]'))
            .filter(function (n) { return !/pagination/.test(n.className); });
          if (!nodes.length) throw Error('مفيش شرايح');
          return nodes.map(function (n) {
            n.style.margin = '0';
            n.style.boxShadow = 'none';
            return makePage(n, wPt, hPt, lib, h);
          });
        });
      });
    });
  }

  /* ---------- docx ---------- */
  function renderDocx(buf) {
    return loadLib('docx').then(function (lib) {
      return loadOfficeFonts().then(function () {
        var h = resetHost();
        var container = document.createElement('div');
        container.className = 'office-docx';
        h.appendChild(container);
        return lib.docxRenderAsync(buf, container, null, {
          className: 'docx',
          inWrapper: true,
          breakPages: true,
          ignoreWidth: false,
          ignoreHeight: false,
          ignoreFonts: false,
          renderHeaders: true,
          renderFooters: true,
          renderFootnotes: true,
          renderEndnotes: true,
          useBase64URL: true,
          experimental: true
        }).then(function () { return settle(); }).then(function () {
          var secs = [].slice.call(container.querySelectorAll('section.docx'));
          if (!secs.length) throw Error('مفيش صفحات');
          return secs.map(function (s) {
            var wPt = (s.offsetWidth || 794) * 0.75;
            var hPt = (s.offsetHeight || 1123) * 0.75;
            return makePage(s, wPt, hPt, lib, h);
          });
        });
      });
    });
  }

  window.OfficeRender = {
    pptx: renderPptx,
    docx: renderDocx,
    preload: function () { return loadLib('pptx').then(function () { return loadOfficeFonts(); }); }
  };
})();
