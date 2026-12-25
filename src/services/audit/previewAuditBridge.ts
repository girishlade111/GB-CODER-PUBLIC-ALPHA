/**
 * Read-only rendered-DOM audit probe injected into sandboxed static `srcDoc`
 * previews (Phase 08 / Issue #164).
 *
 * Security invariants:
 * - Does NOTHING until the parent explicitly sends a valid `audit-request`
 *   message carrying `channel`, `version: 1`, `projectId`, and `runId`.
 * - Strictly read-only: never reads localStorage, cookies, form input values,
 *   password fields, or full raw HTML documents.
 * - Bounds DOM traversal and finding counts strictly.
 * - Never claims WCAG conformance or Lighthouse-equivalent scores.
 */
import { AUDIT_BRIDGE_CHANNEL, AUDIT_BRIDGE_VERSION } from './auditRules.ts';

export const PREVIEW_AUDIT_PROBE_SCRIPT = `<script data-gb-coder-audit-probe="1">
(function(){
  var CHANNEL = ${JSON.stringify(AUDIT_BRIDGE_CHANNEL)};
  var VERSION = ${JSON.stringify(AUDIT_BRIDGE_VERSION)};
  var MAX_NODES = 600;
  function trunc(s, n){ s = String(s || ''); return s.length > n ? s.slice(0, n) + '...' : s; }
  function parseColor(raw){
    if (!raw) return null;
    raw = raw.trim().toLowerCase();
    if (raw === 'transparent') return {r:0,g:0,b:0,a:0};
    var m = /^rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)(?:\\s*,\\s*([\\d.]+))?\\s*\\)$/.exec(raw);
    if (!m) return null;
    return {r:+m[1],g:+m[2],b:+m[3],a:m[4]!==undefined?+m[4]:1};
  }
  function lum(c){
    function ch(v){ v/=255; return v<=0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055,2.4); }
    return 0.2126*ch(c.r)+0.7152*ch(c.g)+0.0722*ch(c.b);
  }
  function ratio(fg, bg){
    if (!bg || bg.a < 1) return null;
    var a = fg.a + bg.a*(1-fg.a);
    if (a <= 0) return null;
    var r = (fg.r*fg.a + bg.r*bg.a*(1-fg.a))/a;
    var g = (fg.g*fg.a + bg.g*bg.a*(1-fg.a))/a;
    var b = (fg.b*fg.a + bg.b*bg.a*(1-fg.a))/a;
    var l1 = lum({r:r,g:g,b:b,a:1}), l2 = lum(bg);
    return Math.round(((Math.max(l1,l2)+0.05)/(Math.min(l1,l2)+0.05))*100)/100;
  }
  function selectorOf(el){
    if (el.id) return '#' + el.id;
    var tag = (el.tagName || '').toLowerCase();
    var cls = (el.className && typeof el.className === 'string') ? el.className.trim().split(/\\s+/)[0] : '';
    return cls ? tag + '.' + cls : tag;
  }
  function effectiveBg(el){
    var cur = el;
    while (cur && cur.nodeType === 1) {
      var st = getComputedStyle(cur);
      if (st.backgroundImage && st.backgroundImage !== 'none') return { ambiguous: true };
      var c = parseColor(st.backgroundColor);
      if (c && c.a >= 0.99) return { color: c };
      cur = cur.parentElement;
    }
    return { color: { r:255, g:255, b:255, a:1 } };
  }
  window.addEventListener('message', function(ev){
    if (!ev || !window.parent || window.parent === window || ev.source !== window.parent) return;
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.channel !== CHANNEL || d.version !== VERSION || d.type !== 'audit-request') return;
    if (typeof d.projectId !== 'string' || !d.projectId || typeof d.runId !== 'string' || !d.runId) return;
    var cats = Array.isArray(d.categories) ? d.categories : ['seo','accessibility','performance','html'];
    var hasCat = function(c){ return cats.indexOf(c) !== -1; };
    var maxF = Math.min(250, Math.max(20, Number(d.maxFindings) || 150));
    var findings = [];
    var metrics = [];
    var unavailable = [];
    var truncated = false;
    function push(item){
      if (findings.length >= maxF) { truncated = true; return; }
      item.id = item.ruleId + ':' + (item.selector || 'doc') + ':' + findings.length;
      item.projectId = d.projectId;
      item.runId = d.runId;
      findings.push(item);
    }
    try {
      if (hasCat('accessibility')) {
        var nodes = document.querySelectorAll('p,span,a,button,label,h1,h2,h3,h4,h5,h6,li,td,th');
        var count = Math.min(nodes.length, MAX_NODES);
        var checkedAmbiguous = 0;
        for (var i = 0; i < count; i++) {
          var el = nodes[i];
          var txt = (el.textContent || '').trim();
          if (!txt || el.children.length > 0) continue;
          var st = getComputedStyle(el);
          if (st.display === 'none' || st.visibility === 'hidden' || +st.opacity === 0) continue;
          var fg = parseColor(st.color);
          var bgInfo = effectiveBg(el);
          if (bgInfo.ambiguous) {
            if (checkedAmbiguous < 3) {
              checkedAmbiguous++;
              push({
                ruleId: 'a11y-contrast-manual',
                category: 'accessibility',
                severity: 'manual',
                classification: 'manual-review',
                title: 'Text contrast over image or gradient requires manual review',
                explanation: 'Automated contrast calculation cannot reliably measure layered gradients or background images.',
                evidence: trunc(selectorOf(el) + ': "' + txt + '"', 140),
                recommendation: 'Verify text remains readable (>=4.5:1 normal, >=3.0:1 large) across the background.',
                selector: selectorOf(el)
              });
            }
            continue;
          }
          if (fg && bgInfo.color) {
            var cr = ratio(fg, bgInfo.color);
            var fs = parseFloat(st.fontSize) || 16;
            var fw = parseInt(st.fontWeight, 10) || 400;
            var isLarge = fs >= 24 || (fs >= 18.66 && fw >= 700);
            var threshold = isLarge ? 3.0 : 4.5;
            if (cr !== null && cr < threshold) {
              push({
                ruleId: 'a11y-low-contrast',
                category: 'accessibility',
                severity: 'warning',
                classification: 'measured',
                title: 'Low text contrast (' + cr + ':1, min ' + threshold + ':1)',
                explanation: 'Measured computed foreground/background contrast is below WCAG AA guidance.',
                evidence: trunc(selectorOf(el) + ' "' + txt + '" color=' + st.color + ' bg=' + 'rgb(' + bgInfo.color.r + ',' + bgInfo.color.g + ',' + bgInfo.color.b + ')', 180),
                recommendation: 'Increase foreground/background contrast to at least ' + threshold + ':1.',
                selector: selectorOf(el)
              });
            }
          }
        }
      }
      if (hasCat('performance')) {
        if (typeof performance !== 'undefined' && performance.getEntriesByType) {
          var nav = performance.getEntriesByType('navigation')[0];
          if (nav) {
            metrics.push({ id: 'dom-content-loaded', label: 'DOM Content Loaded', value: Math.round(nav.domContentLoadedEventEnd), unit: 'ms', classification: 'measured' });
            metrics.push({ id: 'load-event', label: 'Load Event End', value: Math.round(nav.loadEventEnd), unit: 'ms', classification: 'measured' });
          } else {
            unavailable.push('Navigation timing unavailable inside this sandboxed srcDoc preview.');
          }
          var paints = performance.getEntriesByType('paint') || [];
          var fcp = null;
          for (var p = 0; p < paints.length; p++) {
            if (paints[p].name === 'first-contentful-paint') fcp = paints[p];
          }
          if (fcp) {
            metrics.push({ id: 'fcp', label: 'First Contentful Paint', value: Math.round(fcp.startTime), unit: 'ms', classification: 'measured' });
          } else {
            metrics.push({ id: 'fcp', label: 'First Contentful Paint', value: null, unit: 'ms', classification: 'unavailable', note: 'Not reported for this preview context.' });
          }
          var res = performance.getEntriesByType('resource') || [];
          metrics.push({ id: 'resource-count', label: 'Subresource Count', value: res.length, unit: 'items', classification: 'measured' });
          var transferSum = 0, blocked = 0;
          for (var r = 0; r < res.length; r++) {
            if (res[r].transferSize > 0) transferSum += res[r].transferSize;
            else blocked++;
          }
          if (res.length > 0 && blocked === res.length) {
            metrics.push({ id: 'transfer-size', label: 'Transfer Size', value: null, unit: 'KB', classification: 'unavailable', note: 'Blocked by cross-origin timing or inlined srcDoc resources.' });
          } else {
            metrics.push({ id: 'transfer-size', label: 'Transfer Size', value: Math.round(transferSum / 1024), unit: 'KB', classification: 'measured' });
          }
          metrics.push({ id: 'lcp', label: 'Largest Contentful Paint', value: null, unit: 'ms', classification: 'unavailable', note: 'Requires live observer over cold load in supported origin.' });
          metrics.push({ id: 'cls', label: 'Cumulative Layout Shift', value: null, unit: 'score', classification: 'unavailable', note: 'Requires live LayoutShift observer over session.' });
        } else {
          unavailable.push('Performance API unavailable in preview context.');
        }
      }
      if (hasCat('html')) {
        var domIds = {};
        var allWithId = document.querySelectorAll('[id]');
        for (var j = 0; j < Math.min(allWithId.length, MAX_NODES); j++) {
          var idVal = allWithId[j].id;
          if (!idVal) continue;
          if (domIds[idVal]) {
            push({
              ruleId: 'rendered-duplicate-id',
              category: 'html',
              severity: 'error',
              classification: 'measured',
              title: 'Duplicate rendered ID "' + idVal + '"',
              explanation: 'Multiple elements in the live DOM share the same id attribute.',
              evidence: 'id="' + idVal + '"',
              recommendation: 'Ensure every rendered element has a unique id.',
              selector: '#' + idVal
            });
          } else {
            domIds[idVal] = true;
          }
        }
      }
      if (window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
        var logicalW = Number(window.innerWidth) || 0;
        var logicalH = Number(window.innerHeight) || 0;
        window.parent.postMessage({
          channel: CHANNEL,
          version: VERSION,
          type: 'audit-result',
          projectId: d.projectId,
          runId: d.runId,
          findings: findings,
          metrics: metrics,
          unavailableNotes: unavailable,
          truncated: truncated,
          viewport: (logicalW > 0 && logicalH > 0) ? { width: Math.round(logicalW), height: Math.round(logicalH) } : undefined
        }, '*');
      }
    } catch (err) {
      if (window.parent && window.parent !== window && typeof window.parent.postMessage === 'function') {
        window.parent.postMessage({
          channel: CHANNEL,
          version: VERSION,
          type: 'audit-result',
          projectId: d.projectId,
          runId: d.runId,
          findings: [],
          metrics: [],
          unavailableNotes: ['Preview audit probe error: ' + trunc(err && err.message, 120)],
          truncated: false
        }, '*');
      }
    }
  });
})();
</script>`;
