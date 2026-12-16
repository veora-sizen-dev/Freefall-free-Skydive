// Nothing that looks like a credential reaches a log, a diagnostics file or
// the UI. Saved keys are scrubbed by value, the rest by shape.

const secrets = new Set<string>()
export const remember = (v: string): void => void (v.length >= 8 && secrets.add(v))

const SHAPES: [RegExp, string][] = [
  [/\b(sk|rk|pk|xai|gsk|key)-[A-Za-z0-9_-]{8,}/g, '[key]'],
  [/\bAIza[A-Za-z0-9_-]{10,}/g, '[key]'],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [key]'],
  [/([?&](?:key|token|api_key|access_token)=)[^&\s"']+/gi, '$1[key]'],
  [/\b((?:api[_-]?key|token|secret|password|authorization|owner_proof|owner_nonce|expect_proof)["']?\s*[:=]\s*["']?)[^\s"',}]{6,}/gi, '$1[key]'],
  [/(\/\/[^/\s:@]+:)[^@\s/]+@/g, '$1[key]@'],
]

export function redact(text: string): string {
  let out = text
  for (const s of secrets) out = out.split(s).join('[key]')
  for (const [re, to] of SHAPES) out = out.replace(re, to)
  return out
}

/** A command line for history and logs: what was typed is counted, not kept. */
export function maskTyped(line: string): string {
  return line.replace(/^(\s*(?:type|write)\b\s*(?:#\d+\s*)?)(.+)$/is, (_, verb: string, body: string) => {
    const n = body.trim().replace(/^:?\s*["']|["']$/g, '').length
    return `${verb.trimEnd()} (${n} characters)`
  })
}
