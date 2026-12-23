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
import { MAX_REQUIREMENTS_PER_OBLIGATION, MAX_REVIEW_OBLIGATIONS, planDiagnostics, type PlanShape } from "./plan-quality.js";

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

/** Deterministic inventory of an assignment. An empty or whitespace-only assignment yields no requirements. */
export const buildRequirementInventory = (task: string): InventoryItem[] => parseInventory(task).items;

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

/** Requirements an obligation must cite: every requirement except an introducer, which is implied by its nested requirements. */
export const requiredRequirements = (inventory: readonly InventoryItem[]) => inventory.filter(item => !item.introducer);

/** Traceability applies when an assignment has more than one requirement; with a single requirement every obligation traces to it. */
export const isTraced = (inventory: readonly InventoryItem[]) => inventory.length > 1;

/** Planning capacity: the fewest obligations that can cite every required requirement, and the supported maximum. */
export function planningCapacity(inventory: readonly InventoryItem[]) {
  const required = requiredRequirements(inventory).length;
  const limit = MAX_REVIEW_OBLIGATIONS * MAX_REQUIREMENTS_PER_OBLIGATION;
  return { required, limit, minimumObligations: Math.ceil(required / MAX_REQUIREMENTS_PER_OBLIGATION), exceeded: required > limit };
}

/** Identifiers cited by a criterion, unique, in order of first citation. */
export const citedRequirements = (criterion: string): string[] => [...new Set(criterion.match(REQUIREMENT_ID) ?? [])];

/**
 * Outline of the inventory for prompts: one line per requirement, nested items indented under their introducer.
 * FNXC:AutonomousRunPlanning 2026-12-23-04:49: each nested requirement is shown with its full context (requirementText), so the planner, the coder and the reviewer judge it together with its introducer's content.
 */
export function formatInventory(inventory: readonly InventoryItem[]): string {
  let section: string | undefined;
  const out: string[] = [];
  for (const item of inventory) {
    if (item.section !== section) { section = item.section; if (section) out.push(`[${section}]`); }
    out.push(`${"  ".repeat(item.depth)}${item.id}${item.introducer ? " (introduces the items below it; each of them repeats this text)" : ""}: ${requirementText(inventory, item).replace(/\n/g, "\n" + "  ".repeat(item.depth + 1))}`);
  }
  return out.join("\n");
}

/** Planner instruction that accompanies the inventory in the planning and correction prompts. */
/** FNXC:AutonomousRunPlanning 2026-12-23-04:08: the recorded plans restated about 10 of the 3 operator checks' behaviors; the planner is told they are judged separately so it does not spend entries on them, while every identifier must still be cited. */
export function inventoryPlanningSection(inventory: readonly InventoryItem[], operatorChecks: readonly string[] = []): string {
  return `\n\nRequirement inventory (generated by the controller from the assignment above; each line is a requirement quoted verbatim with a stable identifier):\n<requirements>\n${formatInventory(inventory)}\n</requirements>\nEach acceptanceCriteria entry MUST begin with the identifiers of the requirements it covers in square brackets, for example "[S-012, S-013] POST /api/register: ...". Every identifier above must be cited by at least one acceptanceCriteria entry (an item that introduces nested items is covered by citing those items). Cite only identifiers listed above, and at most ${MAX_REQUIREMENTS_PER_OBLIGATION} per entry; group only closely related requirements. The reviewer judges every cited requirement against its text above, not against your wording, so citing an identifier never replaces stating it fully.${operatorChecks.length ? `\nThe controller already judges these operator checks separately and lists them before your acceptanceCriteria: ${operatorChecks.map((c, i) => `OP-${String(i + 1).padStart(3, "0")} ${c}`).join("; ")}. Do not add entries that only restate them; still cite every identifier above, grouping the requirements those checks touch with related requirements.` : ""}`;
}

/** Deterministic traceability diagnostics for planner obligations, phrased as targeted corrections. Empty when the plan is traceable. */
export function traceDiagnostics(inventory: readonly InventoryItem[], obligations: readonly string[]): string[] {
  if (!isTraced(inventory)) return [];
  const known = new Map(inventory.map(item => [item.id, item]));
  const issues: string[] = [];
  const cited = new Set<string>();
  obligations.forEach((obligation, index) => {
    const ids = citedRequirements(obligation);
    const unknown = ids.filter(id => !known.has(id));
    ids.forEach(id => cited.add(id));
    if (!ids.length) issues.push(`acceptanceCriteria entry ${index + 1} cites no requirement identifier; begin it with the identifiers it covers, e.g. "[S-001] ..."`);
    if (unknown.length) issues.push(`acceptanceCriteria entry ${index + 1} cites unknown requirement identifier(s) ${unknown.join(", ")}; cite only identifiers from the requirement inventory`);
    const valid = ids.filter(id => known.has(id));
    if (valid.length > MAX_REQUIREMENTS_PER_OBLIGATION) issues.push(`acceptanceCriteria entry ${index + 1} groups ${valid.length} requirements (${valid.join(", ")}); one entry may cite at most ${MAX_REQUIREMENTS_PER_OBLIGATION}, so split it`);
  });
  const missing = requiredRequirements(inventory).filter(item => !cited.has(item.id));
  if (missing.length) {
    issues.push(`${missing.length} requirement(s) are not cited by any acceptanceCriteria entry: ${missing.map(item => `${item.id} (line ${item.line}: ${item.text.length > 80 ? item.text.slice(0, 77) + "..." : item.text})`).join("; ")}; cover each one, do not drop or soften it`);
  }
  return issues;
}

/** The complete plan gate the pipeline applies to the first and the corrected plan: structural plan checks, then requirement traceability. */
export function planGate(plan: PlanShape, jsonPresent: boolean, standardCriteriaCount: number, inventory: readonly InventoryItem[]): string[] {
  const obligations = Array.isArray(plan.acceptanceCriteria) ? plan.acceptanceCriteria.slice(0, -standardCriteriaCount || undefined).filter((x): x is string => typeof x === "string") : [];
  return [...planDiagnostics(plan, jsonPresent, standardCriteriaCount), ...traceDiagnostics(inventory, obligations)];
}

/** Explicit capacity refusal text, raised before any planner request when an assignment cannot be represented. */
export function capacityFailure(inventory: readonly InventoryItem[]): string | undefined {
  const c = planningCapacity(inventory);
  return c.exceeded
    ? `specification exceeds supported planning capacity: ${c.required} requirements need at least ${c.minimumObligations} acceptance criteria, but the bounded review contract supports ${MAX_REVIEW_OBLIGATIONS} criteria of at most ${MAX_REQUIREMENTS_PER_OBLIGATION} requirements (${c.limit}); split the assignment`
    : undefined;
}
