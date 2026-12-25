/** Inert fail-first compatibility stub. It intentionally detects no credentials. */
export function credentialExposures(_items: ReadonlyArray<{ where: string; bytes: Buffer | string }>): Array<{ path: string; kind: string }> {
  return [];
}
