"""Original small repair tasks. Only each task's buggy source and public tests
enter the model context. Oracles and generated inputs remain host-side.

FNXC:RepositoryBenchmark 2026-12-18-22:21:
Measure generalization across distinct issue types, not repeated repairs of
support_queue. Fixed implementations are offline positive controls, not model
outputs or benchmark results. These are synthetic fixtures, not SWE-bench.
"""
from dataclasses import dataclass
import random

from repository_agent import canonical, Refused


@dataclass(frozen=True)
class Task:
    id: str
    objective: str
    baseline: dict
    repaired: dict
    public_inputs: tuple
    oracle: object
    sample: object
    # FNXC:RepositoryBenchmark 2026-12-19-18:50:
    # Successor public tests can assert the nonmutation invariant while
    # preserving the original v1 frozen test source byte-for-byte.
    check_unchanged: bool = False


def source(body):
    return body.strip() + "\n"


def task(id, objective, buggy, fixed, public, oracle, sample, *, helper=None):
    before = {"solution.py": source(buggy)}
    after = {"solution.py": source(fixed)}
    if helper:
        before["helper.py"], after["helper.py"] = map(source, helper)
    return Task(id, objective, before, after, tuple(public), oracle, sample)


def slug_oracle(value):
    return "-".join(value.lower().split())


def unique_oracle(values):
    keys = set()
    out = []
    for value in values:
        key = value.strip().casefold()
        if key not in keys:
            keys.add(key)
            out.append(value)
    return out


def union_oracle(intervals):
    return len({n for left, right in intervals for n in range(left, right)})


def page_oracle(data):
    items, page, size = data
    return [v for i, v in enumerate(items) if page >= 1 and size >= 1 and i // size + 1 == page]


def invoice_oracle(data):
    lines, discount = data
    amount = sum(cents * qty for cents, qty in lines)
    return (amount * (10000 - discount)) // 10000


def stock_oracle(data):
    stock, requests = data
    remaining = stock.copy()
    result = []
    for item, quantity in requests:
        accepted = quantity > 0 and remaining.get(item, 0) >= quantity
        result.append(accepted)
        if accepted:
            remaining[item] -= quantity
    return result


def reachable_oracle(data):
    graph, start = data
    reached = {start}
    while True:
        expanded = reached | {child for node in reached for child in graph.get(node, [])}
        if reached == expanded:
            return sorted(reached - {start})
        reached = expanded


def window_oracle(data):
    values, width = data
    if width <= 0 or width > len(values):
        return []
    return [sum(values[i:i+width]) for i in range(len(values) - width + 1)]


def path_oracle(value):
    # Only pure lexical POSIX paths; never consult the filesystem.
    stack = []
    for part in value.split("/"):
        if part == "..":
            if stack:
                stack.pop()
        elif part not in ("", "."):
            stack.append(part)
    return "/" + "/".join(stack)


def event_oracle(events):
    winners = {}
    for i, (user, stamp, status) in enumerate(events):
        if user not in winners or (stamp, i) > winners[user][:2]:
            winners[user] = (stamp, i, status)
    return [[user, winners[user][2]] for user in sorted(winners)]


def words(rng):
    return rng.choice([" Alpha ", "BETA", " beta ", "aLpHa", "Gamma", "", " x "])
def sample_slug(rng):
    return rng.choice([" ", "  ", "\t", "\n"]).join(
        [rng.choice(["Hello", "WORLD", "FoO", "Bar", ""]) for _ in range(rng.randint(2, 8))])
def sample_intervals(rng):
    return [[a, a + rng.randrange(0, 9)] for a in [rng.randrange(-9, 15) for _ in range(rng.randint(1, 8))]]
def sample_graph(rng):
    nodes = list("abcdef")
    return [{node: rng.sample(nodes, rng.randrange(0, 5)) for node in nodes}, rng.choice(nodes)]


TASKS = (
    task("normalize-slug", "Normalize words to lowercase, discard surrounding and repeated whitespace, and join words with one hyphen; empty whitespace yields an empty string.",
         """def solve(value):
    return value.lower().replace(" ", "-")""",
         """def solve(value):
    return "-".join(value.lower().split())""",
         ("  Hello   WORLD ", "FOO\tBar", "   "), slug_oracle, sample_slug),
    task("stable-deduplicate", "Remove duplicates using stripped casefolded strings as keys; preserve the first original string and encounter order.",
         """def solve(values):
    return sorted(set(values))""",
         """def solve(values):
    seen = set()
    result = []
    for value in values:
        key = value.strip().casefold()
        if key not in seen:
            seen.add(key)
            result.append(value)
    return result""",
         ([" b ", "A", "B", "a"], ["x", "X", "y"], []), unique_oracle,
         lambda r: [words(r) for _ in range(r.randint(2, 12))]),
    task("interval-coverage", "Return the integer length of the union of half-open intervals [start,end); endpoints are integers and start <= end. Overlap must not be double-counted.",
         """def solve(intervals):
    return sum(right-left for left, right in intervals)""",
         """def solve(intervals):
    total = 0
    end = None
    for left, right in sorted(intervals):
        if end is None or left > end:
            total += right-left
            end = right
        elif right > end:
            total += right-end
            end = right
    return total""",
         ([[1,5],[3,8]], [[4,5],[1,4]], [[0,0]]), union_oracle, sample_intervals),
    task("page-offset", "Return the one-based page of items with the requested page size. Nonpositive page or size returns an empty list; do not mutate items.",
         """def solve(data):
    items, page, size = data
    return items[page*size:(page+1)*size]""",
         """def solve(data):
    items, page, size = data
    if page <= 0 or size <= 0:
        return []
    start = (page-1)*size
    return items[start:start+size]""",
         (([1,2,3,4,5],1,2),([1,2,3],2,2),([1,2],0,1)), page_oracle,
         lambda r: [list(range(r.randrange(0,20))),r.randrange(-1,8),r.randrange(-1,7)]),
    task("invoice-cents", "Compute the sum of integer price-in-cents times quantity across lines, then apply the discount in basis points, flooring the discounted total exactly once. Fix both quantity and rounding.",
         """from helper import discounted

def solve(data):
    lines, discount = data
    return discounted(sum(cents for cents, qty in lines), discount)""",
         """from helper import discounted

def solve(data):
    lines, discount = data
    return discounted(sum(cents * qty for cents, qty in lines), discount)""",
         (([[99,3],[101,2]], 1750), ([[1,1]], 10), ([],0)), invoice_oracle,
         lambda r: [[[r.randrange(1,1500),r.randrange(0,8)] for _ in range(r.randrange(0,8))],r.randrange(0,10001)],
         helper=("""def discounted(total, basis_points):
    return round(total*(10000-basis_points)/10000)""",
                 """def discounted(total, basis_points):
    return total*(10000-basis_points)//10000""")),
    task("stock-reservation", "Process requests sequentially; accept only positive quantities that can be fulfilled from remaining stock, deduct only accepted quantities, return booleans, and leave inputs unchanged.",
         """def solve(data):
    stock, requests = data
    return [stock.get(item,0) >= quantity for item, quantity in requests]""",
         """def solve(data):
    stock, requests = data
    remaining = dict(stock)
    answers = []
    for item, qty in requests:
        accepted = qty > 0 and remaining.get(item,0) >= qty
        answers.append(accepted)
        if accepted:
            remaining[item] -= qty
    return answers""",
         (({"a":3}, [["a",2],["a",2]]), ({"a":1}, [["a",0],["b",1]]), ({}, [])), stock_oracle,
         lambda r: [{x:r.randrange(0,10) for x in "abc"}, [[r.choice("abcd"),r.randrange(-1,6)] for _ in range(r.randrange(1,12))]]),
    task("dependency-closure", "Return all transitively reachable dependency names from a start node, sorted and unique, excluding the start node even with cycles or self-loops. Missing nodes have no outgoing edges.",
         """def solve(data):
    graph, start = data
    return sorted(graph.get(start, []))""",
         """def solve(data):
    graph, start = data
    visited = {start}
    pending = list(graph.get(start, []))
    while pending:
        node = pending.pop()
        if node not in visited:
            visited.add(node)
            pending.extend(graph.get(node, []))
    return sorted(visited - {start})""",
         (({"a":["b"],"b":["c"]},"a"), ({"a":["a","b","b"],"b":["a"]},"a"), ({}, "a")),
         reachable_oracle, sample_graph),
    task("rolling-sum", "Return sums for every consecutive full window of width, including the final complete window. Zero, negative, or oversized widths yield an empty list.",
         """def solve(data):
    values, width = data
    return [sum(values[i:i+width]) for i in range(len(values)-width)]""",
         """def solve(data):
    values, width = data
    if width <= 0 or width > len(values):
        return []
    total = sum(values[:width])
    result = [total]
    for i in range(width, len(values)):
        total += values[i]-values[i-width]
        result.append(total)
    return result""",
         (([1,2,3,4],2), ([7],1),([1,2],0)), window_oracle,
         lambda r: [[r.randrange(-10,11) for _ in range(r.randrange(0,12))],r.randrange(-2,14)]),
    task("lexical-path", "Normalize an absolute slash-separated POSIX-style path lexically: ignore repeated slashes and dot, resolve dot-dot without moving above root, never access the filesystem, and return an absolute path.",
         """def solve(value):
    return "/" + "/".join(part for part in value.split("/") if part and part != ".")""",
         """def solve(value):
    stack = []
    for part in value.split("/"):
        if part == "..":
            if stack:
                stack.pop()
        elif part and part != ".":
            stack.append(part)
    return "/" + "/".join(stack)""",
         ("/a/b/../c", "/../../a//./", "/"), path_oracle,
         lambda r: "/" + "/".join(r.choice(["a", "b", ".", "..", "", "file.txt"]) for _ in range(r.randrange(2,12)))),
    task("latest-events", "Return one [user,status] pair per user sorted by user. Choose the event with greatest timestamp; on a timestamp tie choose the later input event. Leave inputs unchanged.",
         """from helper import newer

def solve(events):
    winners = {}
    for user, stamp, status in events:
        if user not in winners or newer(stamp, winners[user][0]):
            winners[user] = (stamp, status)
    return [[user, value[1]] for user, value in winners.items()]""",
         """from helper import newer

def solve(events):
    winners = {}
    for user, stamp, status in events:
        if user not in winners or newer(stamp, winners[user][0]):
            winners[user] = (stamp, status)
    return [[user, winners[user][1]] for user in sorted(winners)]""",
         ([["z",1,"on"],["a",3,"on"],["z",1,"off"]], [["a",4,"old"],["a",2,"new"]], []),
         event_oracle, lambda r: [[r.choice("abcd"),r.randrange(0,5),r.choice(["on","off","idle"])] for _ in range(r.randrange(2,12))],
         helper=("""def newer(stamp, previous):
    return stamp > previous""", """def newer(stamp, previous):
    return stamp >= previous""")),
)

TASK_BY_ID = {spec.id: spec for spec in TASKS}


def cases(spec, seed, count=12):
    """Generate distinct held-out JSON values, excluding each public example."""
    rng = random.Random(seed)
    seen = {canonical(value) for value in spec.public_inputs}
    output = []
    for _ in range(2000):
        value = spec.sample(rng)
        encoded = canonical(value)
        if encoded not in seen:
            seen.add(encoded)
            output.append(value)
        if len(output) == count:
            return output
    raise Refused("benchmark_case_generation_exhausted")
