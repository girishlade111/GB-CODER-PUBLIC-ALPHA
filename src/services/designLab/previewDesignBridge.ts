/**
 * Authorized Preview Localization Stress & Accessibility Walkthrough Bridge
 * (Fast-Track Batch 02: Issues #74 & #73).
 *
 * Security invariants:
 * - Strictly checks `ev.source === window.parent`, channel, version, projectId,
 *   and runId before executing any preview operation.
 * - Never reads form input values, password values, cookies, or localStorage.
 * - Never mutates script/style source text or editable project files.
 * - All localization and highlight mutations are strictly reversible in-memory.
 * - Never claims full WCAG certification or browser accessibility tree parity.
 */

export const DESIGN_BRIDGE_CHANNEL = 'gb-coder-design-lab-bridge' as const;
export const DESIGN_BRIDGE_VERSION = 1 as const;

export interface LocalizationStressConfig {
  enabled: boolean;
  expansionPercent: number; // 0 .. 200
  pseudoLocalize: boolean;
  rtl: boolean;
  longWordStress?: boolean;
  multilineStress?: boolean;
}

export const DEFAULT_LOCALIZATION_CONFIG: Readonly<LocalizationStressConfig> = {
  enabled: false,
  expansionPercent: 35,
  pseudoLocalize: true,
  rtl: false,
  longWordStress: false,
  multilineStress: false,
};

export interface OverflowFinding {
  selector: string;
  textPreview: string;
  kind: 'horizontal-clip' | 'vertical-clip' | 'viewport-overflow';
  classification: 'measured' | 'heuristic';
  scrollWidth: number;
  clientWidth: number;
  scrollHeight: number;
  clientHeight: number;
}

export interface FocusableElementInfo {
  index: number;
  selector: string;
  tag: string;
  role: string;
  roleSource: 'observed' | 'heuristic';
  accessibleName: string;
  nameSource: 'observed' | 'heuristic' | 'missing';
  tabIndex: number;
  disabled: boolean;
  visible: boolean;
  issues: string[];
}

export interface A11yIssueDetail {
  code: 'missing-accessible-name' | 'positive-tabindex' | 'missing-alt' | 'heading-skip' | 'low-contrast';
  category: 'name-role' | 'keyboard' | 'images' | 'headings' | 'contrast';
  severity: 'error' | 'warning';
  selector: string;
  message: string;
  remediation: string;
  classification: 'observed' | 'heuristic';
}

export interface A11yWalkthroughReport {
  runId: string;
  elements: FocusableElementInfo[];
  missingLabelCount: number;
  positiveTabIndexCount: number;
  missingAltCount?: number;
  headingSkipCount?: number;
  lowContrastCount?: number;
  findings?: A11yIssueDetail[];
  disclaimer: string;
}

const PSEUDO_MAP: Record<string, string> = {
  a: 'á', b: 'ƀ', c: 'ç', d: 'ď', e: 'é', f: 'ƒ', g: 'ğ', h: 'ĥ',
  i: 'í', j: 'ĵ', k: 'ķ', l: 'ĺ', m: 'ṁ', n: 'ñ', o: 'ó', p: 'þ',
  q: 'ɋ', r: 'ř', s: 'ş', t: 'ť', u: 'ú', v: 'ṽ', w: 'ŵ', x: 'ẋ',
  y: 'ý', z: 'ž',
  A: 'Á', B: 'Ɓ', C: 'Ç', D: 'Ď', E: 'É', F: 'Ƒ', G: 'Ğ', H: 'Ĥ',
  I: 'Í', J: 'Ĵ', K: 'Ķ', L: 'Ĺ', M: 'Ṁ', N: 'Ñ', O: 'Ó', P: 'Þ',
  Q: 'Ɋ', R: 'Ř', S: 'Ş', T: 'Ť', U: 'Ú', V: 'Ṽ', W: 'Ŵ', X: 'Ẋ',
  Y: 'Ý', Z: 'Ž',
};

/** Pure helper exported for unit testing and preview parity. */
export function pseudoLocalizeText(
  raw: string,
  expansionPercent: number,
  pseudoLocalize: boolean,
): string {
  const trimmed = raw.trim();
  if (!trimmed) return raw;
  const pct = Math.max(0, Math.min(200, Number(expansionPercent) || 0));
  const lead = raw.slice(0, raw.indexOf(trimmed));
  const trail = raw.slice(raw.indexOf(trimmed) + trimmed.length);
  const transformed = pseudoLocalize
    ? Array.from(trimmed, (ch) => PSEUDO_MAP[ch] ?? ch).join('')
    : trimmed;
  const extraCount = pct > 0 ? Math.max(1, Math.round((trimmed.length * pct) / 100)) : 0;
  const pad = extraCount > 0 ? ` ${'·'.repeat(Math.min(48, extraCount))}` : '';
  const body = pseudoLocalize ? `[${transformed}${pad}]` : `${transformed}${pad}`;
  return `${lead}${body}${trail}`;
}

export const PREVIEW_DESIGN_LAB_PROBE_SCRIPT = `<script data-gb-coder-design-probe="1">
(function(){
  var CHANNEL = ${JSON.stringify(DESIGN_BRIDGE_CHANNEL)};
  var VERSION = ${JSON.stringify(DESIGN_BRIDGE_VERSION)};
  var PSEUDO = ${JSON.stringify(PSEUDO_MAP)};
  var origTextNodes = new WeakMap();
  var touchedNodes = [];
  var origDir = null;
  var origLang = null;
  var hlEl = null;

  function trunc(s, n){ s = String(s || ''); return s.length > n ? s.slice(0, n) + '...' : s; }
  function selOf(el){
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + el.id;
    var tag = (el.tagName || '').toLowerCase();
    var cls = (el.className && typeof el.className === 'string') ? el.className.trim().split(/\\s+/)[0] : '';
    return cls ? tag + '.' + cls : tag;
  }
  function pseudoOne(raw, pct, doPseudo, longWord, multiline){
    var trimmed = raw.trim();
    if (!trimmed) return raw;
    var idx = raw.indexOf(trimmed);
    var lead = raw.slice(0, idx);
    var trail = raw.slice(idx + trimmed.length);
    var body = trimmed;
    if (doPseudo) {
      var out = '';
      for (var i = 0; i < trimmed.length; i++) {
        var ch = trimmed.charAt(i);
        out += PSEUDO[ch] || ch;
      }
      body = out;
    }
    var extra = pct > 0 ? Math.max(1, Math.round((trimmed.length * pct) / 100)) : 0;
    var pad = extra > 0 ? ' ' + new Array(Math.min(48, extra) + 1).join('\\u00b7') : '';
    var stressSuffix = '';
    if (longWord) stressSuffix += ' SupercalifragilisticexpialidociousTranslationStressToken';
    if (multiline) stressSuffix += ' / Line2 ' + body;
    return lead + (doPseudo ? '[' + body + pad + stressSuffix + ']' : body + pad + stressSuffix) + trail;
  }
  function restoreI18n(){
    for (var i = 0; i < touchedNodes.length; i++) {
      var node = touchedNodes[i];
      if (origTextNodes.has(node)) {
        node.nodeValue = origTextNodes.get(node);
        origTextNodes.delete(node);
      }
    }
    touchedNodes = [];
    if (origDir !== null) {
      if (origDir) document.documentElement.setAttribute('dir', origDir);
      else document.documentElement.removeAttribute('dir');
      origDir = null;
    }
    if (origLang !== null) {
      if (origLang) document.documentElement.setAttribute('lang', origLang);
      else document.documentElement.removeAttribute('lang');
      origLang = null;
    }
  }
  function measureOverflows(){
    var findings = [];
    var els = document.querySelectorAll('button,a,label,h1,h2,h3,h4,h5,h6,p,span,li,div');
    var vw = window.innerWidth || document.documentElement.clientWidth || 0;
    var max = Math.min(els.length, 300);
    for (var i = 0; i < max && findings.length < 40; i++) {
      var el = els[i];
      if (el.getAttribute('data-gb-a11y-overlay')) continue;
      var st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      var txt = (el.textContent || '').trim();
      if (!txt) continue;
      var sw = el.scrollWidth, cw = el.clientWidth;
      var sh = el.scrollHeight, ch = el.clientHeight;
      var rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) continue;
      if (cw > 0 && sw > cw + 2 && (st.overflowX === 'hidden' || st.overflowX === 'clip' || st.textOverflow === 'ellipsis' || el.tagName === 'BUTTON')) {
        findings.push({
          selector: selOf(el),
          textPreview: trunc(txt, 60),
          kind: 'horizontal-clip',
          classification: 'measured',
          scrollWidth: Math.round(sw),
          clientWidth: Math.round(cw),
          scrollHeight: Math.round(sh),
          clientHeight: Math.round(ch)
        });
      } else if (ch > 0 && sh > ch + 2 && (st.overflowY === 'hidden' || st.overflowY === 'clip')) {
        findings.push({
          selector: selOf(el),
          textPreview: trunc(txt, 60),
          kind: 'vertical-clip',
          classification: 'measured',
          scrollWidth: Math.round(sw),
          clientWidth: Math.round(cw),
          scrollHeight: Math.round(sh),
          clientHeight: Math.round(ch)
        });
      } else if (vw > 0 && (rect.right > vw + 2 || rect.left < -2)) {
        findings.push({
          selector: selOf(el),
          textPreview: trunc(txt, 60),
          kind: 'viewport-overflow',
          classification: 'measured',
          scrollWidth: Math.round(rect.width),
          clientWidth: Math.round(vw),
          scrollHeight: Math.round(rect.height),
          clientHeight: Math.round(window.innerHeight || 0)
        });
      }
    }
    return findings;
  }
  function clearHighlight(){
    if (hlEl) {
      hlEl.remove();
      hlEl = null;
    }
  }
  function highlightElement(el){
    clearHighlight();
    if (!el || !el.getBoundingClientRect) return;
    try { el.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) {}
    var r = el.getBoundingClientRect();
    hlEl = document.createElement('div');
    hlEl.setAttribute('data-gb-a11y-overlay', '1');
    hlEl.setAttribute('aria-hidden', 'true');
    hlEl.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:3px solid #2563eb;background:rgba(37,99,235,0.12);border-radius:3px;left:' +
      Math.max(0, r.left - 2) + 'px;top:' + Math.max(0, r.top - 2) + 'px;width:' +
      Math.max(12, r.width + 4) + 'px;height:' + Math.max(12, r.height + 4) + 'px;';
    document.body.appendChild(hlEl);
  }
  function getFocusableList(){
    var q = 'a[href],button,input:not([type="hidden"]),select,textarea,[tabindex],[role="button"],[role="link"]';
    var raw = document.querySelectorAll(q);
    var out = [];
    for (var i = 0; i < raw.length && out.length < 150; i++) {
      var el = raw[i];
      if (el.getAttribute('data-gb-a11y-overlay')) continue;
      out.push(el);
    }
    return out;
  }
  function inspectElement(el, idx){
    var tag = (el.tagName || '').toLowerCase();
    var explicitRole = el.getAttribute('role');
    var role = explicitRole || (tag === 'a' ? 'link' : tag === 'button' ? 'button' : tag === 'input' ? (el.getAttribute('type') === 'checkbox' ? 'checkbox' : 'textbox') : tag === 'select' ? 'combobox' : tag === 'textarea' ? 'textbox' : tag);
    var roleSource = explicitRole ? 'observed' : 'heuristic';
    var ariaLabel = el.getAttribute('aria-label');
    var labelledBy = el.getAttribute('aria-labelledby');
    var labelText = '';
    if (ariaLabel && ariaLabel.trim()) {
      labelText = ariaLabel.trim();
    } else if (labelledBy) {
      var refEl = document.getElementById(labelledBy.trim().split(/\\s+/)[0]);
      if (refEl && refEl.textContent) labelText = refEl.textContent.trim();
    }
    var nameSource = labelText ? 'observed' : 'missing';
    if (!labelText && el.id) {
      var lbl = document.querySelector('label[for="' + el.id.replace(/"/g, '') + '"]');
      if (lbl && lbl.textContent && lbl.textContent.trim()) {
        labelText = lbl.textContent.trim();
        nameSource = 'observed';
      }
    }
    if (!labelText && el.closest && el.closest('label')) {
      var parentLbl = el.closest('label').textContent || '';
      if (parentLbl.trim()) {
        labelText = parentLbl.trim();
        nameSource = 'heuristic';
      }
    }
    if (!labelText && (tag === 'button' || tag === 'a')) {
      var t = (el.textContent || '').trim();
      if (t) { labelText = t; nameSource = 'heuristic'; }
      else {
        var img = el.querySelector('img[alt]');
        if (img && img.getAttribute('alt')) { labelText = img.getAttribute('alt').trim(); nameSource = 'heuristic'; }
      }
    }
    var st = getComputedStyle(el);
    var visible = st.display !== 'none' && st.visibility !== 'hidden' && el.getBoundingClientRect().width > 0;
    var issues = [];
    if (!labelText) issues.push('missing-accessible-name');
    var ti = typeof el.tabIndex === 'number' ? el.tabIndex : 0;
    if (ti > 0) issues.push('positive-tabindex');
    return {
      index: idx,
      selector: selOf(el),
      tag: tag,
      role: role,
      roleSource: roleSource,
      accessibleName: trunc(labelText, 80),
      nameSource: nameSource,
      tabIndex: ti,
      disabled: Boolean(el.disabled),
      visible: visible,
      issues: issues
    };
  }

  function parseRgb(str){
    if (!str) return null;
    var m = /rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)(?:\\s*,\\s*([\\d.]+))?\\s*\\)/.exec(str);
    if (!m) return null;
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  }
  function relLum(c){
    var arr = [c.r, c.g, c.b].map(function(v){
      v = v / 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * arr[0] + 0.7152 * arr[1] + 0.0722 * arr[2];
  }
  function contrastRatio(c1, c2){
    var l1 = relLum(c1), l2 = relLum(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  function effectiveBg(el){
    var cur = el;
    while (cur && cur.nodeType === 1) {
      var bg = parseRgb(getComputedStyle(cur).backgroundColor);
      if (bg && bg.a >= 0.85) return bg;
      cur = cur.parentElement;
    }
    return { r: 255, g: 255, b: 255, a: 1 };
  }
  function collectExtraFindings(){
    var findings = [];
    var missingAlt = 0;
    var imgs = document.querySelectorAll('img');
    for (var i = 0; i < imgs.length && i < 100; i++) {
      var img = imgs[i];
      if (!img.hasAttribute('alt')) {
        missingAlt++;
        findings.push({
          code: 'missing-alt',
          category: 'images',
          severity: 'error',
          selector: selOf(img),
          message: 'Image element is missing an alt attribute.',
          remediation: 'Add a descriptive alt="..." attribute, or alt="" if purely decorative.',
          classification: 'observed'
        });
      }
    }
    var headingSkips = 0;
    var lastLevel = 0;
    var headings = document.querySelectorAll('h1,h2,h3,h4,h5,h6');
    for (var h = 0; h < headings.length && h < 100; h++) {
      var lvl = Number(headings[h].tagName.charAt(1)) || 0;
      if (lastLevel > 0 && lvl > lastLevel + 1) {
        headingSkips++;
        findings.push({
          code: 'heading-skip',
          category: 'headings',
          severity: 'warning',
          selector: selOf(headings[h]),
          message: 'Heading level skipped from h' + lastLevel + ' to h' + lvl + '.',
          remediation: 'Use sequential heading levels (h' + (lastLevel + 1) + ') for clear document structure.',
          classification: 'observed'
        });
      }
      lastLevel = lvl;
    }
    var lowContrast = 0;
    var textEls = document.querySelectorAll('h1,h2,h3,h4,p,a,button,label');
    for (var t = 0; t < textEls.length && t < 120 && lowContrast < 15; t++) {
      var te = textEls[t];
      if (te.getAttribute('data-gb-a11y-overlay')) continue;
      if (!(te.textContent || '').trim()) continue;
      var st = getComputedStyle(te);
      if (st.display === 'none' || st.visibility === 'hidden') continue;
      var fg = parseRgb(st.color);
      var bg = effectiveBg(te);
      if (fg && bg) {
        var cr = contrastRatio(fg, bg);
        var fs = parseFloat(st.fontSize) || 14;
        var minCr = fs >= 24 ? 3.0 : 4.5;
        if (cr < minCr) {
          lowContrast++;
          findings.push({
            code: 'low-contrast',
            category: 'contrast',
            severity: 'warning',
            selector: selOf(te),
            message: 'Measured contrast ~' + cr.toFixed(2) + ':1 (below ' + minCr + ':1 threshold; excludes gradients/images).',
            remediation: 'Increase foreground/background luminance contrast to at least ' + minCr + ':1.',
            classification: 'heuristic'
          });
        }
      }
    }
    return { findings: findings, missingAlt: missingAlt, headingSkips: headingSkips, lowContrast: lowContrast };
  }

  window.addEventListener('message', function(ev){
    if (!ev || !window.parent || window.parent === window || ev.source !== window.parent) return;
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.channel !== CHANNEL || d.version !== VERSION) return;
    if (typeof d.projectId !== 'string' || !d.projectId || typeof d.runId !== 'string' || !d.runId) return;

    if (d.type === 'i18n-apply') {
      clearHighlight();
      restoreI18n();
      var pct = Math.max(0, Math.min(200, Number(d.expansionPercent) || 0));
      var doPseudo = Boolean(d.pseudoLocalize);
      var doRtl = Boolean(d.rtl);
      var doLongWord = Boolean(d.longWordStress);
      var doMultiline = Boolean(d.multilineStress);
      if (origDir === null) origDir = document.documentElement.getAttribute('dir') || '';
      if (origLang === null) origLang = document.documentElement.getAttribute('lang') || '';
      if (doRtl) document.documentElement.setAttribute('dir', 'rtl');
      var walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT, null);
      var node;
      var count = 0;
      while ((node = walker.nextNode()) && count < 400) {
        var parent = node.parentElement;
        if (!parent) continue;
        var pt = parent.tagName;
        if (pt === 'SCRIPT' || pt === 'STYLE' || pt === 'NOSCRIPT' || pt === 'TEXTAREA' || pt === 'INPUT' || pt === 'CODE' || pt === 'PRE' || pt === 'KBD' || pt === 'SAMP') continue;
        if (parent.closest && parent.closest('[data-gb-a11y-overlay],code,pre,kbd,samp,[contenteditable="true"]')) continue;
        var val = node.nodeValue || '';
        if (!val.trim()) continue;
        origTextNodes.set(node, val);
        touchedNodes.push(node);
        node.nodeValue = pseudoOne(val, pct, doPseudo, doLongWord, doMultiline);
        count++;
      }
      window.parent.postMessage({
        channel: CHANNEL,
        version: VERSION,
        type: 'i18n-result',
        projectId: d.projectId,
        runId: d.runId,
        dir: document.documentElement.getAttribute('dir') || 'ltr',
        transformedCount: count,
        findings: measureOverflows()
      }, '*');
      return;
    }

    if (d.type === 'i18n-highlight') {
      var selector = typeof d.selector === 'string' ? d.selector : '';
      try {
        var target = selector ? document.querySelector(selector) : null;
        if (target) highlightElement(target);
        else clearHighlight();
      } catch (e) {
        clearHighlight();
      }
      return;
    }

    if (d.type === 'i18n-reset') {
      clearHighlight();
      restoreI18n();
      window.parent.postMessage({
        channel: CHANNEL,
        version: VERSION,
        type: 'i18n-reset-done',
        projectId: d.projectId,
        runId: d.runId,
        dir: document.documentElement.getAttribute('dir') || 'ltr'
      }, '*');
      return;
    }

    if (d.type === 'a11y-walkthrough') {
      var list = getFocusableList();
      var info = [];
      var missing = 0;
      var posTi = 0;
      var findings = [];
      for (var i = 0; i < list.length; i++) {
        var rec = inspectElement(list[i], i);
        if (rec.nameSource === 'missing') {
          missing++;
          findings.push({
            code: 'missing-accessible-name',
            category: 'name-role',
            severity: 'error',
            selector: rec.selector,
            message: 'Interactive <' + rec.tag + '> is missing an accessible name.',
            remediation: 'Add visible label text, a matching <label for="...">, or aria-label.',
            classification: 'observed'
          });
        }
        if (rec.tabIndex > 0) {
          posTi++;
          findings.push({
            code: 'positive-tabindex',
            category: 'keyboard',
            severity: 'warning',
            selector: rec.selector,
            message: 'Positive tabindex="' + rec.tabIndex + '" disrupts natural DOM focus order.',
            remediation: 'Replace with tabindex="0" or native semantic ordering.',
            classification: 'observed'
          });
        }
        info.push(rec);
      }
      var extra = collectExtraFindings();
      findings = findings.concat(extra.findings);
      window.parent.postMessage({
        channel: CHANNEL,
        version: VERSION,
        type: 'a11y-result',
        projectId: d.projectId,
        runId: d.runId,
        elements: info,
        missingLabelCount: missing,
        positiveTabIndexCount: posTi,
        missingAltCount: extra.missingAlt,
        headingSkipCount: extra.headingSkips,
        lowContrastCount: extra.lowContrast,
        findings: findings,
        disclaimer: 'Automated heuristic + observed DOM checks only. Not WCAG certification or full browser accessibility tree parity. Contrast excludes background images/gradients.'
      }, '*');
      return;
    }

    if (d.type === 'a11y-highlight') {
      var focusables = getFocusableList();
      var idx = Number(d.index);
      if (idx >= 0 && idx < focusables.length) highlightElement(focusables[idx]);
      else clearHighlight();
      return;
    }

    if (d.type === 'a11y-clear') {
      clearHighlight();
      return;
    }
  });
})();
</script>`;
