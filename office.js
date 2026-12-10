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

  /* ---------- structural pre-pass (fidelity) ----------
     Three defects in the preview library are repaired here, on the zip, before it renders:
     1. it reads a run's font from the East-Asian slot only (a:ea) and ignores the Latin slot
        (a:latin), so decks that set fonts the normal way render in the browser default font;
     2. its slide-master parser fails on some files (LibreOffice exports especially), so the
        master's decoration shapes never draw;
     3. it aborts on parts declared in [Content_Types].xml but absent from the zip.
     Symbol-font bullets (Wingdings) use private-use code points the browser cannot draw.
     All of these are general, not per-file. */
  var FONT_STACKS = {
    "century schoolbook": "'Century Schoolbook','Century Schoolbook L','New Century Schoolbook',Georgia,serif",
    "calibri": "Carlito,Calibri,'Segoe UI',sans-serif",
    "cambria": "Caladea,Cambria,Georgia,serif",
    "arial": "Arimo,Arial,Helvetica,sans-serif",
    "helvetica": "Arimo,Arial,Helvetica,sans-serif",
    "times new roman": "Tinos,'Times New Roman',Times,serif",
    "courier new": "Cousine,'Courier New',monospace",
    "georgia": "Georgia,serif",
    "verdana": "Verdana,Geneva,sans-serif",
    "tahoma": "Tahoma,Verdana,sans-serif",
    "trebuchet ms": "'Trebuchet MS',Tahoma,sans-serif",
    "palatino linotype": "'Palatino Linotype',Palatino,Georgia,serif",
    "book antiqua": "'Book Antiqua',Palatino,Georgia,serif",
    "garamond": "Garamond,Georgia,serif"
  };
  var BULLETS = {
    '\uF0A1': '\u25CB', '\uF0A2': '\u25CB', '\uF0A9': '\u25CB', '\uF06D': '\u25CB',
    '\uF0A7': '\u25AA', '\uF0AA': '\u25A0', '\uF06E': '\u25A0',
    '\uF0A8': '\u25CF', '\uF06C': '\u25CF',
    '\uF0A4': '\u25C6', '\uF0B7': '\u2022', '\uF0D8': '\u27A2', '\uF0FC': '\u2713'
  };
  function fontStack(name) {
    var k = String(name || '').replace(/^\s+|\s+$/g, '').toLowerCase();
    return FONT_STACKS[k] || null;
  }
  function escAttr(v) { return String(v).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'); }
  function fixFonts(x, major, minor) {
    if (major) x = x.replace(/\+mj-(lt|ea|cs)/g, function () { return major; });
    if (minor) x = x.replace(/\+mn-(lt|ea|cs)/g, function () { return minor; });
    return x.replace(/<a:(rPr|defRPr|endParaRPr)\b[^>]*?(?:\/>|>[\s\S]*?<\/a:\1>)/g, function (block) {
      if (/<a:ea\b/.test(block)) return block;
      return block.replace(/<a:latin typeface="([^"]*)"\s*\/>/, function (m, tf) {
        if (!tf || tf.charAt(0) === '+') return m;
        return m + '<a:ea typeface="' + (fontStack(tf) || escAttr(tf)) + '"/>';
      });
    });
  }
  function fixBullets(x) {
    x = x.replace(/<a:buChar char="([^"]*)"\s*\/>/g, function (m, c) {
      var u = BULLETS[c];
      return u ? '<a:buChar char="' + u + '"/>' : m;
    });
    return x.replace(/<a:buFont typeface="(Wingdings|Symbol|Webdings)"[^>]*\/>/g, '');
  }
  /* PowerPoint's default paragraph alignment is left. The preview library falls back to centre
     when a paragraph has no algn, and treats justified text as centre too; make both explicit. */
  function fixAlignXml(x) {
    var out = x.replace(/<a:pPr([^>]*)>/g, function (m, attrs) {
      if (!/\balgn=/.test(attrs)) return '<a:pPr algn="l"' + attrs + '>';
      return m.replace(/algn="(just|justLow|dist|thaiDist)"/, 'algn="l"');
    });
    return out.replace(/<a:p>(?!<a:pPr)/g, '<a:p><a:pPr algn="l"/>');
  }
  function spTreeInner(x) {
    var m = x.match(/<p:spTree>([\s\S]*)<\/p:spTree>/);
    return m ? m[1] : null;
  }
  /* top-level shapes of a slide tree, minus placeholders (those are the slide's own content) */
  function topShapes(inner) {
    var out = [], re = /<p:(sp|pic|graphicFrame|cxnSp|grpSp)\b/g, m;
    while ((m = re.exec(inner))) {
      var tag = m[1], start = m.index, i = m.index + m[0].length, depth = 1, end = -1;
      var closeRe = new RegExp('<(/?)p:' + tag + '\\b[^>]*?(/?)>', 'g');
      closeRe.lastIndex = i;
      var mm;
      while ((mm = closeRe.exec(inner))) {
        if (mm[1] === '/') { depth--; if (depth === 0) { end = mm.index + mm[0].length; break; } }
        else if (mm[2] !== '/') { depth++; }
      }
      if (end < 0) continue;
      var frag = inner.slice(start, end);
      re.lastIndex = end;
      if (/<p:ph\b/.test(frag)) continue;
      /* shapes that reference the master's own relationships cannot move into a slide */
      if (/r:(embed|link|id)="/.test(frag)) continue;
      out.push(frag);
    }
    return out;
  }
  function relTarget(rels, re) {
    if (!rels) return null;
    var m = rels.match(re);
    return m ? m[1] : null;
  }
  function preparePptx(lib, buf) {
    return lib.JSZip.loadAsync(buf).then(function (z) {
      var jobs = [];
      function txt(path) { var f = z.file(path); return f ? f.async('string') : Promise.resolve(null); }
      function relsFor(path) { return txt(path.replace(/\/([^/]+)$/, '/_rels/$1.rels')); }
      jobs.push(txt('[Content_Types].xml').then(function (ct) {
        if (!ct) return;
        var out = ct.replace(/<Override\b[^>]*\/>/g, function (m) {
          var pm = m.match(/PartName="([^"]+)"/);
          if (!pm) return m;
          return z.file(pm[1].replace(/^\//, '')) ? m : '';
        });
        if (out !== ct) z.file('[Content_Types].xml', out);
      }));
      var slideNames = [];
      z.forEach(function (path, file) {
        if (!file.dir && /^ppt\/slides\/slide\d+\.xml$/.test(path)) slideNames.push(path);
      });
      slideNames.forEach(function (sp) {
        jobs.push(Promise.all([txt(sp), relsFor(sp)]).then(function (r) {
          var sx = r[0], srels = r[1];
          if (!sx) return;
          var layT = relTarget(srels, /Target="([^"]*slideLayout\d+\.xml)"/);
          if (!layT) { z.file(sp, fixAlignXml(fixBullets(fixFonts(sx, '', '')))); return; }
          var lp = 'ppt/' + layT.replace('../', '');
          return Promise.all([txt(lp), relsFor(lp)]).then(function (r2) {
            var lx = r2[0], lrels = r2[1];
            var masT = relTarget(lrels, /Target="([^"]*slideMaster\d+\.xml)"/);
            var mp = masT ? 'ppt/' + masT.replace('../', '') : null;
            return Promise.all([mp ? txt(mp) : null, mp ? relsFor(mp) : null]).then(function (r3) {
              var mx = r3[0], mrels = r3[1], major = '', minor = '';
              var themeT = relTarget(mrels, /Target="([^"]*theme\d*\.xml)"/);
              var themeP = themeT ? 'ppt/' + themeT.replace('../', '') : null;
              return (themeP ? txt(themeP) : Promise.resolve(null)).then(function (tx) {
                if (tx) {
                  var a = tx.match(/<a:majorFont><a:latin typeface="([^"]*)"/);
                  var b = tx.match(/<a:minorFont><a:latin typeface="([^"]*)"/);
                  if (a) major = a[1];
                  if (b) minor = b[1];
                }
                var extra = [];
                if (mx) { var mi = spTreeInner(mx); if (mi) extra = extra.concat(topShapes(mi)); }
                if (lx) { var li = spTreeInner(lx); if (li) extra = extra.concat(topShapes(li)); }
                var out = fixAlignXml(fixBullets(fixFonts(sx, major, minor)));
                if (extra.length) out = out.replace('<p:spTree>', '<p:spTree>' + extra.join(''));
                z.file(sp, out);
                if (lx) z.file(lp, fixAlignXml(fixBullets(fixFonts(lx, major, minor))));
                if (mx) z.file(mp, fixAlignXml(fixBullets(fixFonts(mx, major, minor))));
              });
            });
          });
        }));
      });
      return Promise.all(jobs).then(function () { return z.generateAsync({ type: 'arraybuffer' }); });
    }).catch(function () { return buf; });
  }

  function renderPptx(buf) {
    return loadLib('pptx').then(function (lib) {
      return Promise.all([loadOfficeFonts(), readPptxSize(lib.JSZip, buf), preparePptx(lib, buf)]).then(function (r) {
        return [r[1], r[2]];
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
