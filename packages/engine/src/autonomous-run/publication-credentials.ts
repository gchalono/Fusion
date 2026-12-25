/**
 * FNXC:AutonomousRunDeliveryContract 2026-12-25-03:46:
 * Publication credential gate. Draft delivery of unverified candidates makes publication the default outcome of more runs, so every publication (verified or unverified) first scans the exact delivered diff for credentials.
 * Two kinds of evidence refuse publication: the value of any credential-named variable in the controller's environment (the provider key, the delivery token), and high-confidence token formats (GitHub, AWS, private-key blocks, provider secret keys).
 * A hit is an execution failure: nothing is pushed and no pull request is opened; the report names the file and the kind, never the matched text.
 * Only added lines count: a removed or unchanged line is already in the repository's history and is not newly published by this run.
 */
import { credentialEntries } from "./exchange-recorder.js";

const TOKEN_FORMATS: Array<{ kind: string; re: RegExp }> = [
  { kind: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
  { kind: "GitHub fine-grained token", re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/ },
  { kind: "AWS access key id", re: /\bAKIA[0-9A-Z]{16}\b/ },
  { kind: "private key block", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP |ENCRYPTED )?PRIVATE KEY-----/ },
  { kind: "Anthropic API key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}/ },
  { kind: "OpenAI API key", re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{40,}/ },
  { kind: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { kind: "Google API key", re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { kind: "Stripe live secret key", re: /\bsk_live_[0-9A-Za-z]{20,}\b/ },
];

export interface CredentialExposure { path: string; kind: string }

/** Credentials added by a unified diff: one entry per file and kind. */
export function credentialExposures(diff: string, env: NodeJS.ProcessEnv = process.env): CredentialExposure[] {
  const configured = credentialEntries(env);
  const found = new Map<string, CredentialExposure>();
  let path = "(unknown file)";
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      path = line.slice(4).replace(/^b\//, "").trim();
      continue;
    }
    if (!line.startsWith("+")) continue;
    const added = line.slice(1);
    const hit = (kind: string) => found.set(`${path}\0${kind}`, { path, kind });
    for (const [name, value] of configured) if (added.includes(value)) hit(`value of the controller's ${name}`);
    for (const { kind, re } of TOKEN_FORMATS) if (re.test(added)) hit(kind);
  }
  return [...found.values()];
}
