/**
 * FNXC:AutonomousRunDeliveryContract 2026-12-25-03:46:
 * Publication credential gate. Draft delivery of unverified candidates makes publication the default outcome of more runs, so every publication (verified or unverified) first scans the exact delivered diff for credentials.
 * Two kinds of evidence refuse publication: the value of any credential-named variable in the controller's environment (the provider key, the delivery token), and high-confidence token formats (GitHub, AWS, private-key blocks, provider secret keys).
 * A hit is an execution failure: nothing is pushed and no pull request is opened; the report names the file and the kind, never the matched text.
 * The scanned content is everything a push makes reachable (workspace.ts outgoingContent: every outgoing commit's blobs as bytes, messages and identities) plus the pull-request title and body, before anything is pushed (D1-CRED operator ruling).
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

/** Kinds of credential material in one piece of outgoing text: a controller credential value (raw or JSON-escaped, as the exchange recorder refuses it) or a token format. */
export function credentialKinds(text: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const kinds: string[] = [];
  for (const [name, value] of credentialEntries(env)) {
    if (text.includes(value) || text.includes(JSON.stringify(value).slice(1, -1))) kinds.push(`value of the controller's ${name}`);
  }
  for (const { kind, re } of TOKEN_FORMATS) if (re.test(text)) kinds.push(kind);
  return kinds;
}

/** Credentials in outgoing content (blobs read as bytes, commit messages, the pull-request title and body): one entry per location and kind. */
export function credentialExposures(items: ReadonlyArray<{ where: string; bytes: Buffer | string }>, env: NodeJS.ProcessEnv = process.env): CredentialExposure[] {
  return items.flatMap((item) => credentialKinds(typeof item.bytes === "string" ? item.bytes : item.bytes.toString("latin1"), env).map((kind) => ({ path: item.where, kind })));
}
