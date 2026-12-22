# M1 application specification (proposed by Merlin R-P1, pending operator/Claude-1/C confirmation)

Status: PROPOSED in Issue #23 comment 7964508567 because `fusion/production/m1/`
did not exist and Workstream C owns the assignment. Tests in this directory are
derived from this spec alone. If Claude-1/C finalize a different spec, tests must
be re-derived from that spec before the run; acceptance must not be weakened to
fit a candidate.

## Ledgerline expense API
- Node >=20, standard library only, no external dependencies. Multi-file app in
  the pinned candidate repo (proposed base: `gchalono/test-app` empty root
  `a8257eec7`, or C's seeded base — pin exact SHA in the run receipt).
- `npm start` serves HTTP on `PORT` (default 3000). State persists to `DATA_FILE`
  env path (default `./data.json`), atomic writes, restart durability.
- `GET /health` -> 200 `{status:"ok"}`. `GET /` -> HTML naming the app with a form.
- `POST /api/register {email,password}` -> 201; duplicate 409; invalid email or
  password <8 chars 400. Passwords salted-hashed, never returned.
- `POST /api/login` -> 200 `{token}` (>=32 chars); wrong credentials 401.
- Bearer auth on all `/api/expenses*`; missing/forged token 401.
- Create expense `{amountCents positive integer, category 1-50 chars, date real
  YYYY-MM-DD, note? <=500}` -> 201 with server id. Float/zero/negative/string
  cents, impossible dates, oversized fields -> 400.
- List own expenses only; `category`, `from`, `to`, `limit`, `offset`; sorted
  date-desc. Get/patch/delete own by id; another user's id -> 404 for all three
  (no existence leak). Delete -> 204, then 404.
- `GET /api/expenses/summary?month=YYYY-MM` -> own `totalCents`, `count`,
  `byCategory`; bad month 400.
- Malformed JSON 400; body >64KB 413; unknown route 404; errors JSON
  `{error:{code,message}}`.
- Parallel creates: unique ids, no lost writes. README documents run/config.
