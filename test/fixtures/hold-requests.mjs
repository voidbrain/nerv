// @ts-check
// B-320: holds the requests a browser test names until it lets them go, so an answer that comes late under load
// comes late on purpose, every run.

/**
 * @param {import('node:http').Server} server
 * @param {(req: import('node:http').IncomingMessage) => boolean} match a request to hold while holding
 */
export function holdRequests(server, match) {
  const [serve] = /** @type {import('node:http').RequestListener[]} */ (server.listeners('request'));
  /** @type {(() => Promise<void>)[]} */
  const held = [];
  let holding = true;
  server.removeAllListeners('request');
  server.on('request', (req, res) => {
    if (!holding || !match(req)) return serve(req, res);
    held.push(
      () =>
        new Promise((done) => {
          res.once('finish', () => done(undefined));
          serve(req, res);
        }),
    );
  });
  return {
    /** Stops holding and answers the held requests; resolves once their answers are sent. */
    async release() {
      holding = false;
      await Promise.all(held.splice(0).map((go) => go()));
    },
  };
}
