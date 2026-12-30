/**
 * F-256-T13: words that tell others of a security weakness. A repair's branch, commits, pull request and record are read by
 * anyone; what cannot be said without these words is the owner's. Plain TypeScript.
 */
const TELLS =
  /\b(?:CVE-\d{4}-\d+|GHSA-[\w-]+|CWE-\d+|secur\w*|insecur\w*|sicurezza|vulnerab\w*|exploit\w*|advisor(?:y|ies)|dependabot|XSS|CSRF|SSRF|RCE)\b/i;

/** Whether a text may be read by anyone. */
export const neutralText = (text: string): boolean => !TELLS.test(text);
