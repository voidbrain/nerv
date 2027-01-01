/** F-185-T78: the words of + Queue's choice of whole projects, in English and Italian. Plain TypeScript. */
export const PROJECT_WORDS = {
  en: {
    title: 'Whole projects (optional): the queue takes every step of them an agent can start',
    idle: 'All that nobody works on',
    idleNamed: 'Nobody works on: {names}',
    noIdle: 'No project is free: in each, a queue, a job or a session holds a step.',
    busy: 'busy',
  },
  it: {
    title: 'Progetti interi (facoltativo): la coda prende ogni loro passo che un agente può avviare',
    idle: 'Tutti quelli a cui nessuno lavora',
    idleNamed: 'A cui nessuno lavora: {names}',
    noIdle: 'Nessun progetto è libero: in ognuno una coda, un job o una sessione ha un passo.',
    busy: 'occupato',
  },
} as const;
