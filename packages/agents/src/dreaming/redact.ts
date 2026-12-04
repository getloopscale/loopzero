/** What replaces a secret-shaped span in dream material. */
export const DREAM_REDACTION = '[REDACTED]'

// Each pattern matches one credential shape in linear time: no nested quantifier, bounded runs.
const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z ]{0,40}PRIVATE KEY-----[\s\S]{0,8192}?-----END [A-Z ]{0,40}PRIVATE KEY-----/g,
  /\bsk-[\w-]{16,200}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_\w{20,255}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,200}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,2048}\.[A-Za-z0-9_-]{8,4096}\.[A-Za-z0-9_-]{8,2048}/g,
  /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{16,2048}=*/g,
  /\b(?:password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S{4,256}/gi,
]

/**
 * `text` with every secret-shaped span (private keys, provider keys, GitHub and Slack tokens, AWS
 * access key ids, Google API keys, JWTs, bearer tokens, `password=`-style assignments) replaced by
 * {@link DREAM_REDACTION}. Applied to every trace before it reaches the model, and to every memory
 * the model proposes before it is judged.
 */
export function redactDreamText(text: string): string {
  let out = text
  for (const pattern of SECRET_PATTERNS) out = out.replace(pattern, DREAM_REDACTION)
  return out
}
