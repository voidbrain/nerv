// F-173-T92: a design page stands in the folder of its subject, docs/design/<subject>/, never loose in docs/design.
// `designSubjects` in .harness.json, when set, is the list of subject folders allowed. A folder that no record or page
// names is already counted by mock-named (instruction-records.mjs). Run by check-instructions.mjs: it refuses what a
// branch adds, so nothing standing today is judged, also under another name. The page that lists the folder stays there.
export const DESIGN = [
  {
    name: 'design-folders',
    asks: ['5e29cb3e'],
    find: (here) => {
      const found = here
        .is('A', /^docs\/design\/(?!(?:README|index)\.\w+$)[^/]+$/i)
        .filter((f) => !/^docs\/design\/[^/]+$/.test(here.moved?.get(f) ?? ''))
        .map((f) => [f, 'put it in the folder of its subject: docs/design/<subject>/']);
      const subjects = here.stamp.designSubjects;
      if (subjects === undefined) return found;
      if (!Array.isArray(subjects) || subjects.some((s) => typeof s !== 'string' || !s.trim()))
        return [...found, ['.harness.json', 'designSubjects is a list of folder names']];
      const folders = new Set(here.is('A', /^docs\/design\/[^/]+\//).map((f) => f.split('/').slice(0, 3).join('/')));
      return [
        ...found,
        ...[...folders]
          .filter((d) => !subjects.includes(d.slice('docs/design/'.length)))
          .map((d) => [d, 'its subject is not in designSubjects of .harness.json']),
      ];
    },
  },
];
