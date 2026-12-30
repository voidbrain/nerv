/** F-256-T14, F-256-T15: how the Summary's Rules and Roles sections set their lines of text and their tables. */
export const SECTION_STYLES = `
  :host {
    display: block;
    min-width: 0;
  }
  p {
    margin: var(--bx-space-2) 0;
    font-size: 0.8rem;
    color: var(--muted);
  }
  bx-data-table {
    display: block;
    position: relative;
    margin-block-start: var(--bx-space-2);
    font-size: 0.85rem;
  }
`;

/** F-256-T18, F-256-T19: the Health card's folds with the looks and the versions. */
export const LOOKS_STYLES = `
  :host {
    display: block;
    min-width: 0;
    margin-block-start: var(--bx-space-2);
  }
  bx-data-table {
    display: block;
    position: relative;
    margin-block-start: var(--bx-space-2);
  }
`;
