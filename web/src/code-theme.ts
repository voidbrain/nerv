/** The dashboard's colours for Bricks' code view, wherever a page shows one. */
export const CODE_THEME = `
    :host {
      --bx-code-bg: var(--panel2);
      --bx-code-fg: var(--text);
      --bx-code-muted: var(--muted);
      --bx-code-cursor: var(--accent);
      /* The strongest tints on which every code colour stays readable (4.5:1) in each theme, mode and accent. */
      --bx-code-keyword: color-mix(in srgb, var(--accent) 60%, var(--text));
      --bx-code-string: color-mix(in srgb, var(--ok) 60%, var(--text));
      --bx-code-type: color-mix(in srgb, var(--blue) 60%, var(--text));
      --bx-code-number: color-mix(in srgb, var(--warn) 60%, var(--text));
      --bx-code-comment: color-mix(in srgb, var(--muted) 60%, var(--text));
      --bx-code-added: color-mix(in srgb, var(--ok) 15%, transparent);
      --bx-code-removed: color-mix(in srgb, var(--danger) 15%, transparent);
      --bx-focus: var(--accent);
    }
    /* On Linux Monaco dims the number of an empty last line below what can be read; Bricks does not set it yet. */
    bx-code-view ::ng-deep .monaco-editor .line-numbers.dimmed-line-number {
      color: var(--bx-code-muted);
    }
`;
