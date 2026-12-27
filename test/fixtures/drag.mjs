// @ts-check
/**
 * Chrome's own drag with the mouse, from the middle of one element to the middle of another (F-174-T85).
 * @param {{ page: Function, on: Function, evaluate: (code: string) => Promise<any> }} browser
 * @param {string} from code that gives the element
 * @param {string} to
 */
export async function dragWithMouse({ page, on, evaluate }, from, to) {
  const middle = (/** @type {string} */ e) =>
    evaluate(
      `(() => { const r = ${e}.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`,
    );
  /** @type {any} */
  let dragged;
  on('Input.dragIntercepted', (/** @type {any} */ e) => (dragged = e.data));
  await page('Input.setInterceptDrags', { enabled: true });
  await evaluate(`${from}.scrollIntoView({ block: 'center' })`);
  const at = await middle(from);
  const end = await middle(to);
  const mouse = (/** @type {string} */ type, /** @type {object} */ where, buttons = 1) =>
    page('Input.dispatchMouseEvent', { type, ...where, button: 'left', buttons, clickCount: 1 });
  await mouse('mousePressed', at);
  await mouse('mouseMoved', { x: at.x + 10, y: at.y + 5 });
  await mouse('mouseMoved', { x: at.x + 30, y: at.y + 10 });
  for (let i = 0; i < 100 && !dragged; i++) await new Promise((done) => setTimeout(done, 50));
  if (!dragged) throw new Error('The row cannot be dragged.');
  for (const type of ['dragEnter', 'dragOver', 'drop'])
    await page('Input.dispatchDragEvent', { type, ...end, data: dragged });
  await mouse('mouseReleased', end, 0);
  await page('Input.setInterceptDrags', { enabled: false });
}
