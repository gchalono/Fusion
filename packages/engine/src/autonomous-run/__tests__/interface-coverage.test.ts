/**
 * FNXC:AutonomousRunInterfaceCoverage 2026-12-23-10:20:
 * Historical failure: the M1-A delivery (test-app PR #6, commit 9d7d0d32, frozen Ledgerline SPEC) shipped two tests that never exercised the summary, item, PATCH or DELETE endpoints; acceptance later found the summary route shadowed (404) and PATCH storing id and password.
 * The coverage check must name exactly those untested endpoints from the spec, and generalize to unrelated stacks (supertest, Python requests and f-strings, Go httptest) without counting a neighbouring request's method.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { exercises, formatEndpoint, specEndpoints, uncoveredEndpoints, type SourceFile } from "../interface-coverage.js";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const names = (task: string, tests: SourceFile[]) => uncoveredEndpoints(specEndpoints(task), tests).map(formatEndpoint);

describe("specification endpoints", () => {
  it("reads every endpoint of the frozen M1 Ledgerline spec, dropping query strings and duplicates", () => {
    expect(specEndpoints(fixture("ledgerline-execution-task.md")).map(formatEndpoint)).toEqual([
      "GET /health", "GET /", "POST /api/register", "POST /api/login", "POST /api/expenses", "GET /api/expenses",
      "GET /api/expenses/<id>", "PATCH /api/expenses/<id>", "DELETE /api/expenses/<id>", "GET /api/expenses/summary",
    ]);
  });

  it("ignores prose that only mentions a method and paths without a method", () => {
    expect(specEndpoints("Use GET requests where possible. The /api/items path is reserved. GETS /x is not a method.")).toEqual([]);
    expect(specEndpoints("Expose `PUT /v1/users/{id}`, and PUT /v1/users/{id}.")).toEqual([{ method: "PUT", path: "/v1/users/{id}" }]);
  });
});

describe("historical failure: M1-A delivered suite (test-app PR #6, 9d7d0d32)", () => {
  it("names exactly the endpoints the delivered tests never exercised, including the shadowed summary and the PATCH", () => {
    const tests = ["api.test.js", "store.test.js"].map((name) => ({ path: `test/${name}`, text: fixture(`m1a-delivered-tests/${name}`) }));
    expect(names(fixture("ledgerline-execution-task.md"), tests)).toEqual([
      "GET /", "GET /api/expenses/<id>", "PATCH /api/expenses/<id>", "DELETE /api/expenses/<id>", "GET /api/expenses/summary",
    ]);
  });
});

describe("unrelated adversarial fixtures", () => {
  it("supertest (Express notes API): all specified endpoints exercised, parameters interpolated", () => {
    const task = "Endpoints: GET /notes, POST /notes, GET /notes/:id, PATCH /notes/:id, DELETE /notes/:id, GET /notes/stats.";
    const tests = [{ path: "test/notes.test.ts", text: [
      "const res = await request(app).get('/notes');",
      "await request(app).post('/notes').send({ title: 'a' });",
      "await request(app).get(`/notes/${id}`);",
      "await request(app)",
      "  .patch(`/notes/${id}`)",
      "  .send({ id: 'forged' });",
      "await request(app).delete('/notes/' + id);", // concatenation: not visible, reported
      "await request(app).get('/notes/stats?from=2026-01-01');",
    ].join("\n") }];
    expect(names(task, tests)).toEqual(["DELETE /notes/:id"]);
  });

  it("does not credit a method named on a neighbouring line or a different method on the same path", () => {
    const task = "GET /api/items/:id, PATCH /api/items/:id, DELETE /api/items/:id";
    const tests = [{ path: "items.test.js", text: "await call('PATCH', '/api/other');\nconst r = await call('GET', `/api/items/${id}`);\nawait call('DELETE', '/api/elsewhere/1');" }];
    expect(names(task, tests)).toEqual(["PATCH /api/items/:id", "DELETE /api/items/:id"]);
  });

  it("Python requests with f-strings and FastAPI-style parameters", () => {
    const task = "Implement GET /orders/{order_id}, PUT /orders/{order_id} and GET /orders/summary.";
    const tests = [{ path: "tests/test_orders.py", text: 'r = client.get(f"/orders/{oid}")\nclient.put(f"/orders/{oid}", json={"id": 9})\n' }];
    expect(names(task, tests)).toEqual(["GET /orders/summary"]);
  });

  it("Go httptest with an explicit method string", () => {
    const task = "POST /v1/tokens issues a token; DELETE /v1/tokens/:id revokes it.";
    const tests = [{ path: "api/tokens_test.go", text: 'req := httptest.NewRequest("POST", "/v1/tokens", body)\nreq2 := httptest.NewRequest(http.MethodDelete, "/v1/tokens/42", nil)\n' }];
    // http.MethodDelete names no method literal: reported uncovered (a heuristic limit, which only triggers a correction and reviewer probing).
    expect(names(task, tests)).toEqual(["DELETE /v1/tokens/:id"]);
  });

  it("a static path never satisfies a different static path, and a parameter needs a non-empty segment", () => {
    expect(exercises({ path: "t.js", text: "get('/api/expenses/123')" }, { method: "GET", path: "/api/expenses/summary" })).toBe(false);
    expect(exercises({ path: "t.js", text: "get('/api/expenses/summary')" }, { method: "GET", path: "/api/expenses/:id" })).toBe(true);
    expect(exercises({ path: "t.js", text: "get('/api/expenses/')" }, { method: "GET", path: "/api/expenses/:id" })).toBe(false);
    // An interpolated segment only satisfies a parameter: requesting /api/expenses/${id} never proves the fixed summary path was exercised.
    expect(exercises({ path: "t.js", text: "get(`/api/expenses/${id}`)" }, { method: "GET", path: "/api/expenses/summary" })).toBe(false);
  });

  it("reports nothing when the assignment specifies no endpoints", () => {
    expect(names("Add a subtract function to calc.py with tests.", [])).toEqual([]);
  });
});
