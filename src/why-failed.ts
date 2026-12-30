/** Why something failed, in one line of 200 characters: what the command itself said, else the error's own first line. */
export function whyFailed(e: unknown): string {
  const said = typeof (e as { stderr?: unknown } | null)?.stderr === 'string' ? (e as { stderr: string }).stderr : '';
  const line = said.split('\n').find((l) => l.trim());
  return (line?.trim() ?? (e instanceof Error ? e.message : String(e)).split('\n')[0]!).slice(0, 200);
}
