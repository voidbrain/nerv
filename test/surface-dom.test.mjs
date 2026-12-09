// @ts-check
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import { readFileSync } from 'node:fs';

/** @typedef {HTMLElement & { surface: unknown }} SurfaceElement */
/** A registered surface element. @param {{ createElement(tag: string): unknown }} doc @param {string} tag */
const surfaceElement = (doc, tag) => /** @type {SurfaceElement} */ (doc.createElement(tag));
/**
 * The element's open shadow root's first match (the cast keeps a missing match null, as asserted).
 * @param {HTMLElement} el @param {string} selector
 */
const inShadow = (el, selector) =>
  /** @type {HTMLInputElement} */ (/** @type {ShadowRoot} */ (el.shadowRoot).querySelector(selector));

test('registered Web Component displays hostile text without creating executable markup', async () => {
  const { window } = parseHTML('<html><body></body></html>');
  Object.assign(globalThis, {
    HTMLElement: window.HTMLElement,
    customElements: window.customElements,
    document: window.document,
  });
  const { registerSurfaces } = await import('../web/src/status-card.ts');
  registerSurfaces();
  registerSurfaces();

  // 1. Status card renders safely
  const statusEl = surfaceElement(window.document, 'nerv-status-card');
  statusEl.surface = {
    version: 1,
    component: 'nerv-status-card',
    props: { title: '<img src=x onerror=alert(1)>', detail: '<script>bad()</script>', status: 'ok' },
  };
  assert.equal(inShadow(statusEl, 'img'), null);
  assert.equal(inShadow(statusEl, 'script'), null);
  assert.match(inShadow(statusEl, 'p').textContent, /<script>bad/);
  // Owner, 2026-11-27: the Doctor block read a bare "ok"; the status now has its label, in the page language.
  statusEl.surface = {
    version: 1,
    component: 'nerv-status-card',
    props: { title: 'Doctor', detail: 'd', status: 'ok' },
  };
  assert.equal(inShadow(statusEl, '.status-line').textContent, 'Status: ok');
  assert.equal(inShadow(statusEl, '[role=status]').textContent, 'ok');
  window.document.documentElement.lang = 'it';
  statusEl.surface = {
    version: 1,
    component: 'nerv-status-card',
    props: { title: 'Doctor', detail: 'd', status: 'ok' },
  };
  assert.equal(inShadow(statusEl, '.status-line').textContent, 'Stato: ok');
  window.document.documentElement.lang = 'en';

  statusEl.surface = { component: 'script' };
  assert.match(inShadow(statusEl, 'p').textContent, /Invalid surface/);

  // 2. Notice card renders safely
  const noticeEl = surfaceElement(window.document, 'nerv-notice-card');
  noticeEl.surface = {
    version: 1,
    component: 'nerv-notice-card',
    props: { topic: '<b>Alert</b>', message: '<iframe src=evil.com></iframe>', tone: 'warn' },
  };
  assert.equal(inShadow(noticeEl, 'b'), null);
  assert.equal(inShadow(noticeEl, 'iframe'), null);
  assert.match(inShadow(noticeEl, 'p').textContent, /<iframe src=evil\.com>/);
  assert.equal(inShadow(noticeEl, 'span').textContent, 'WARN');

  noticeEl.surface = { component: 'nerv-status-card', props: { title: 't', detail: 'd', status: 'ok' } };
  assert.match(inShadow(noticeEl, 'p').textContent, /Invalid surface/);

  // 3. F-082-T02: Checklist card renders safely without HTML injection and emits toggle events
  const checklistEl = surfaceElement(window.document, 'nerv-checklist-card');
  checklistEl.surface = {
    version: 1,
    component: 'nerv-checklist-card',
    props: {
      listId: 'lst_1',
      name: '<img src=x onerror=alert(1)>',
      items: [{ id: 'li_1', text: '<script>evil()</script>', done: false }],
    },
  };
  assert.equal(inShadow(checklistEl, 'img'), null);
  assert.equal(inShadow(checklistEl, 'script'), null);
  assert.match(inShadow(checklistEl, 'h2').textContent, /<img src=x/);

  const events = [];
  checklistEl.addEventListener('nerv-checklist-toggle', (ev) => events.push(/** @type {CustomEvent} */ (ev).detail));
  const cb = inShadow(checklistEl, 'input[type="checkbox"]');
  assert.equal(cb.checked, false);
  assert.equal(cb.getAttribute('aria-label'), '<script>evil()</script>');
  cb.checked = true;
  cb.dispatchEvent(new window.Event('change'));
  assert.deepEqual(events, [{ listId: 'lst_1', itemId: 'li_1', done: true }]);

  // 4. F-083-T03: Recipe card renders verbatim body and optional working safely
  const recipeEl = surfaceElement(window.document, 'nerv-recipe-card');
  recipeEl.surface = {
    version: 1,
    component: 'nerv-recipe-card',
    props: {
      title: '<b>Oat Cake</b>',
      category: 'recipes',
      body: '200 g oats\n<script>alert(1)</script>',
      working: '100 g oats -> 50 ml water',
    },
  };
  assert.equal(inShadow(recipeEl, 'b'), null);
  assert.equal(inShadow(recipeEl, 'script'), null);
  assert.match(inShadow(recipeEl, 'pre').textContent, /<script>alert\(1\)<\/script>/);
  assert.match(inShadow(recipeEl, 'p').textContent, /50 ml water/);

  recipeEl.surface = { component: 'nerv-status-card', props: { title: 't', detail: 'd', status: 'ok' } };
  assert.match(inShadow(recipeEl, 'pre').textContent, /Invalid surface/);
});

test('GenUI surface renderer rejects and logs arbitrary component, code or action payloads', async () => {
  const { surfaceRejectionLog, clearSurfaceRejectionLog, logSurfaceRejection, validateSurfaceResult } =
    await import('../shared/surface.ts');

  clearSurfaceRejectionLog();
  assert.equal(surfaceRejectionLog.length, 0);

  // Test arbitrary component payload rejection
  const arbitraryComponent = {
    version: 1,
    component: 'arbitrary-exploit-widget',
    props: { custom: 'payload' },
  };
  const compResult = validateSurfaceResult(arbitraryComponent);
  assert.equal(compResult.ok, false);
  assert.match(compResult.reason, /Unregistered component/);
  logSurfaceRejection(compResult.reason, arbitraryComponent);
  assert.equal(surfaceRejectionLog.length, 1);
  assert.equal(surfaceRejectionLog[0].raw, arbitraryComponent);

  // Test code payload rejection
  const codePayload = {
    version: 1,
    component: 'nerv-status-card',
    props: { title: 't', detail: 'd', status: 'ok' },
    code: 'process.exit(1)',
  };
  const codeResult = validateSurfaceResult(codePayload);
  assert.equal(codeResult.ok, false);
  assert.match(codeResult.reason, /Forbidden key or action payload/);
  logSurfaceRejection(codeResult.reason, codePayload);
  assert.equal(surfaceRejectionLog.length, 2);

  // Test action payload rejection
  const actionPayload = {
    version: 1,
    component: 'nerv-status-card',
    props: { title: 't', detail: 'd', status: 'ok' },
    action: 'reboot_host',
  };
  const actionResult = validateSurfaceResult(actionPayload);
  assert.equal(actionResult.ok, false);
  assert.match(actionResult.reason, /Forbidden key or action payload/);
  logSurfaceRejection(actionResult.reason, actionPayload);
  assert.equal(surfaceRejectionLog.length, 3);

  // Test valid payload succeeds
  const validPayload = {
    version: 1,
    component: 'nerv-notice-card',
    props: { topic: 'Safe Topic', message: 'Safe Message', tone: 'info' },
  };
  const validResult = validateSurfaceResult(validPayload);
  assert.equal(validResult.ok, true);

  // Test valid checklist payload and item-level rejection
  const validChecklist = {
    version: 1,
    component: 'nerv-checklist-card',
    props: {
      listId: 'lst_1',
      name: 'Shopping',
      items: [
        { id: 'li_1', text: 'Milk', done: false },
        { id: 'li_2', text: 'Pasta', done: true },
      ],
    },
  };
  assert.equal(validateSurfaceResult(validChecklist).ok, true);

  const badChecklistItem = {
    version: 1,
    component: 'nerv-checklist-card',
    props: {
      listId: 'lst_1',
      name: 'Shopping',
      items: [{ id: 'li_1', text: 'Milk', done: false, onclick: 'alert(1)' }],
    },
  };
  const badChecklistRes = validateSurfaceResult(badChecklistItem);
  assert.equal(badChecklistRes.ok, false);
  assert.match(badChecklistRes.reason, /Forbidden item key/);

  const validRecipe = validateSurfaceResult({
    version: 1,
    component: 'nerv-recipe-card',
    props: { title: 'Soup', category: 'soups', body: '1. Simmer' },
  });
  assert.equal(validRecipe.ok, true);

  const invalidRecipe = validateSurfaceResult({
    version: 1,
    component: 'nerv-recipe-card',
    props: { title: 'Soup', category: 'soups', body: 42 },
  });
  assert.equal(invalidRecipe.ok, false);
});

test('the Doctor hint promises no remote-node probes: no step plans them (owner, 2026-11-27)', () => {
  const i18n = readFileSync('web/src/i18n.ts', 'utf8');
  assert.match(i18n, /doctorHint: 'Diagnostics from this service\.'/);
  assert.match(i18n, /doctorHint: 'Diagnostica di questo servizio\.'/);
});
