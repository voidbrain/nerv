// Comparing two texts can take the editor its limit of 5 s: in a worker, so that the page goes on meanwhile. The path is
// relative because Angular's build only takes such a one.
Object.assign(globalThis, {
  MonacoEnvironment: {
    getWorker: () =>
      new Worker(new URL('../../node_modules/monaco-editor/esm/vs/editor/editor.worker.js', import.meta.url), {
        type: 'module',
      }),
  },
});

export {};
