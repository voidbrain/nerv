const SECRET_NAME = /token|secret|password|bearer|auth|privatekey/i;

/** F-130-T47: a copy with every string, list or object whose name holds a secret word blanked, at any depth. Numbers and flags stay: they are counts, not secrets. */
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [
      k,
      SECRET_NAME.test(k) && v != null && typeof v !== 'number' && typeof v !== 'boolean'
        ? '[redacted]'
        : redactSecrets(v),
    ]),
  );
}
