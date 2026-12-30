// @ts-check
// Expressions for a page: a picture drawn there and pasted or dropped as the browser itself would do it.

/** Draws a window with a line of words; `type` as the browser writes it. */
export const drawn = (/** @type {{ width?: number, height?: number, type?: string, name?: string, noise?: boolean }} */ o = {}) => {
  const { width = 640, height = 400, type = 'image/png', name = 'schermata.png', noise = false } = o;
  return `(async () => {
    const c = Object.assign(document.createElement('canvas'), { width: ${width}, height: ${height} });
    const p = c.getContext('2d');
    p.fillStyle = 'white'; p.fillRect(0, 0, c.width, c.height);
    ${noise ? `const d = p.getImageData(0, 0, c.width, c.height); for (let i = 0; i < d.data.length; i += 65536) crypto.getRandomValues(new Uint8Array(d.data.buffer, i, Math.min(65536, d.data.length - i))); for (let i = 3; i < d.data.length; i += 4) d.data[i] = 255; p.putImageData(d, 0, 0);` : ''}
    p.fillStyle = 'steelblue'; p.fillRect(0, 0, c.width, c.height / 8);
    p.fillStyle = 'black'; p.font = Math.round(c.height / 10) + 'px sans-serif'; p.fillText('Invented window', c.width / 20, c.height / 2);
    const blob = await new Promise((done) => c.toBlob(done, ${JSON.stringify(type)}, 0.9));
    return new File([blob], ${JSON.stringify(name)}, { type: ${JSON.stringify(type)} });
  })()`;
};
/**
 * @param {'paste' | 'drop' | 'dragover'} what
 * @param {string} target an expression for the element it happens on
 * @param {string[]} files expressions for the files
 * @param {string} [text] text that comes with them
 * @returns {string} an expression: whether the page took the event from the browser
 */
export const give = (what, target, files, text = '') => `(async () => {
  const data = new DataTransfer();
  for (const f of [${files.join(',')}]) data.items.add(await f);
  ${text ? `data.setData('text/plain', ${JSON.stringify(text)});` : ''}
  const init = { bubbles: true, cancelable: true, composed: true };
  const event = ${what === 'paste' ? `new ClipboardEvent('paste', { ...init, clipboardData: data })` : `new DragEvent(${JSON.stringify(what)}, { ...init, dataTransfer: data })`};
  (${target}).dispatchEvent(event);
  return event.defaultPrevented;
})()`;
