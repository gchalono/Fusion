/**
 * Security boundary for the configured remote-node directory browsing proxy.
 * The node registry is operator configuration, not authority for a redirect to
 * another origin. Build a fixed API path and never forward a node API key to a
 * redirect target. LAN/loopback node URLs remain supported intentionally.
 */
import { badRequest } from "./api-error.js";

export function remoteDirectoryProxyUrl(nodeUrl: string, requestUrl: string): string {
  let base: URL;
  try {
    base = new URL(nodeUrl);
  } catch {
    throw badRequest("Remote node URL must be an absolute HTTP(S) URL");
  }
  if (!["http:", "https:"].includes(base.protocol) ||
      !base.hostname || base.username || base.password || base.search || base.hash) {
    throw badRequest("Remote node URL must be HTTP(S), without embedded credentials, query or fragment");
  }
  base.pathname = base.pathname.replace(/\/+$/, "") + "/api/browse-directory";
  // Preserve only the current request's parameters; never trust a configured
  // URL's query string to alter the remote API destination.
  base.search = new URL(requestUrl, "http://fusion.invalid").search;
  return base.toString();
}

export function remoteDirectoryProxyFetchOptions(apiKey?: string): RequestInit {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return {
    method: "GET",
    headers,
    // Node's fetch follows redirects by default. A configured remote node must
    // not convert an authenticated directory request into a request to an
    // unrelated network endpoint, including an internal metadata service.
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  };
}
