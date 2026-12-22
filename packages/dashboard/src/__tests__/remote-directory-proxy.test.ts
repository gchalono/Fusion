import { afterEach, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { remoteDirectoryProxyFetchOptions, remoteDirectoryProxyUrl } from "../remote-directory-proxy.js";

describe("configured remote-node directory proxy security", () => {
  it("preserves an approved local/remote base and current request query", () => {
    expect(remoteDirectoryProxyUrl("http://127.0.0.1:4040/", "/api/browse-directory?path=%2Fdocs&nodeId=n1"))
      .toBe("http://127.0.0.1:4040/api/browse-directory?path=%2Fdocs&nodeId=n1");
    expect(remoteDirectoryProxyUrl("https://remote.example.test/prefix/", "/api/browse-directory?path=%2Fa"))
      .toBe("https://remote.example.test/prefix/api/browse-directory?path=%2Fa");
  });

  it("rejects non-HTTP targets, embedded credentials, and configured query/fragment", () => {
    for (const value of ["file:///etc/passwd", "ftp://host/f", "javascript:alert(1)",
      "http://user:password@host/", "https://host/?next=bad", "https://host/#fragment",
      "host.local:9090", ""]) {
      expect(() => remoteDirectoryProxyUrl(value, "/api/browse-directory")).toThrow();
    }
  });

  it("puts node API key in the header, never in a destination or redirect policy", () => {
    const opts = remoteDirectoryProxyFetchOptions("controller-test-placeholder");
    expect(opts.method).toBe("GET");
    expect(opts.redirect).toBe("error");
    expect(opts.headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer controller-test-placeholder" });
    expect(remoteDirectoryProxyFetchOptions().headers).not.toHaveProperty("Authorization");
  });
});

describe("remote-node redirect restriction with local HTTP servers", () => {
  const servers: Server[] = [];
  afterEach(async () => {
    await Promise.all(servers.splice(0).map(s => new Promise<void>(resolve => s.close(() => resolve()))));
  });

  const listen = async (server: Server): Promise<number> => {
    servers.push(server);
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    return (server.address() as AddressInfo).port;
  };

  it("does not follow an authenticated proxy redirect to another destination", async () => {
    let otherRequests = 0;
    const otherPort = await listen(createServer((_req, res) => {
      otherRequests++;
      res.end("unexpected redirected request");
    }));
    let originalRequests = 0;
    const firstPort = await listen(createServer((req, res) => {
      originalRequests++;
      expect(req.headers.authorization).toBe("Bearer controller-test-placeholder");
      res.writeHead(302, { Location: `http://127.0.0.1:${otherPort}/unapproved` });
      res.end();
    }));
    await expect(fetch(
      remoteDirectoryProxyUrl(`http://127.0.0.1:${firstPort}`, "/api/browse-directory?path=%2F"),
      remoteDirectoryProxyFetchOptions("controller-test-placeholder"),
    )).rejects.toThrow();
    expect(originalRequests).toBe(1);
    expect(otherRequests).toBe(0);
  });
});
