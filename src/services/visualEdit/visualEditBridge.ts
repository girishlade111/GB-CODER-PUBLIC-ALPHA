/**
 * Secure Visual Edit Preview Bridge & Injected Probe Script (Phase 10 / #154).
 *
 * Security invariants:
 * - Sandbox remains `allow-scripts` (NO `allow-same-origin`).
 * - Probe does nothing until parent explicitly enables inspect mode with
 *   `{ channel, version, type: 'inspect-enable', projectId, sessionId, revision }`.
 * - Every inbound message is validated strictly against event.source, origin,
 *   projectId, sessionId, revision, payload size (64 KB), and field allowlists.
 * - Strictly read-only metadata reporting. Never transmits input values,
 *   passwords, cookies, localStorage, env vars, credentials, or raw DOM dumps.
 * - Never executes arbitrary user-provided scripts.
 */
import {
  ALLOWED_VISUAL_CSS_PROPERTIES,
  MAX_VISUAL_EDIT_PAYLOAD_BYTES,
  MAX_VISUAL_EDIT_TEXT_LEN,
  VISUAL_EDIT_CHANNEL,
  VISUAL_EDIT_VERSION,
  type AncestorBreadcrumb,
  type VisualCssProperty,
  type VisualEditBridgeMessage,
} from './visualEditTypes.ts';
import { isAllowedCssProperty, validateCssValue } from './cssPatcher.ts';

function trunc(raw: unknown, max = MAX_VISUAL_EDIT_TEXT_LEN): string {
  const s = typeof raw === 'string' ? raw : '';
  return s.length > max ? s.slice(0, max) : s;
}

const ALLOWED_PROP_SET = new Set<string>(ALLOWED_VISUAL_CSS_PROPERTIES);

export interface VisualEditValidationContext {
  expectedSource: unknown;
  expectedOrigin?: string | null;
  expectedProjectId: string;
  expectedSessionId: string;
  expectedRevision: string;
}

export function validateVisualEditMessage(
  event: { source: unknown; origin: string; data: unknown },
  ctx: VisualEditValidationContext,
): { ok: true; message: VisualEditBridgeMessage } | { ok: false; reason: string } {
  if (!ctx.expectedSource || event.source !== ctx.expectedSource) {
    return { ok: false, reason: 'Message source does not match the active preview iframe.' };
  }
  const expectedOrigin = ctx.expectedOrigin ?? 'null';
  if (event.origin !== expectedOrigin) {
    return { ok: false, reason: `Unexpected message origin "${event.origin}".` };
  }
  if (!event.data || typeof event.data !== 'object') {
    return { ok: false, reason: 'Message payload must be an object.' };
  }

  let sizeBytes = 0;
  try {
    sizeBytes = JSON.stringify(event.data).length;
  } catch {
    return { ok: false, reason: 'Message payload could not be serialized safely.' };
  }
  if (sizeBytes > MAX_VISUAL_EDIT_PAYLOAD_BYTES) {
    return { ok: false, reason: 'Visual edit message exceeds payload size limit.' };
  }

  const raw = event.data as Record<string, unknown>;
  if (raw.channel !== VISUAL_EDIT_CHANNEL || raw.version !== VISUAL_EDIT_VERSION) {
    return { ok: false, reason: 'Invalid visual edit bridge channel or version.' };
  }
  if (raw.projectId !== ctx.expectedProjectId) {
    return { ok: false, reason: 'Rejected cross-project visual edit message.' };
  }
  if (raw.sessionId !== ctx.expectedSessionId) {
    return { ok: false, reason: 'Rejected stale preview session message.' };
  }
  if (raw.revision !== ctx.expectedRevision) {
    return { ok: false, reason: 'Rejected stale preview revision message.' };
  }

  if (raw.type === 'inspect-exited') {
    return {
      ok: true,
      message: {
        channel: VISUAL_EDIT_CHANNEL,
        version: VISUAL_EDIT_VERSION,
        type: 'inspect-exited',
        projectId: ctx.expectedProjectId,
        sessionId: ctx.expectedSessionId,
        revision: ctx.expectedRevision,
      },
    };
  }

  if (raw.type !== 'element-selected' || !raw.element || typeof raw.element !== 'object') {
    return { ok: false, reason: 'Unsupported or malformed visual edit message type.' };
  }

  const el = raw.element as Record<string, unknown>;
  const tagName = trunc(el.tagName, 40).toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!tagName) {
    return { ok: false, reason: 'Selected element missing valid tagName.' };
  }

  const markerId =
    typeof el.markerId === 'string' && /^ve-\d+$/.test(el.markerId) ? el.markerId : null;
  const id = trunc(el.id, 80).replace(/[^a-zA-Z0-9_-]/g, '');
  const classes = Array.isArray(el.classes)
    ? el.classes
        .slice(0, 20)
        .filter((c): c is string => typeof c === 'string')
        .map((c) => trunc(c, 60).replace(/[^a-zA-Z0-9_-]/g, ''))
        .filter(Boolean)
    : [];

  const ancestors: AncestorBreadcrumb[] = Array.isArray(el.ancestors)
    ? el.ancestors.slice(0, 12).flatMap((item) => {
        if (!item || typeof item !== 'object') return [];
        const a = item as Record<string, unknown>;
        const aTag = trunc(a.tagName, 32).toLowerCase().replace(/[^a-z0-9-]/g, '');
        if (!aTag) return [];
        return [{
          tagName: aTag,
          id: typeof a.id === 'string' ? trunc(a.id, 60).replace(/[^a-zA-Z0-9_-]/g, '') : undefined,
          classes: Array.isArray(a.classes)
            ? a.classes.slice(0, 6).filter((c): c is string => typeof c === 'string').map((c) => trunc(c, 40))
            : [],
          markerId: typeof a.markerId === 'string' && /^ve-\d+$/.test(a.markerId) ? a.markerId : undefined,
        }];
      })
    : [];

  const computedStyles: Partial<Record<VisualCssProperty, string>> = {};
  if (el.computedStyles && typeof el.computedStyles === 'object') {
    for (const [k, v] of Object.entries(el.computedStyles as Record<string, unknown>)) {
      if (!ALLOWED_PROP_SET.has(k) || typeof v !== 'string') continue;
      computedStyles[k as VisualCssProperty] = trunc(v, 100);
    }
  }

  const rawVp = el.logicalViewport as { width?: unknown; height?: unknown } | undefined;
  const logicalViewport =
    rawVp &&
    typeof rawVp.width === 'number' &&
    Number.isFinite(rawVp.width) &&
    rawVp.width > 0 &&
    typeof rawVp.height === 'number' &&
    Number.isFinite(rawVp.height) &&
    rawVp.height > 0
      ? { width: Math.round(rawVp.width), height: Math.round(rawVp.height) }
      : null;

  return {
    ok: true,
    message: {
      channel: VISUAL_EDIT_CHANNEL,
      version: VISUAL_EDIT_VERSION,
      type: 'element-selected',
      projectId: ctx.expectedProjectId,
      sessionId: ctx.expectedSessionId,
      revision: ctx.expectedRevision,
      element: {
        markerId,
        tagName,
        id,
        classes,
        inlineStyle: trunc(el.inlineStyle, 400),
        ancestors,
        computedStyles,
        logicalViewport,
      },
    },
  };
}

/**
 * Validates staged style map before sending temporary preview updates to iframe.
 */
export function sanitizeStagedStyleMap(
  styles: Record<string, string>,
): Record<string, string> {
  const safe: Record<string, string> = {};
  for (const [prop, val] of Object.entries(styles)) {
    if (!isAllowedCssProperty(prop)) continue;
    const check = validateCssValue(prop, val);
    if (check.ok) safe[prop] = check.value;
  }
  return safe;
}

export const PREVIEW_VISUAL_EDIT_PROBE_SCRIPT = `<script data-gb-coder-visual-edit-probe="1">
(function(){
  var CHANNEL = ${JSON.stringify(VISUAL_EDIT_CHANNEL)};
  var VERSION = ${JSON.stringify(VISUAL_EDIT_VERSION)};
  var PROPS = ${JSON.stringify([...ALLOWED_VISUAL_CSS_PROPERTIES])};
  var active = false;
  var session = null;
  var overlay = null;
  var selectedEl = null;
  var origInlineMap = new Map();
  var lastMove = 0;

  function ensureOverlay(color){
    if (overlay && overlay.parentNode) {
      overlay.style.borderColor = color || '#0078d4';
      return overlay;
    }
    overlay = document.createElement('div');
    overlay.setAttribute('data-gb-ve-overlay', '1');
    overlay.style.position = 'fixed';
    overlay.style.pointerEvents = 'none';
    overlay.style.zIndex = '2147483647';
    overlay.style.border = '2px solid ' + (color || '#0078d4');
    overlay.style.background = 'rgba(0, 120, 212, 0.12)';
    overlay.style.boxSizing = 'border-box';
    overlay.style.display = 'none';
    overlay.style.borderRadius = '2px';
    document.documentElement.appendChild(overlay);
    return overlay;
  }

  function hideOverlay(){
    if (overlay) overlay.style.display = 'none';
  }

  function positionOverlay(el){
    if (!el || !el.getBoundingClientRect || !session) return hideOverlay();
    var r = el.getBoundingClientRect();
    var ov = ensureOverlay(session.highlightColor);
    ov.style.top = r.top + 'px';
    ov.style.left = r.left + 'px';
    ov.style.width = r.width + 'px';
    ov.style.height = r.height + 'px';
    ov.style.display = 'block';
  }

  function revertStaged(el){
    if (!el || !origInlineMap.has(el)) return;
    var prev = origInlineMap.get(el);
    if (prev === null) el.removeAttribute('style');
    else el.setAttribute('style', prev);
    origInlineMap.delete(el);
  }

  function revertAllStaged(){
    origInlineMap.forEach(function(prev, el){
      try {
        if (prev === null) el.removeAttribute('style');
        else el.setAttribute('style', prev);
      } catch(e){}
    });
    origInlineMap.clear();
  }

  function isOverlayOrInternal(el){
    return !el || el.nodeType !== 1 || el === overlay || el.hasAttribute('data-gb-ve-overlay') || el.tagName === 'HTML' || el.tagName === 'HEAD';
  }

  function describeElement(el){
    var computed = {};
    try {
      var st = getComputedStyle(el);
      for (var i = 0; i < PROPS.length; i++) {
        computed[PROPS[i]] = st.getPropertyValue(PROPS[i]) || '';
      }
    } catch(e){}
    var ancestors = [];
    var cur = el.parentElement;
    var depth = 0;
    while (cur && depth < 10) {
      ancestors.unshift({
        tagName: (cur.tagName || '').toLowerCase(),
        id: cur.id || '',
        classes: (cur.className && typeof cur.className === 'string') ? cur.className.trim().split(/\\s+/).filter(Boolean).slice(0, 6) : [],
        markerId: cur.getAttribute ? (cur.getAttribute('data-gb-ve-id') || null) : null
      });
      cur = cur.parentElement;
      depth++;
    }
    var origStyle = origInlineMap.has(el) ? origInlineMap.get(el) : el.getAttribute('style');
    return {
      markerId: el.getAttribute ? (el.getAttribute('data-gb-ve-id') || null) : null,
      tagName: (el.tagName || '').toLowerCase(),
      id: el.id || '',
      classes: (el.className && typeof el.className === 'string') ? el.className.trim().split(/\\s+/).filter(Boolean).slice(0, 20) : [],
      inlineStyle: origStyle || '',
      ancestors: ancestors,
      computedStyles: computed,
      logicalViewport: {
        width: Math.round(Number(window.innerWidth) || 0),
        height: Math.round(Number(window.innerHeight) || 0)
      }
    };
  }

  function post(targetWin, msg){
    if (targetWin && typeof targetWin.postMessage === 'function') {
      targetWin.postMessage(msg, '*');
    }
  }

  function onMove(ev){
    if (!active) return;
    var now = Date.now();
    if (now - lastMove < 32) return;
    lastMove = now;
    var el = ev.target;
    if (isOverlayOrInternal(el)) return;
    positionOverlay(el);
  }

  function onClick(ev){
    if (!active || !session) return;
    var el = ev.target;
    if (isOverlayOrInternal(el)) return;
    ev.preventDefault();
    ev.stopPropagation();
    selectedEl = el;
    positionOverlay(el);
    post(session.parentWin, {
      channel: CHANNEL,
      version: VERSION,
      type: 'element-selected',
      projectId: session.projectId,
      sessionId: session.sessionId,
      revision: session.revision,
      element: describeElement(el)
    });
  }

  function onKey(ev){
    if (!active || !session) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      var prevSession = session;
      disable();
      post(prevSession.parentWin, {
        channel: CHANNEL,
        version: VERSION,
        type: 'inspect-exited',
        projectId: prevSession.projectId,
        sessionId: prevSession.sessionId,
        revision: prevSession.revision
      });
    }
  }

  function enable(ev, d){
    session = {
      parentWin: ev.source,
      projectId: d.projectId,
      sessionId: d.sessionId,
      revision: d.revision,
      highlightColor: d.highlightColor || '#0078d4'
    };
    if (!active) {
      active = true;
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKey, true);
    }
    ensureOverlay(session.highlightColor);
    if (selectedEl) positionOverlay(selectedEl);
  }

  function disable(){
    active = false;
    document.removeEventListener('mousemove', onMove, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    hideOverlay();
    session = null;
  }

  window.addEventListener('message', function(ev){
    var d = ev && ev.data;
    if (!d || d.channel !== CHANNEL || d.version !== VERSION) return;
    if (d.type === 'inspect-enable') {
      if (!d.projectId || !d.sessionId || !d.revision) return;
      enable(ev, d);
    } else if (d.type === 'inspect-disable') {
      disable();
    } else if (d.type === 'stage-styles') {
      if (!session || d.projectId !== session.projectId || d.sessionId !== session.sessionId) return;
      var target = selectedEl;
      if (d.markerId && (!target || target.getAttribute('data-gb-ve-id') !== d.markerId)) {
        target = document.querySelector('[data-gb-ve-id="' + String(d.markerId).replace(/[^a-z0-9-]/gi, '') + '"]');
      }
      if (!target || isOverlayOrInternal(target)) return;
      if (!origInlineMap.has(target)) {
        origInlineMap.set(target, target.getAttribute('style'));
      }
      var styles = d.styles && typeof d.styles === 'object' ? d.styles : {};
      for (var k in styles) {
        if (PROPS.indexOf(k) !== -1 && typeof styles[k] === 'string') {
          target.style.setProperty(k, styles[k]);
        }
      }
      positionOverlay(target);
    } else if (d.type === 'revert-staged') {
      revertAllStaged();
      if (selectedEl && active) positionOverlay(selectedEl);
    } else if (d.type === 'select-marker') {
      if (!session || d.projectId !== session.projectId || d.sessionId !== session.sessionId) return;
      if (!d.markerId) return;
      var found = document.querySelector('[data-gb-ve-id="' + String(d.markerId).replace(/[^a-z0-9-]/gi, '') + '"]');
      if (found && !isOverlayOrInternal(found)) {
        selectedEl = found;
        positionOverlay(found);
        post(session.parentWin, {
          channel: CHANNEL,
          version: VERSION,
          type: 'element-selected',
          projectId: session.projectId,
          sessionId: session.sessionId,
          revision: session.revision,
          element: describeElement(found)
        });
      }
    }
  });
})();
</script>`;
