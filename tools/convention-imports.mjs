// Two readings of check-conventions.mjs that need only a file's text: the type any, and imports of the framework.

/** B-204: where the TypeScript parser finds the type any; the word in a string, a comment or a template's markup is none. */
export function anyTypes(ts, file, text) {
  if (file.endsWith('.html') || !/\bany\b/.test(text)) return [];
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) found.push(node.getStart());
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** Where a framework-free file imports the framework: any @angular package, but for the allowed names of its core. */
export const frameworkImports = (text, allowed) =>
  [...text.matchAll(/import\s+([^;]*?)\s+from '@angular\/([^']+)'/g)]
    .filter(
      ([, names, from]) =>
        from !== 'core' ||
        !/^\{[^}]*\}$/.test(names) ||
        names
          .slice(1, -1)
          .split(',')
          .some((n) => !allowed.includes(n.trim())),
    )
    .map((m) => m.index);
