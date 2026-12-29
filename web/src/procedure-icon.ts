import type { TableColumn } from '@voidbrain/bricks/patterns';

/** F-166-T26: the symbol that heads each review's column in the Projects table; any other kind heads with its initial. */
const icons: Readonly<Record<string, string>> = {
  audit: '🩺',
  maintenance: '🔧',
  token: '🪙',
  architecture: '🏛️',
  skills: '🧰',
};

/** A review's column: its icon heads it, centred; the name and what it checks are the hint and the accessible name; * marks one that only some projects run. */
export function procedureColumn(kind: string, name: string, own: boolean, hint: string): TableColumn {
  return {
    id: `p:${kind}`,
    label: name + (own ? ' *' : ''),
    sortable: true,
    align: 'center',
    icon: (icons[kind] ?? name.charAt(0).toUpperCase()) + (own ? '*' : ''),
    hint,
  };
}
