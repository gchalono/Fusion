/**
 * FNXC:AutonomousRunDelivery 2026-12-23-23:12:
 * Repository acquisition behind an HTTPS proxy failed ("Could not resolve host") because the isolated checkout environment dropped the operator's proxy and CA settings.
 * Only network transport variables pass through; git config, credential and arbitrary controller variables stay isolated.
 */
import { describe, expect, it } from "vitest";
import { CHECKOUT_NETWORK_ENV, checkoutNetworkEnv } from "../workspace.js";

describe("checkout network environment", () => {
  it("passes only proxy and CA settings from the controller", () => {
    const env = checkoutNetworkEnv({
      HTTPS_PROXY: "http://127.0.0.1:3128", no_proxy: "localhost", GIT_SSL_CAINFO: "/etc/ca.pem", SSL_CERT_FILE: "/etc/ca.pem",
      GIT_CONFIG_GLOBAL: "/home/op/.gitconfig", GIT_ASKPASS: "/bin/askpass", GH_TOKEN: "secret", OPENAI_API_KEY: "secret", HOME: "/home/op", HTTP_PROXY: "http://plain", EMPTY: "",
    });
    expect(env).toEqual({ HTTPS_PROXY: "http://127.0.0.1:3128", no_proxy: "localhost", GIT_SSL_CAINFO: "/etc/ca.pem", SSL_CERT_FILE: "/etc/ca.pem" });
  });

  it("never allowlists credentials, git config or plain-HTTP proxies", () => {
    for (const name of CHECKOUT_NETWORK_ENV) expect(name).toMatch(/^(HTTPS_PROXY|https_proxy|NO_PROXY|no_proxy|GIT_SSL_CA(INFO|PATH)|SSL_CERT_(FILE|DIR)|CURL_CA_BUNDLE)$/);
    expect(checkoutNetworkEnv({ HTTPS_PROXY: "" })).toEqual({});
  });
});
