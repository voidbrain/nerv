import { suggestions, type DatabaseTable } from '../../src/database-view.ts';

/** Offers names in the editor through Monaco, which Bricks' code view loads and draws the list of. */
export async function suggestIn(tables: () => readonly DatabaseTable[]): Promise<{ dispose(): void }> {
  // All its features before its first use, as Bricks does: what is loaded later does not reach an editor any more.
  const [{ languages }] = await Promise.all([
    import('monaco-editor/editor/editor.api'),
    import('monaco-editor/features/register.all'),
  ]);
  const kinds = {
    table: languages.CompletionItemKind.Struct,
    column: languages.CompletionItemKind.Field,
    keyword: languages.CompletionItemKind.Keyword,
  };
  return languages.registerCompletionItemProvider('sql', {
    triggerCharacters: ['.', ' '],
    provideCompletionItems: (model, at) => {
      const word = model.getWordUntilPosition(at);
      const range = {
        startLineNumber: at.lineNumber,
        endLineNumber: at.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      const before = model.getValueInRange({
        startLineNumber: 1,
        startColumn: 1,
        endLineNumber: at.lineNumber,
        endColumn: at.column,
      });
      return {
        suggestions: suggestions(before, model.getValue(), tables()).map((s, i) => ({
          label: s.label,
          kind: kinds[s.kind],
          insertText: s.insert,
          ...(s.detail && { detail: s.detail }),
          sortText: String(i).padStart(5, '0'),
          range,
        })),
      };
    },
  });
}
