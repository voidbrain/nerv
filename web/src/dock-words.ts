import type { DockLabels } from '@voidbrain/bricks/components';

/** F-261-T01: the River's column of panels in words: its name, its panels' titles and 🧱 Bricks bx-dock's own words. */
interface DockWords {
  readonly column: string;
  readonly calendar: string;
  readonly step: string;
  readonly landing: string;
  readonly labels: DockLabels;
}

export const DOCK_WORDS: { readonly it: DockWords; readonly en: DockWords } = {
  it: {
    column: 'Pannelli del fiume',
    calendar: 'Calendario',
    step: 'Passo',
    landing: 'Arrivo',
    labels: {
      arrange: 'Disponi {panel}',
      up: 'Sposta su',
      down: 'Sposta giù',
      float: 'Porta sopra la pagina',
      dock: 'Rimetti nella colonna',
      taller: 'Più alto',
      shorter: 'Più basso',
      wider: 'Più largo',
      narrower: 'Più stretto',
      reset: 'Rimetti tutti i pannelli come all’inizio',
      close: 'Chiudi {panel}',
      width: 'Larghezza della colonna',
      panelWidth: '{panel}: larghezza',
      panelHeight: '{panel}: altezza',
      floating: 'sopra la pagina',
      drop: 'Lascia qui: {panel} torna nella colonna',
      dockedHint: 'Le frecce su e giù spostano il pannello nella colonna.',
      floatingHint: 'Le frecce spostano il pannello, con Maiusc a passi più grandi.',
      moved: '{panel}: ora in posizione {position} di {count}.',
      floated: '{panel}: ora sopra la pagina.',
      docked: '{panel}: di nuovo nella colonna, posizione {position} di {count}.',
      resized: '{panel}: {size} pixel.',
      madeRoom: 'Ripiegati per fare posto: {panel}.',
      wasReset: 'I pannelli sono di nuovo come all’inizio.',
    },
  },
  en: {
    column: 'River panels',
    calendar: 'Calendar',
    step: 'Step',
    landing: 'Landing',
    labels: {
      arrange: 'Arrange {panel}',
      up: 'Move up',
      down: 'Move down',
      float: 'Float over the page',
      dock: 'Put back in the column',
      taller: 'Taller',
      shorter: 'Shorter',
      wider: 'Wider',
      narrower: 'Narrower',
      reset: 'Reset all panels',
      close: 'Close {panel}',
      width: 'Column width',
      panelWidth: '{panel} width',
      panelHeight: '{panel} height',
      floating: 'floating',
      drop: 'Drop here: {panel} snaps back',
      dockedHint: 'Up and down arrow keys move the panel in the column.',
      floatingHint: 'Arrow keys move the panel, with Shift in larger steps.',
      moved: '{panel} moved to position {position} of {count}.',
      floated: '{panel} floats over the page.',
      docked: '{panel} is back in the column, position {position} of {count}.',
      resized: '{panel}: {size} pixels.',
      madeRoom: '{panel} folded to make room.',
      wasReset: 'Panels are back as they were at first.',
    },
  },
};
