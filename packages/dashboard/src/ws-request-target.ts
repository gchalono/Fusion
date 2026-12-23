/**
 * Parse an HTTP WebSocket upgrade's origin-form request target without trusting
 * the client-supplied Host header as a URL base. The request target is never an
 * authority: absolute-form and protocol-relative targets are rejected.
 *
 * This only parses routing/query state. Authentication, Origin checks and
 * session/ticket enforcement remain in the respective WebSocket handlers.
 */
export function parseWebSocketRequestTarget(target: string | undefined): URL | undefined {
  const raw = target ?? "/";
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\") ||
      raw.length > 65_536 || /[\u0000-\u001f\u007f]/.test(raw)) return undefined;
  try {
    const url = new URL(raw, "http://localhost");
    if (url.origin !== "http://localhost") return undefined;
    return url;
  } catch {
    return undefined;
  }
}
