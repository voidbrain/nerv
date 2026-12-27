/**
 * F-163-T02: the version a base says it runs (buildInfo().version, such as "1.482"), as another base or a page takes it:
 * letters, digits, dots, plus and hyphen, at most 32; anything else is no version. No Node built-ins: web/src imports it.
 */
export function baseVersion(value: unknown): string | undefined {
  return typeof value === 'string' && /^[0-9A-Za-z.+-]{1,32}$/.test(value) ? value : undefined;
}
