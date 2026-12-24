/**
 * FNXC:AutonomousRunPlanning 2026-12-23-03:56:
 * Operator directive after M1 run 51236857612 and Claude-2's planning audit (PR #112): establish a stable, source-linked requirement inventory before planning, and require planner review obligations to cite its identifiers.
 * The inventory is deterministic: the same assignment text always yields the same identifiers, so a resumed or corrected plan cites the same requirements.
 * Every list item and every prose paragraph of the assignment is one requirement, kept verbatim with its source line and section; a compound bullet stays one requirement and is never split or paraphrased, so its full meaning reaches the reviewer.
 * A nested item records its parent. A parent item with nested items introduces them (for example a route and its outcomes): it is implied by citing its children and is never required on its own, because each child is presented under it.
 * Fenced code belongs to the requirement it follows.
 *
 * FNXC:AutonomousRunPlanning 2026-12-23-03:56:
 * Structural versus semantic coverage: the gate here proves only that every requirement identifier is cited by some obligation, that no unknown identifier is cited and that no obligation groups more than the supported number.
 * A cited identifier is not proof that the obligation preserves the requirement's meaning. Semantic coverage is delegated to the reviewer, who judges each cited requirement against its verbatim inventory text, not against the planner's wording, and must mark every one of them met.
 *
 * FNXC:AutonomousRunPlanning 2026-12-23-04:49:
 * Claude-2 review R1 (PR #113): an introducer can carry substantive requirements of its own (the M1 request body shapes of register and login, "which combine" for the list filters) that no child restates.
 * An introducer stays exempt from citation, but every nested requirement is presented and judged as its full context: the text of each enclosing introducer followed by its own text (requirementText). Citing any child therefore puts the introducer's content under judgement, and the required count of the M1 payload stays 65.
 * Claude-2 review R3: structures that would silently merge separate requirements into one identifier are either parsed as separate items or refused.
 * Table rows, lettered list items (a. / a)) and blockquoted list items are separate requirements; a table's header row introduces its rows.
 * A code fence that never closes is refused before planning (inventoryStructureProblems) instead of swallowing every following line; its opening line is kept as ordinary text so the inventory itself never loses the lines after it.
 * A fence closes only on a line holding nothing but the same fence character repeated at least as often as the opener (CommonMark), so an inner "```json" line cannot end a block early.
 */
import { duplicateKey, planDiagnostics, type PlanShape } from "./plan-quality.js";
import { reviewVerdictTokens } from "./review-capacity.js";

export interface InventoryItem {
  /** Stable identifier, S-001 onwards in source order. */
  id: string;
  /** Verbatim requirement text (prose lines joined with spaces; fenced code kept with its line breaks). */
  text: string;
  /** 1-based source line of the requirement's first line in the assignment. */
  line: number;
  /** Nearest preceding Markdown heading, or "" before the first heading. */
  section: string;
  /** Nesting depth: 0 for a paragraph or top-level item. */
  depth: number;
  /** Identifier of the enclosing list item, for a nested item. */
  parent?: string;
  /** Whether nested items follow this item (it introduces them and is implied by citing them). */
  introducer: boolean;
  /** Set when a controller check enforces the item mechanically, so no planner obligation needs to cite it (see markEnforced). */
  enforced?: "source-scope";
}

// Bullets: -, *, +, numbered (1. / 1)) and lettered (a. / a)) items.
const BULLET = /^(\s*)(?:[-*+]|\d+[.)]|[A-Za-z][.)])\s+(.*)$/;
const HEADING = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const FENCE_OPEN = /^(\s*)(`{3,}|~{3,})(.*)$/;
// Blockquote markers ("> ", nested "> > ") are removed before a line is classified.
const QUOTE = /^\s{0,3}(?:>\s?)+/;
const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
export const REQUIREMENT_ID = /\bS-\d{3,}\b/g;

/** Index of the line closing the fence opened at `start`, or -1 when it never closes. */
function fenceEnd(lines: readonly string[], start: number, marker: string): number {
  const char = marker[0]!;
  for (let j = start + 1; j < lines.length; j++) {
    const run = /^\s*([`~]+)\s*$/.exec(lines[j]!.replace(QUOTE, ""));
    if (run && run[1]![0] === char && [...run[1]!].every((c) => c === char) && run[1]!.length >= marker.length) return j;
  }
  return -1;
}

const isTableRow = (line: string) => line.includes("|") && line.trim().length > 1;

function parseInventory(task: string): { items: InventoryItem[]; problems: string[] } {
  const lines = task.split(/\r?\n/);
  type Open = { item: InventoryItem; indent: number; parts: string[] };
  const items: Open[] = [];
  const problems: string[] = [];
  let section = "";
  let stack: Open[] = [];
  let current: Open | undefined;
  let blankSince = false;
  /** Header row of the table being read; its rows are nested under it. */
  let table: Open | undefined;
  const create = (line: number, depth: number, indent: number, parent: Open | undefined, first: string): Open => {
    const open: Open = {
      item: { id: `S-${String(items.length + 1).padStart(3, "0")}`, text: "", line, section, depth, introducer: false, ...(parent ? { parent: parent.item.id } : {}) },
      indent, parts: [first],
    };
    if (parent) parent.item.introducer = true;
    items.push(open);
    return open;
  };
  for (let i = 0; i < lines.length; i++) {
    const quoted = QUOTE.test(lines[i]!);
    const raw = lines[i]!.replace(QUOTE, "");
    const opener = FENCE_OPEN.exec(raw);
    // A backtick fence's info string cannot contain a backtick (CommonMark).
    if (opener && !(opener[2]![0] === "`" && opener[3]!.includes("`"))) {
      const end = fenceEnd(lines, i, opener[2]!);
      if (end < 0) {
        problems.push(`the code fence opened at line ${i + 1} (${raw.trim().slice(0, 40)}) is never closed, so the lines after it cannot be separated into requirements; close the fence`);
      } else {
        table = undefined;
        const fenceIndent = opener[1]!.length;
        const block = [raw.trim()];
        for (let j = i + 1; j <= end; j++) {
          // Only the quote marker of the enclosing blockquote is removed; ">" characters inside the code are content.
          const content = quoted ? lines[j]!.replace(/^\s{0,3}>\s?/, "") : lines[j]!;
          block.push(content.slice(Math.min(fenceIndent, content.length - content.trimStart().length)).trimEnd());
        }
        const owner = current ?? items[items.length - 1] ?? (current = create(i + 1, 0, 0, undefined, ""));
        owner.parts.push(`\n${block.join("\n")}\n`);
        i = end;
        blankSince = false;
        continue;
      }
    }
    if (!raw.trim()) { blankSince = true; table = undefined; continue; }
    // A table: a header row followed by a delimiter row; each later row containing "|" is one requirement under the header.
    if (table && isTableRow(raw)) {
      current = create(i + 1, table.item.depth + 1, table.indent + 1, table, raw.trim());
      blankSince = false;
      continue;
    }
    table = undefined;
    // The delimiter row must contain a pipe, so a paragraph line followed by a "---" rule is not taken for a table.
    if (isTableRow(raw) && i + 1 < lines.length && TABLE_DELIMITER.test(lines[i + 1]!.replace(QUOTE, "")) && /\|/.test(lines[i + 1]!) && lines[i + 1]!.includes("-")) {
      stack = [];
      table = current = create(i + 1, 0, 0, undefined, raw.trim());
      i++;
      blankSince = false;
      continue;
    }
    const heading = HEADING.exec(raw);
    if (heading) {
      section = heading[1]!.trim();
      stack = []; current = undefined; blankSince = false;
      continue;
    }
    const bullet = BULLET.exec(raw);
    if (bullet) {
      const indent = bullet[1]!.length;
      while (stack.length && stack[stack.length - 1]!.indent >= indent) stack.pop();
      const parent = stack[stack.length - 1];
      current = create(i + 1, parent ? parent.item.depth + 1 : 0, indent, parent, bullet[2]!.trim());
      stack.push(current);
      blankSince = false;
      continue;
    }
    const indent = raw.length - raw.trimStart().length;
    const continuesItem = current && stack.includes(current) && (!blankSince || indent > current.indent);
    const continuesParagraph = current && !stack.includes(current) && !blankSince;
    if (current && (continuesItem || continuesParagraph)) current.parts.push(raw.trim());
    else {
      // A paragraph at the margin ends any open list.
      if (indent === 0) stack = [];
      current = create(i + 1, 0, indent, undefined, raw.trim());
      /*
      FNXC:AutonomousRunPlanning 2026-12-23-19:55:
      Spec-only smoke run 51421078987: a one-line label such as "Requirements:" directly before a list became its own requirement (S-002), which no obligation can satisfy, and the reviewer escalated it.
      A one-line paragraph ending in ":" whose next non-blank line is a list item introduces that list, exactly like a parent bullet: its items nest under it, so it is exempt from citation and its text reaches the reviewer as each item's context.
      Only a bare label (at most four plain words, no code or numbers) qualifies; a label with content of its own ("`GET /api/expenses` (authenticated):") stays a required requirement, so the M1 inventory is unchanged.
      */
      let next = i + 1;
      while (next < lines.length && !lines[next]!.replace(QUOTE, "").trim()) next++;
      if (/^[A-Za-z][A-Za-z ]{0,40}:$/.test(raw.trim()) && raw.trim().split(/\s+/).length <= 4 && next < lines.length && BULLET.test(lines[next]!.replace(QUOTE, ""))) {
        current.indent = -1;
        stack = [current];
      }
    }
    blankSince = false;
  }
  return {
    items: items
      .map(({ item, parts }) => ({ ...item, text: parts.filter(Boolean).join(" ").replace(/ \n/g, "\n").replace(/\n /g, "\n").trim() }))
      .filter(item => item.text),
    problems,
  };
}

/**
 * FNXC:AutonomousRunPlanning 2026-12-23-05:54:
 * Operator directive after M1 live run 51257291642: separate mechanically enforced constraints from semantic engineering obligations, and stop requiring planner citations for permitted file paths while preserving controller enforcement.
 * The M1 payload ends with a generated section listing the operator-authorized paths ("this list is generated from and exactly matches the enforced source-scope allowlist"); checkSourceTree (source-scope.ts) refuses any change outside them before review, approval and delivery, so a reviewer judgement adds nothing, and these 15 items took 4 of the corrected plan's 26 criteria.
 * A section is enforced only when its list is exactly the scope's permitted paths (same set, nothing more or less), optionally preceded by one lead-in item; every item in it is then marked enforced and stays in the inventory, visible to every role, but is not required to be cited.
 * Without a scope, or when a section differs from the allowlist in any path, nothing is exempted.
 */
function markEnforced(items: InventoryItem[], permittedPaths: readonly string[]): InventoryItem[] {
  const permitted = new Set(permittedPaths);
  if (!permitted.size) return items;
  const bare = (text: string) => text.replace(/^`(.*)`$/, "$1").trim();
  const enforcedSections = new Set<string>();
  for (const section of new Set(items.map(item => item.section))) {
    const members = items.filter(item => item.section === section);
    const firstPath = members.findIndex(item => permitted.has(bare(item.text)));
    if (firstPath < 0 || firstPath > 1) continue;
    const paths = members.slice(firstPath);
    if (paths.length !== permitted.size || !paths.every(item => permitted.has(bare(item.text))) || new Set(paths.map(item => bare(item.text))).size !== permitted.size) continue;
    enforcedSections.add(section);
  }
  return items.map(item => enforcedSections.has(item.section) ? { ...item, enforced: "source-scope" as const } : item);
}

/** Deterministic inventory of an assignment. An empty or whitespace-only assignment yields no requirements. `permittedPaths` (the source scope's allowlist) marks the section that only restates it as enforced. */
export const buildRequirementInventory = (task: string, permittedPaths: readonly string[] = []): InventoryItem[] => markEnforced(parseInventory(task).items, permittedPaths);

/** Structural problems that would make the inventory lose requirements (an unclosed code fence); the pipeline refuses the assignment before planning when any exist. */
export const inventoryStructureProblems = (task: string): string[] => parseInventory(task).problems;

/** Explicit refusal text for an assignment whose structure cannot be inventoried, raised before any planner request. */
export function structureFailure(task: string): string | undefined {
  const problems = inventoryStructureProblems(task);
  return problems.length ? `assignment cannot be split into requirements without losing some: ${problems.join("; ")}` : undefined;
}

/**
 * Text a requirement is presented and judged by: the text of every enclosing introducer, outermost first, followed by its own text.
 * A child such as "Success: 201." is thereby judged together with "POST /api/register with JSON body {...}:" (Claude-2 review R1).
 */
export function requirementText(inventory: readonly InventoryItem[], item: InventoryItem): string {
  const byId = new Map(inventory.map((entry) => [entry.id, entry]));
  const chain: string[] = [item.text];
  for (let parent = item.parent ? byId.get(item.parent) : undefined; parent; parent = parent.parent ? byId.get(parent.parent) : undefined) chain.unshift(parent.text);
  return chain.join(" ");
}

/** Requirements an obligation must cite: every requirement except an introducer (implied by its nested requirements) and an item a controller check enforces mechanically. */
export const requiredRequirements = (inventory: readonly InventoryItem[]) => inventory.filter(item => !item.introducer && !item.enforced);

/** Traceability applies when an assignment has more than one requirement; with a single requirement every obligation traces to it. */
export const isTraced = (inventory: readonly InventoryItem[]) => inventory.length > 1;

/** Identifiers cited by a criterion, unique, in order of first citation. */
export const citedRequirements = (criterion: string): string[] => [...new Set(criterion.match(REQUIREMENT_ID) ?? [])];

const ENFORCED_NOTE = "(enforced by the controller's file-scope check; no citation needed)";

/**
 * Outline of the inventory for prompts: one line per requirement, nested items indented under their introducer.
 * FNXC:AutonomousRunPlanning 2026-12-23-04:49: each nested requirement is shown with its full context (requirementText), so the planner, the coder and the reviewer judge it together with its introducer's content.
 */
export function formatInventory(inventory: readonly InventoryItem[]): string {
  let section: string | undefined;
  const out: string[] = [];
  for (const item of inventory) {
    if (item.section !== section) { section = item.section; if (section) out.push(`[${section}]`); }
    const note = item.enforced ? ` ${ENFORCED_NOTE}` : item.introducer ? " (introduces the items below it; each of them repeats this text)" : "";
    out.push(`${"  ".repeat(item.depth)}${item.id}${note}: ${requirementText(inventory, item).replace(/\n/g, "\n" + "  ".repeat(item.depth + 1))}`);
  }
  return out.join("\n");
}

/**
 * Planner instruction that accompanies the inventory in the planning and correction prompts.
 * FNXC:AutonomousRunPlanning 2026-12-23-04:08: the recorded plans restated about 10 of the 3 operator checks' behaviors; the planner is told they are judged separately so it does not spend entries on them.
 * FNXC:AutonomousRunPlanning 2026-12-23-05:54: citation is now guidance, not a refusal ground: the controller appends a verbatim obligation for every requirement the plan does not cite (normalizeObligations), so the planner is asked to cite what each entry covers and to cite each identifier once, and is told what the controller does with the rest.
 */
export function inventoryPlanningSection(inventory: readonly InventoryItem[], operatorChecks: readonly string[] = []): string {
  return `\n\nRequirement inventory (generated by the controller from the assignment above; each line is a requirement quoted verbatim with a stable identifier):\n<requirements>\n${formatInventory(inventory)}\n</requirements>\nBegin each acceptanceCriteria entry with the identifiers of the requirements it covers in square brackets, for example "[S-012, S-013] POST /api/register: ...", and cite each identifier in only one entry. Group requirements of the same route or feature into one entry; an entry may cite as many identifiers as it covers. Any requirement you do not cite is added by the controller as its own obligation quoting the inventory text, so never drop a requirement to save entries; items marked ${ENFORCED_NOTE} need no entry. The reviewer judges every cited requirement against its text above, not against your wording, so add no obligation the text does not state and leave choices it leaves open to the implementation.${operatorChecks.length ? `\nThe controller already judges these operator checks separately and lists them before your acceptanceCriteria: ${operatorChecks.map((c, i) => `OP-${String(i + 1).padStart(3, "0")} ${c}`).join("; ")}. Do not add entries that only restate them.` : ""}`;
}

export interface NormalizedObligations {
  /** Planner obligations after deterministic bookkeeping, followed by the controller-added obligations for uncited requirements. */
  obligations: string[];
  /** One line per bookkeeping action, for the run's event log. */
  notes: string[];
}

/**
 * FNXC:AutonomousRunPlanning 2026-12-23-05:54:
 * Operator directive: do not delegate deterministic bookkeeping to an LLM. Both M1 planning failures were bookkeeping, not engineering: run 51236857612 cited no identifiers, and run 51257291642 left 3 uncited, over-grouped 3 entries and cited 6 identifiers more than once.
 * The controller now performs exactly the bookkeeping it can perform without judgement, and never refuses a plan for it (an untraced, single-requirement assignment gets only the merge of repeated entries):
 * an unknown identifier is removed from the entry that cites it; an entry that duplicates an earlier one (duplicateKey) is dropped; every required requirement no entry cites gets a controller-added obligation per section that cites it and quotes its full requirementText verbatim, so the reviewer judges it against the assignment's own words.
 * An identifier cited by several entries is kept (each citing entry is judged); it only costs reviewer capacity, which the plan gate accounts for.
 * Coverage is therefore complete by construction: every required identifier is cited by at least one obligation, and createRequirements verifies it again.
 */
export function normalizeObligations(inventory: readonly InventoryItem[], obligations: readonly string[]): NormalizedObligations {
  const traced = isTraced(inventory);
  const known = new Set(inventory.map(item => item.id));
  const notes: string[] = [];
  const seen = new Set<string>();
  const kept: string[] = [];
  obligations.forEach((original, index) => {
    const unknown = traced ? citedRequirements(original).filter(id => !known.has(id)) : [];
    let obligation = original;
    if (unknown.length) {
      obligation = original.replace(REQUIREMENT_ID, id => known.has(id) ? id : "").replace(/\[\s*(?:,\s*)*/g, "[").replace(/(?:\s*,)+\s*\]/g, "]").replace(/,(?:\s*,)+/g, ",").replace(/^\s*\[\s*\]\s*/, "").trim();
      notes.push(`acceptanceCriteria entry ${index + 1}: removed unknown requirement identifier(s) ${unknown.join(", ")}`);
    }
    const key = duplicateKey(obligation);
    if (!key) return;
    if (seen.has(key)) { notes.push(`acceptanceCriteria entry ${index + 1} repeats an earlier entry and was merged into it`); return; }
    seen.add(key);
    kept.push(obligation);
  });
  if (!traced) return { obligations: kept, notes };
  const cited = new Set(kept.flatMap(citedRequirements));
  const uncited = requiredRequirements(inventory).filter(item => !cited.has(item.id));
  const sections = [...new Set(uncited.map(item => item.section))];
  for (const section of sections) {
    const group = uncited.filter(item => item.section === section);
    kept.push(`[${group.map(item => item.id).join(", ")}] ${section || "Assignment"} (controller-added: requirements the plan did not cite, quoted verbatim): ${group.map(item => requirementText(inventory, item)).join(" | ")}`);
  }
  if (uncited.length) notes.push(`added ${sections.length} controller obligation(s) for ${uncited.length} uncited requirement(s): ${uncited.map(item => item.id).join(", ")}`);
  return { obligations: kept, notes };
}

export interface ReviewCapacity {
  /** Operator behavioral checks the controller places before the planner's obligations. */
  operatorChecks: readonly string[];
  /** Controller criteria placed after them (STANDARD_CRITERIA). */
  standardCriteria: readonly string[];
  /** Tokens the reviewer's structured verdict may use (reviewVerdictBudget of the run's per-call output cap). */
  budgetTokens: number;
}

/** The criteria the reviewer will judge for these obligations, in the pipeline's order. */
const reviewCriteria = (capacity: ReviewCapacity, obligations: readonly string[]) => [...capacity.operatorChecks, ...obligations, ...capacity.standardCriteria];

/** Identifiers cited by more than one obligation, with their citation counts. */
function repeatedCitations(obligations: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const id of obligations.flatMap(citedRequirements)) counts.set(id, (counts.get(id) ?? 0) + 1);
  return [...counts].filter(([, n]) => n > 1).map(([id, n]) => `${id} (${n}×)`);
}

/**
 * The complete plan gate the pipeline applies to every plan: structural plan checks, then the reviewer's capacity for the normalized obligations.
 * FNXC:AutonomousRunPlanning 2026-12-23-05:54: operator directive "make correction feedback aware of all applicable constraints simultaneously": a capacity problem is reported as one item that states the estimate, the budget, the entry and citation counts, every repeated citation and every uncited entry, and what reduces each, so no fix can be applied in isolation that breaks another constraint.
 */
export function planGate(plan: PlanShape, jsonPresent: boolean, standardCriteriaCount: number, inventory: readonly InventoryItem[], capacity?: ReviewCapacity): string[] {
  const structural = planDiagnostics(plan, jsonPresent, standardCriteriaCount);
  if (structural.length || !capacity) return structural;
  const planned = plan.acceptanceCriteria.slice(0, -standardCriteriaCount || undefined);
  const { obligations } = normalizeObligations(inventory, planned);
  const tokens = reviewVerdictTokens(reviewCriteria(capacity, obligations));
  if (tokens <= capacity.budgetTokens) return [];
  const minimum = reviewVerdictTokens(reviewCriteria(capacity, normalizeObligations(inventory, []).obligations));
  const repeated = repeatedCitations(planned);
  const uncitedEntries = isTraced(inventory) ? planned.filter(o => !citedRequirements(o).length).length : planned.length;
  return [[
    `the reviewer could not return its verdict for this plan within its output limit: ${obligations.length} obligation(s) citing ${obligations.flatMap(citedRequirements).length} requirement(s) need an estimated ${tokens} verdict tokens, but ${capacity.budgetTokens} are available (the plan's requirements alone, cited once each, need about ${minimum})`,
    `reduce it in one revision: merge entries of the same route or feature into one entry that cites all of their identifiers`,
    repeated.length ? `cite each identifier once (cited more than once: ${repeated.join(", ")})` : "",
    uncitedEntries ? `${uncitedEntries} entr${uncitedEntries === 1 ? "y cites" : "ies cite"} no identifier and add judgements of their own; fold them into the entries for the requirements they restate` : "",
    `do not drop requirements: any requirement you do not cite is added back by the controller`,
  ].filter(Boolean).join("; ")];
}

/**
 * Explicit capacity refusal text, raised before any planner request when even the most compact plan (each required requirement cited once, grouped by section) would exceed the reviewer's verdict budget.
 * FNXC:AutonomousRunPlanning 2026-12-23-05:54: derived from the same verdict estimate as the plan gate instead of a fixed 24 × 4 product, so a specification is refused only when it genuinely cannot be reviewed in one verdict.
 */
export function capacityFailure(inventory: readonly InventoryItem[], capacity: ReviewCapacity): string | undefined {
  if (!isTraced(inventory)) return undefined;
  const required = requiredRequirements(inventory).length;
  const tokens = reviewVerdictTokens(reviewCriteria(capacity, normalizeObligations(inventory, []).obligations));
  return tokens > capacity.budgetTokens
    ? `specification exceeds supported review capacity: judging its ${required} requirements needs an estimated ${tokens} verdict tokens even with each cited once, but the reviewer's verdict budget is ${capacity.budgetTokens} (half the per-call output cap); split the assignment or raise --max-output-tokens`
    : undefined;
}
