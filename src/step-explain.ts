/**
 * F-169-T06: Explain, in the Workshop's task panel, on a step that waits on the owner (a decision, a check, an
 * approval) and its procedure: the local model gets only the step, its record and the procedure the step links, and
 * answers in a few plain sentences in the owner's language. It never decides, writes or starts anything. A failed or
 * slow model says so in words; an answer is kept for the step until its sources change. No framework.
 */
import { createHash } from 'node:crypto';
import { ownerLinkOf } from './live-index.ts';
import type { Ask } from './model.ts';

/** Where Explain reads its sources and asks its question. */
export interface ExplainSources {
  /** A record's Markdown or a step's JSON, by repo:ID, through the live index; null when it cannot be read. */
  record(ref: string): Promise<string | null>;
  /** A procedure document of a repository, as text; null when it cannot be read. */
  procedure(repo: string, file: string): string | null;
  ask(ask: Ask): Promise<{ text: string }>;
}

export type ExplainAnswer = { state: 'ready'; text: string; cached: boolean } | { state: 'failed'; reason: string };

const STEP_REF = /^[a-z][a-z0-9-]{0,39}:[BF]-\d{3}-T\d{2}$/;
const RECORD_OR_STEP_REF = /^[a-z][a-z0-9-]{0,39}:[BF]-\d{3}(?:-T\d{2})?$/;
const PART_MAX = 6000;
const ANSWER_MAX = 2000;
const TIMEOUT_MS = 90_000;
const LANGUAGES = { it: 'Italian', en: 'English' } as const;

/** The question to the model: only the step, its record and its procedure, each cut to a bound. */
export function explainPrompt(input: {
  language: keyof typeof LANGUAGES;
  ref: string;
  step: string;
  record: string;
  procedure: string | null;
}): { system: string; prompt: string } {
  const cut = (text: string) => (text.length > PART_MAX ? text.slice(0, PART_MAX) + '\n[…]' : text);
  const system = [
    `You explain one step of a work plan to its owner, in ${LANGUAGES[input.language]}, in four to six plain sentences.`,
    'Say what it is, why it waits on the owner, what each choice changes, and what happens if nothing is done.',
    'Use only the text you are given; when it does not say, say that it does not say.',
    'You never decide, recommend an action as done, write or start anything: the owner decides.',
  ].join(' ');
  const prompt = [
    `Step ${input.ref}:\n${cut(input.step)}`,
    `Record:\n${cut(input.record)}`,
    ...(input.procedure ? [`Procedure:\n${cut(input.procedure)}`] : []),
  ].join('\n\n');
  return { system, prompt };
}

/** Answers kept by step and by what they were made from; a changed source or language asks again. */
export class ExplainCache {
  private readonly answers = new Map<string, string>();
  get(key: string): string | undefined {
    return this.answers.get(key);
  }
  set(key: string, text: string): void {
    this.answers.delete(key);
    this.answers.set(key, text);
    if (this.answers.size > 200) this.answers.delete(this.answers.keys().next().value!);
  }
}

function parseInput(value: unknown): { ref: string; language: keyof typeof LANGUAGES } {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || Object.keys(v).some((k) => k !== 'ref' && k !== 'language'))
    throw new Error('Explain takes ref and language.');
  if (typeof v.ref !== 'string' || !STEP_REF.test(v.ref)) throw new Error('ref must name a step: repo:ID-Tnn.');
  if (v.language !== 'it' && v.language !== 'en') throw new Error('language must be it or en.');
  return { ref: v.ref, language: v.language };
}

/** Explains a step from its sources, or says in words why it cannot. */
export async function explainStep(
  sources: ExplainSources,
  input: unknown,
  cache: ExplainCache,
  timeoutMs = TIMEOUT_MS,
): Promise<ExplainAnswer> {
  const { ref, language } = parseInput(input);
  const [repo] = ref.split(':') as [string];
  const step = await sources.record(ref);
  const record = await sources.record(ref.replace(/-T\d{2}$/, ''));
  if (step === null || record === null) return { state: 'failed', reason: `${ref} could not be read.` };
  const link = ownerLinkOf(step);
  const procedure = link ? sources.procedure(repo, link) : null;
  const parts = explainPrompt({ language, ref, step, record, procedure });
  const key = createHash('sha256')
    .update(JSON.stringify([ref, language, parts]))
    .digest('hex');
  const kept = cache.get(key);
  if (kept !== undefined) return { state: 'ready', text: kept, cached: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = await Promise.race([
      sources.ask({ ...parts, privacy: 'local-only' }),
      new Promise<null>((done) => (timer = setTimeout(() => done(null), timeoutMs))),
    ]);
    if (reply === null) return { state: 'failed', reason: 'The local model did not answer in time.' };
    const text = reply.text.trim().slice(0, ANSWER_MAX);
    if (!text) return { state: 'failed', reason: 'The local model answered nothing.' };
    cache.set(key, text);
    return { state: 'ready', text, cached: false };
  } catch (e) {
    return { state: 'failed', reason: `The local model did not answer: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    clearTimeout(timer);
  }
}

/** The question to the local model for a Gap review row: why the record has no open step / this gap, and what comes next. */
export function explainGapPrompt(input: {
  language: keyof typeof LANGUAGES;
  ref: string;
  kind: string;
  evidence: string;
  record: string;
}): { system: string; prompt: string } {
  const cut = (text: string) => (text.length > PART_MAX ? text.slice(0, PART_MAX) + '\n[…]' : text);
  const system = [
    `You explain a backlog gap to its owner, in ${LANGUAGES[input.language]}, in three to five plain sentences.`,
    'Say why the record has no open step (or has this gap), and what the next step or closing evidence would be.',
    'Use only the text you are given; when it does not say, say that it does not say.',
    'You never decide, recommend an action as done, write or start anything: the owner decides.',
  ].join(' ');
  const prompt = [
    `Record ${input.ref}:\n${cut(input.record)}`,
    `Gap kind: ${input.kind}`,
    `Evidence: ${input.evidence}`,
  ].join('\n\n');
  return { system, prompt };
}

function parseGapInput(value: unknown): {
  ref: string;
  kind: string;
  evidence: string;
  language: keyof typeof LANGUAGES;
} {
  const v = value as Record<string, unknown> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Object.keys(v).some((k) => k !== 'ref' && k !== 'kind' && k !== 'evidence' && k !== 'language')
  )
    throw new Error('Gap explain takes ref, kind, evidence and language.');
  if (typeof v.ref !== 'string' || !RECORD_OR_STEP_REF.test(v.ref))
    throw new Error('ref must name a record or step: repo:ID.');
  if (typeof v.kind !== 'string' || !v.kind.trim() || v.kind.length > 120)
    throw new Error('kind must be a short non-empty string.');
  if (typeof v.evidence !== 'string' || !v.evidence.trim() || v.evidence.length > 500)
    throw new Error('evidence must be a short non-empty string.');
  if (v.language !== 'it' && v.language !== 'en') throw new Error('language must be it or en.');
  return { ref: v.ref, kind: v.kind.trim(), evidence: v.evidence.trim(), language: v.language };
}

/** Explains a Gap review row from its record via the local model, or says in words why it cannot. */
export async function explainGap(
  sources: ExplainSources,
  input: unknown,
  cache: ExplainCache,
  timeoutMs = TIMEOUT_MS,
): Promise<ExplainAnswer> {
  const { ref, kind, evidence, language } = parseGapInput(input);
  const recordRef = ref.replace(/-T\d{2}$/, '');
  const record = await sources.record(recordRef);
  if (record === null) return { state: 'failed', reason: `${recordRef} could not be read.` };
  const parts = explainGapPrompt({ language, ref: recordRef, kind, evidence, record });
  const key = createHash('sha256')
    .update(JSON.stringify(['gap', recordRef, kind, evidence, language, parts]))
    .digest('hex');
  const kept = cache.get(key);
  if (kept !== undefined) return { state: 'ready', text: kept, cached: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = await Promise.race([
      sources.ask({ ...parts, privacy: 'local-only' }),
      new Promise<null>((done) => (timer = setTimeout(() => done(null), timeoutMs))),
    ]);
    if (reply === null) return { state: 'failed', reason: 'The local model did not answer in time.' };
    const text = reply.text.trim().slice(0, ANSWER_MAX);
    if (!text) return { state: 'failed', reason: 'The local model answered nothing.' };
    cache.set(key, text);
    return { state: 'ready', text, cached: false };
  } catch (e) {
    return { state: 'failed', reason: `The local model did not answer: ${e instanceof Error ? e.message : String(e)}` };
  } finally {
    clearTimeout(timer);
  }
}
