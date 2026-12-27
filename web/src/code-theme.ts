/** What Bricks' code view misses, wherever a page shows one; its colours are in styles.css. */
export const CODE_THEME = `
    /* On Linux Monaco dims the number of an empty last line below what can be read; Bricks does not set it yet. */
    bx-code-view ::ng-deep .monaco-editor .line-numbers.dimmed-line-number {
      color: var(--bx-code-muted);
    }
`;
