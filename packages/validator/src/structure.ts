import type { FlowIR, Node } from '@flowforger/ir';
import { invalidActionNameParts } from '@flowforger/ir';
import { tryParseExpression, parseTemplateStrict, type ExprNode } from '@flowforger/expressions';
import { findUndefinedCloudParameters, undefinedCloudParameterMessage } from '@flowforger/connectors-shared';
import type { ValidationIssue } from './index.js';

/**
 * Structural rules — documented save-time checks and definition limits of the Power Automate /
 * Logic Apps workflow service that go beyond schema shape and action placement (placement.ts).
 *
 * Sources:
 *   - Limits: learn.microsoft.com/power-automate/limits-and-config (#definition-limits) and
 *     learn.microsoft.com/azure/logic-apps/logic-apps-limits-and-config (#workflow-limits)
 *   - Schema reference (required attributes, Until limit, Terminate runError, runAfter statuses,
 *     Recurrence ranges): learn.microsoft.com/azure/logic-apps/logic-apps-workflow-actions-triggers
 *   - Design-time error codes (DuplicateActionName, InvalidTemplate for undefined action /
 *     repetition references): learn.microsoft.com/power-automate/error-reference
 *
 * Both formats are normalised into the same record model so every rule exists exactly once.
 */

export const LIMITS = {
  /** Actions per workflow. */
  actionsPerFlow: 500,
  /** Trigger or action name length. */
  nameLength: 80,
  /** Cases per Switch action. */
  switchCases: 25,
  /** Variables per workflow. */
  variablesPerFlow: 250,
  /** Foreach concurrency (runtimeConfiguration.concurrency.repetitions). */
  foreachConcurrency: { min: 1, max: 50 },
  /** Trigger concurrency (runtimeConfiguration.concurrency.runs). */
  triggerConcurrency: { min: 1, max: 100 },
  /** Until loop iteration count. */
  untilCount: { min: 1, max: 5000 },
  /** Retry policy attempts. */
  retryCount: { min: 1, max: 90 },
  /** Retry policy interval in milliseconds: PT5S .. P1D. */
  retryIntervalMs: { min: 5_000, max: 86_400_000 },
  /** Characters in a single expression. */
  expressionLength: 8192,
  /** Parameters per workflow (Consumption). */
  parametersPerFlow: 50,
  /**
   * Pagination threshold (runtimeConfiguration.paginationPolicy.minimumItemCount): 5,000 on the
   * Low performance profile (Microsoft 365 / seeded licenses), 100,000 at most with a premium plan.
   */
  paginationItems: { low: 5_000, max: 100_000 },
  /**
   * Recurrence interval maximum per frequency (minimum is always 1): the cloud caps the period at
   * 500 days ("The recurrence frequency cannot be greater than '500.00:00:00'").
   */
  recurrenceIntervalMax: { Year: 1, Month: 16, Week: 71, Day: 500, Hour: 12_000, Minute: 720_000, Second: 43_200_000 } as Record<string, number>,
  /** A scheduled recurrence must next run within this many months. */
  recurrenceScheduleStartMonths: 18,
  /** A recurrence may start at most this many years ahead. */
  recurrenceStartYears: 49,
} as const;

const RUN_AFTER_STATUSES = new Set(['succeeded', 'failed', 'skipped', 'timedout']);
const RETRY_TYPES = new Set(['none', 'fixed', 'exponential']);
const RECURRENCE_FREQUENCIES = new Set(['second', 'minute', 'hour', 'day', 'week', 'month', 'year']);
const TERMINATE_STATUSES = new Set(['succeeded', 'cancelled', 'failed']);
const VARIABLE_TYPES = new Set(['string', 'integer', 'float', 'boolean', 'array', 'object']);
/** Parameters the Power Automate runtime always provides. */
const IMPLICIT_PARAMETERS = new Set(['$connections', '$authentication']);
/** Expression functions whose first argument names an action. */
const ACTION_REF_FUNCTIONS = new Set(['outputs', 'body', 'actions', 'actionoutputs', 'actionbody', 'result']);
/** Expression functions whose first argument names an enclosing loop. */
const LOOP_REF_FUNCTIONS = new Set(['items', 'iterationindexes']);

// ---------------------------------------------------------------------------------------------
// Normalised model
// ---------------------------------------------------------------------------------------------

type RecKind =
  | 'response' | 'terminate' | 'foreach' | 'until' | 'switch' | 'if' | 'scope'
  | 'initializevariable' | 'setvariable' | 'incrementvariable' | 'decrementvariable'
  | 'appendtoarrayvariable' | 'appendtostringvariable' | 'connector' | 'other';

interface Rec {
  name: string;
  path: string;
  kind: RecKind;
  /** Explicit runAfter as authored (undefined = "not specified"). */
  runAfter?: unknown;
  /** Names of enclosing foreach/until loops, outermost first. */
  loopAncestors: Array<{ name: string; kind: 'foreach' | 'until' }>;
  /** Values that may contain expressions (inputs, conditions, ...). */
  scanValue: unknown;
  retryPolicy?: unknown;
  foreachConcurrency?: unknown;
  caseCount?: number;
  /** A Switch's `expression` as authored. */
  switchExpression?: unknown;
  /** An If's `expression` as authored (Logic Apps JSON only; IR conditions are expression strings). */
  ifExpression?: unknown;
  until?: { actionCount: number; hasLimit: boolean; count?: unknown; timeout?: unknown };
  terminate?: { runStatus?: unknown; hasRunError: boolean };
  responseKind?: string;
  /** Variables this InitializeVariable defines (name + type). */
  defines?: Array<{ name: string; type?: unknown }>;
  /** Variable a Set/Increment/Decrement/Append action targets. */
  targets?: string;
  /** OpenApiConnection connectionName (Logic Apps JSON only). */
  connectionName?: string;
  /**
   * A connector action's connector (`dataverse`, `sharepoint`, ...), operation id and parameters.
   * `emitted`: the names are the cloud's own (Logic Apps JSON), not local names the emitter rewrites.
   */
  connector?: { name: string; operation: string; params?: Record<string, unknown>; emitted?: boolean };
  /** An If's condition as text (the IR expression string, or the Logic Apps expression object serialized). */
  conditionText?: string;
  /** Select / Filter array / Table: item() refers to the current element of `from`, no loop needed. */
  allowsItem?: boolean;
  /** A Select's map (`inputs.select`) as authored. */
  selectMap?: unknown;
  /** runtimeConfiguration.paginationPolicy.minimumItemCount as authored. */
  paginationItems?: unknown;
  /** The enclosing scope/condition/switch/loop, if any. */
  parent?: Rec;
  /** Path of the sibling group (container branch) this action is in. */
  groupPath: string;
}

interface Group {
  path: string;
  recs: Rec[];
}

interface TriggerInfo {
  name: string;
  path: string;
  /** Lower-cased Logic Apps kind (http, button, powerappv2, virtualagent, ...) when known. */
  kind?: string;
  recurrence?: any;
  concurrencyRuns?: unknown;
  retryPolicy?: unknown;
  scanValue: unknown;
  connectionName?: string;
}

interface Model {
  recs: Rec[];
  groups: Group[];
  trigger?: TriggerInfo;
  triggerCount: number;
  /** Defined parameter names (undefined = the definition carries no parameters section). */
  parameters?: Set<string>;
  parameterCount: number;
  /** Connection reference names (undefined = the document carries none). */
  connectionReferences?: Set<string>;
  /**
   * An action without runAfter runs after its previous sibling (Flow IR, as the emitter writes it)
   * rather than at the start of its container (Logic Apps JSON).
   */
  implicitSequentialRunAfter: boolean;
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

const lower = (s: string) => s.toLowerCase();

/** Parse an ISO 8601 duration (P[nW][nD][T[nH][nM][nS]]) to milliseconds; undefined if malformed. */
export function parseIsoDurationMs(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const m = value.match(/^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i);
  if (!m || value.length < 3) return undefined;
  const [, w, d, h, min, s] = m;
  if (!w && !d && !h && !min && !s) return undefined;
  return (
    (Number(w || 0) * 7 + Number(d || 0)) * 86_400_000 +
    Number(h || 0) * 3_600_000 +
    Number(min || 0) * 60_000 +
    Number(s || 0) * 1000
  );
}

function isInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v);
}

function* walkCallNodes(node: ExprNode): Generator<Extract<ExprNode, { kind: 'call' }>> {
  if (node.kind !== 'call') return;
  yield node;
  for (const a of node.args) yield* walkCallNodes(a);
  for (const seg of node.path) {
    if (seg.kind === 'index') yield* walkCallNodes(seg.expr);
  }
}

/** Every parsed expression in a value tree, with the path of the string it came from. */
function* expressionsIn(value: unknown, path: string): Generator<{ node: ExprNode; path: string; raw: string }> {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed.startsWith('@') && !trimmed.startsWith('@{') && !trimmed.startsWith('@@')) {
      const node = tryParseExpression(trimmed);
      if (node) yield { node, path, raw: trimmed };
    } else if (value.includes('@{')) {
      const parts = parseTemplateStrict(value);
      if (parts) for (const p of parts) if (p.kind === 'expr') yield { node: p.node, path, raw: p.raw };
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) yield* expressionsIn(value[i], `${path}[${i}]`);
    return;
  }
  if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) yield* expressionsIn(v, `${path}.${k}`);
  }
}

function stringArg(call: Extract<ExprNode, { kind: 'call' }>, i = 0): string | undefined {
  const a = call.args[i];
  return a && a.kind === 'str' ? a.value : undefined;
}

// ---------------------------------------------------------------------------------------------
// Rules (format-independent)
// ---------------------------------------------------------------------------------------------

function runRules(m: Model): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const err = (code: string, message: string, path?: string) => issues.push({ level: 'error', code, message, path });
  const warn = (code: string, message: string, path?: string) => issues.push({ level: 'warning', code, message, path });
  const info = (code: string, message: string, path?: string) => issues.push({ level: 'info', code, message, path });

  // --- names -----------------------------------------------------------------------------------
  const byLowerName = new Map<string, Rec[]>();
  for (const r of m.recs) {
    const key = lower(r.name);
    byLowerName.set(key, [...(byLowerName.get(key) || []), r]);
  }
  for (const [, recs] of byLowerName) {
    if (recs.length > 1) {
      err('ACTION_NAME_DUPLICATE',
        `Action name '${recs[0].name}' is used ${recs.length} times (${recs.map((r) => r.path).join(', ')}). ` +
        `Action names must be unique across the whole flow, including inside scopes, loops and switch cases, and the comparison is case-insensitive (DuplicateActionName).`,
        recs[1].path);
    }
  }
  const nameTargets: Array<{ name: string; path: string; what: string }> = m.recs.map((r) => ({ name: r.name, path: r.path, what: 'Action' }));
  if (m.trigger) nameTargets.push({ name: m.trigger.name, path: m.trigger.path, what: 'Trigger' });
  for (const t of nameTargets) {
    if (t.name.length > LIMITS.nameLength) {
      err('ACTION_NAME_LENGTH', `${t.what} name '${t.name.slice(0, 40)}…' is ${t.name.length} characters; the limit is ${LIMITS.nameLength}.`, t.path);
    }
    const invalid = invalidActionNameParts(t.name);
    if (invalid.length) {
      err('ACTION_NAME_INVALID',
        `${t.what} name ${JSON.stringify(t.name)} contains ${invalid.map((c) => JSON.stringify(c)).join(', ')}. ` +
        `Power Automate rejects a name with control characters (a newline, a tab), any of < > % & \\ ? /, or "@{" on save.`,
        t.path);
    }
  }

  // --- counts ----------------------------------------------------------------------------------
  if (m.recs.length > LIMITS.actionsPerFlow) {
    err('ACTION_COUNT', `Flow has ${m.recs.length} actions; the limit is ${LIMITS.actionsPerFlow} per flow. Split the work into child flows.`);
  }
  if (m.triggerCount > 1) {
    warn('TRIGGER_COUNT',
      `Definition has ${m.triggerCount} triggers. Power Automate saves and activates it, but the maker portal and FlowForger work with one trigger: ` +
      `only the first is shown, run locally and kept when the flow is converted to the DSL.`, 'definition.triggers');
  }
  const definedVars = new Map<string, Rec>();
  let variableCount = 0;
  for (const r of m.recs) {
    for (const v of r.defines || []) {
      variableCount++;
      const first = definedVars.get(lower(v.name));
      if (!first) definedVars.set(lower(v.name), r);
      else {
        err('VAR_INIT_DUPLICATE',
          `Variable '${v.name}' is initialized more than once ('${first.name}' and '${r.name}'; names are case-insensitive). ` +
          `Power Automate rejects the flow on save ("A variable must only be initialized once").`, r.path);
      }
      if (v.type !== undefined && !(typeof v.type === 'string' && VARIABLE_TYPES.has(lower(v.type)))) {
        err('VARIABLE_TYPE', `Variable '${v.name}' has type '${String(v.type)}'; allowed types are String, Integer, Float, Boolean, Array and Object.`, r.path);
      }
    }
  }
  if (variableCount > LIMITS.variablesPerFlow) {
    err('VARIABLE_COUNT', `Flow initializes ${variableCount} variables; the limit is ${LIMITS.variablesPerFlow} per flow.`);
  }
  if (m.parameterCount > LIMITS.parametersPerFlow) {
    err('PARAMETER_COUNT',
      `Definition has ${m.parameterCount} parameters, counting $connections and $authentication; the limit is ${LIMITS.parametersPerFlow}. ` +
      `Power Automate rejects the flow on save ("The number of template input parameters limit exceeded"). Group related values into one Object parameter.`);
  }

  // --- per action ------------------------------------------------------------------------------
  for (const r of m.recs) {
    if (r.kind === 'switch' && r.switchExpression !== undefined) {
      const e = r.switchExpression;
      if (typeof e === 'string' && !e.trim().startsWith('@')) {
        err('SWITCH_EXPRESSION',
          `Switch '${r.name}' switches on the text '${e}', which is not an expression. Power Automate rejects the flow on save ` +
          `("The property 'expression' ... is not a valid template language expression"). Switch on an expression (starting with '@').`,
          r.path);
      } else if (typeof e !== 'string' && (e === null || typeof e !== 'object' || Array.isArray(e))) {
        const type = e === null ? 'Null' : Array.isArray(e) ? 'Array' : typeof e === 'number' ? (Number.isInteger(e) ? 'Integer' : 'Float') : typeof e === 'boolean' ? 'Boolean' : typeof e;
        err('SWITCH_EXPRESSION',
          `Switch '${r.name}' switches on the ${type} literal ${JSON.stringify(e)}. Power Automate rejects the flow on save ` +
          `("Expression type '${type}' is not supported. Expression must be either a 'String' or 'Object'"). Switch on an expression (starting with '@').`,
          r.path);
      }
    }
    if (r.kind === 'switch' && (r.caseCount ?? 0) > LIMITS.switchCases) {
      err('SWITCH_CASES', `Switch '${r.name}' has ${r.caseCount} cases; the limit is ${LIMITS.switchCases}.`, r.path);
    }
    if (r.kind === 'foreach' && r.foreachConcurrency !== undefined) {
      const n = r.foreachConcurrency;
      if (!isInt(n) || n < LIMITS.foreachConcurrency.min || n > LIMITS.foreachConcurrency.max) {
        err('FOREACH_CONCURRENCY', `Foreach '${r.name}' sets concurrency repetitions to ${JSON.stringify(n)}; allowed range is ${LIMITS.foreachConcurrency.min}-${LIMITS.foreachConcurrency.max}.`, r.path);
      }
    }
    if (r.kind === 'until' && r.until) {
      if (r.until.actionCount === 0) {
        warn('UNTIL_EMPTY', `Until loop '${r.name}' has no actions, so it only re-evaluates its condition until the limit is reached.`, r.path);
      }
      if (!r.until.hasLimit) {
        err('UNTIL_LIMIT', `Until loop '${r.name}' has no limit. Power Automate rejects the flow on save ("The property 'limit' is required on action type 'Until'"); define limit.count and/or limit.timeout.`, r.path);
      }
      if (r.until.count !== undefined && (!isInt(r.until.count) || r.until.count < LIMITS.untilCount.min || r.until.count > LIMITS.untilCount.max)) {
        warn('UNTIL_COUNT', `Until loop '${r.name}' has limit.count ${JSON.stringify(r.until.count)}. Power Automate saves it, but the documented range is ${LIMITS.untilCount.min}-${LIMITS.untilCount.max}.`, r.path);
      }
      if (r.until.timeout !== undefined && parseIsoDurationMs(r.until.timeout) === undefined) {
        warn('UNTIL_TIMEOUT', `Until loop '${r.name}' has limit.timeout ${JSON.stringify(r.until.timeout)}, which is not an ISO 8601 duration (e.g. 'PT1H', 'P1D').`, r.path);
      }
    }
    if (r.kind === 'terminate' && r.terminate) {
      const status = r.terminate.runStatus;
      if (typeof status !== 'string' || !TERMINATE_STATUSES.has(lower(status))) {
        err('TERMINATE_STATUS', `Terminate '${r.name}' has runStatus ${JSON.stringify(status)}; allowed values are Succeeded, Cancelled and Failed.`, r.path);
      } else if (r.terminate.hasRunError && lower(status) !== 'failed') {
        err('TERMINATE_RUNERROR', `Terminate '${r.name}' sets runError with runStatus '${status}'; runError is only allowed with runStatus 'Failed'.`, r.path);
      }
    }
    if (r.kind === 'response' && r.responseKind && m.trigger) {
      const rk = lower(r.responseKind);
      const tk = m.trigger.kind;
      if (rk === 'powerapp' && tk !== undefined && !['button', 'powerapp', 'powerappv2'].includes(tk)) {
        warn('RESPONSE_KIND', `Response '${r.name}' is a PowerApp response ("Respond to a Power App or flow") but the trigger kind is '${tk}'; it pairs with a manual (Button), PowerApp or PowerAppV2 trigger.`, r.path);
      }
      if (rk === 'virtualagent' && tk !== undefined && !['virtualagent', 'skills'].includes(tk)) {
        warn('RESPONSE_KIND', `Response '${r.name}' is a VirtualAgent (Copilot) response but the trigger kind is '${tk}'; it pairs with a VirtualAgent trigger.`, r.path);
      }
    }
    if (typeof r.selectMap === 'string') {
      const t = r.selectMap.trim();
      if (!t.startsWith('@') || t.startsWith('@{') || t.startsWith('@@')) {
        warn('SELECT_MAP_TEXT',
          `Select '${r.name}' maps each item to the text ${JSON.stringify(r.selectMap.length > 60 ? r.selectMap.slice(0, 60) + '…' : r.selectMap)}. ` +
          `The designer reads a text-mode map as JSON and flags the action with "Enter a valid JSON". ` +
          `Make the map one expression: ctx.concat('…', ctx.item()?.['x'], '…') in the DSL (@concat(...)) instead of a template literal or @{...} text.`,
          r.path);
      }
    }
    if (r.paginationItems !== undefined) {
      const n = r.paginationItems;
      const { low, max } = LIMITS.paginationItems;
      if (!isInt(n) || n < 1 || n > max) {
        warn('PAGINATION_THRESHOLD',
          `'${r.name}' sets paginationPolicy.minimumItemCount to ${JSON.stringify(n)}; the threshold must be a whole number from 1 to ${max.toLocaleString('en-US')}, ` +
          `and at most ${low.toLocaleString('en-US')} unless the flow owner has a premium Power Automate plan.`, r.path);
      } else if (n > low) {
        warn('PAGINATION_THRESHOLD',
          `'${r.name}' sets paginationPolicy.minimumItemCount to ${n}. Above ${low.toLocaleString('en-US')} the designer reports the setting as invalid ` +
          `unless the flow owner has a premium Power Automate plan (up to ${max.toLocaleString('en-US')}); use ${low} or less for a flow that runs on Microsoft 365 licenses.`, r.path);
      }
    }
    if (r.targets !== undefined && !definedVars.has(lower(r.targets))) {
      err('VARIABLE_UNINITIALIZED',
        `Action '${r.name}' modifies variable '${r.targets}', but no InitializeVariable action defines it. ` +
        `Power Automate rejects the flow on save ("The variable '${r.targets}' must be initialized before it can be used").`, r.path);
    }
    if (r.retryPolicy !== undefined) issues.push(...retryPolicyIssues(r.retryPolicy, r.name, r.path));
    if (r.connectionName !== undefined && m.connectionReferences && !m.connectionReferences.has(r.connectionName)) {
      err('CONNECTION_REF_MISSING', `Action '${r.name}' uses connection reference '${r.connectionName}', which is not defined in connectionReferences (${[...m.connectionReferences].join(', ') || 'none'}).`, r.path);
    }
  }

  // --- trigger ---------------------------------------------------------------------------------
  if (m.trigger) {
    const t = m.trigger;
    if (t.concurrencyRuns !== undefined) {
      const n = t.concurrencyRuns;
      if (!isInt(n) || n < LIMITS.triggerConcurrency.min || n > LIMITS.triggerConcurrency.max) {
        err('TRIGGER_CONCURRENCY', `Trigger '${t.name}' sets concurrency runs to ${JSON.stringify(n)}; allowed range is ${LIMITS.triggerConcurrency.min}-${LIMITS.triggerConcurrency.max}.`, t.path);
      }
    }
    if (t.retryPolicy !== undefined) issues.push(...retryPolicyIssues(t.retryPolicy, t.name, t.path));
    if (t.recurrence !== undefined) issues.push(...recurrenceIssues(t.recurrence, t.name, t.path));
    if (t.connectionName !== undefined && m.connectionReferences && !m.connectionReferences.has(t.connectionName)) {
      err('CONNECTION_REF_MISSING', `Trigger '${t.name}' uses connection reference '${t.connectionName}', which is not defined in connectionReferences.`, t.path);
    }
  }

  // --- If condition shape --------------------------------------------------------------------
  // The condition object may nest and/or/not and comparisons; `not` must hold an object, never an
  // expression string (conformance/save-rules/conditions.mjs: "The object expression property name
  // 'not' ... has a parameter of type 'String' which is not supported. Only object and array are
  // supported."). `and`/`or` arrays may hold strings.
  for (const r of m.recs) {
    if (r.kind !== 'if' || !r.ifExpression || typeof r.ifExpression !== 'object') continue;
    const walk = (v: unknown, path: string): void => {
      if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${path}[${i}]`)); return; }
      if (!v || typeof v !== 'object') return;
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (k === 'not' && typeof x === 'string') {
          err('CONDITION_NOT_STRING',
            `Condition '${r.name}' has a 'not' whose operand is the expression string ${JSON.stringify(x)}. Power Automate rejects the flow on save ` +
            `("The object expression property name 'not' ... has a parameter of type 'String' which is not supported. Only object and array are supported."). ` +
            `Wrap it as a comparison: { "not": { "equals": [${JSON.stringify(x)}, true] } }.`,
            `${path}.not`);
        }
        walk(x, `${path}.${k}`);
      }
    };
    walk(r.ifExpression, `${r.path}.expression`);
  }

  // --- runAfter (per sibling group) -----------------------------------------------------------
  for (const g of m.groups) {
    const siblings = new Map(g.recs.map((r) => [lower(r.name), r]));
    const edges = new Map<string, string[]>(); // name → predecessors (lower)
    for (const r of g.recs) {
      if (r.runAfter === undefined) continue;
      if (!r.runAfter || typeof r.runAfter !== 'object' || Array.isArray(r.runAfter)) {
        err('RUNAFTER_SHAPE', `Action '${r.name}' has a runAfter that is not an object.`, r.path);
        continue;
      }
      const preds: string[] = [];
      for (const [target, statuses] of Object.entries(r.runAfter as Record<string, unknown>)) {
        if (lower(target) === lower(r.name)) {
          err('RUNAFTER_SELF', `Action '${r.name}' runs after itself.`, r.path);
        } else if (!siblings.has(lower(target))) {
          const elsewhere = byLowerName.get(lower(target));
          err('RUNAFTER_UNKNOWN',
            `Action '${r.name}' runs after '${target}', which is not an action in the same scope` +
            (elsewhere ? ` (it exists at ${elsewhere[0].path}, but runAfter can only reference siblings)` : ' (no such action)') + '.',
            r.path);
        } else {
          preds.push(lower(target));
        }
        const list = Array.isArray(statuses) ? statuses : [statuses];
        if (list.length === 0) {
          err('RUNAFTER_STATUS', `Action '${r.name}' runs after '${target}' with no status; list at least one of Succeeded, Failed, Skipped and TimedOut.`, r.path);
        }
        for (const s of list) {
          if (typeof s !== 'string' || !RUN_AFTER_STATUSES.has(lower(s))) {
            err('RUNAFTER_STATUS', `Action '${r.name}' runs after '${target}' with status ${JSON.stringify(s)}; allowed statuses are Succeeded, Failed, Skipped and TimedOut.`, r.path);
          }
        }
      }
      edges.set(lower(r.name), preds);
    }
    // cycle detection over explicit edges
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (n: string, stack: string[]): string[] | undefined => {
      if (state.get(n) === 'done') return undefined;
      if (state.get(n) === 'visiting') return [...stack.slice(stack.indexOf(n)), n];
      state.set(n, 'visiting');
      for (const p of edges.get(n) || []) {
        const cyc = visit(p, [...stack, n]);
        if (cyc) return cyc;
      }
      state.set(n, 'done');
      return undefined;
    };
    let hasCycle = false;
    for (const n of edges.keys()) {
      const cyc = visit(n, []);
      if (cyc) {
        const names = cyc.map((x) => siblings.get(x)?.name ?? x);
        err('RUNAFTER_CYCLE', `runAfter dependencies form a cycle: ${names.join(' → ')}.`, siblings.get(cyc[0])?.path ?? g.path);
        hasCycle = true;
        break;
      }
    }
    if (!hasCycle) runAfterReachabilityIssues(g, m, warn);
  }

  // --- expression references -------------------------------------------------------------------
  const actionNames = new Set(byLowerName.keys());
  responseSkippedOnSuccessIssues(m, warn);
  dataverseLookupIssues(m, info);

  const scanTargets: Array<{ name: string; path: string; scanValue: unknown; loops: Rec['loopAncestors']; allowsItem: boolean; rec?: Rec }> =
    m.recs.map((r) => ({ name: r.name, path: r.path, scanValue: r.scanValue, loops: r.loopAncestors, allowsItem: !!r.allowsItem, rec: r }));
  const readableFrom = runAfterPaths(m);
  if (m.trigger) scanTargets.push({ name: m.trigger.name, path: m.trigger.path, scanValue: m.trigger.scanValue, loops: [], allowsItem: false });

  for (const t of scanTargets) {
    const reported = new Set<string>();
    const once = (key: string, fn: () => void) => { if (!reported.has(key)) { reported.add(key); fn(); } };
    for (const { node, path, raw } of expressionsIn(t.scanValue, t.path)) {
      // The cloud counts an expression without its leading '@' (a template part's raw is already
      // the text inside @{...}).
      const length = raw.startsWith('@') ? raw.length - 1 : raw.length;
      if (length > LIMITS.expressionLength) {
        once(`len:${path}`, () => err('EXPR_LENGTH',
          `Expression in '${t.name}' is ${length} characters; the limit is ${LIMITS.expressionLength} per expression. ` +
          `Power Automate rejects the flow on save ("The template language expression limit exceeded"). Split it across Compose actions.`, path));
      }
      for (const call of walkCallNodes(node)) {
        const fn = lower(call.name);
        if (ACTION_REF_FUNCTIONS.has(fn)) {
          const target = stringArg(call);
          if (target !== undefined && !actionNames.has(lower(target))) {
            once(`act:${target}`, () => err('EXPR_UNKNOWN_ACTION', `'${t.name}' references ${call.name}('${target}'), but no action named '${target}' exists. Power Automate rejects the flow on save (InvalidTemplate).`, path));
          } else if (target !== undefined && t.rec) {
            const from = t.rec;
            const read = byLowerName.get(lower(target))![0];
            if (read === from) {
              once(`act:${target}`, () => err('EXPR_SELF_REFERENCE',
                `'${t.name}' references ${call.name}('${target}'), which is the action itself. Power Automate rejects the flow on save ("The action cannot reference itself").`, path));
            } else if (!readableFrom(from).has(read)) {
              once(`act:${target}`, () => err('EXPR_RUNAFTER_PATH', runAfterPathMessage(from, read, call.name), path));
            }
          }
        } else if (LOOP_REF_FUNCTIONS.has(fn)) {
          const target = stringArg(call);
          if (target !== undefined && !t.loops.some((l) => lower(l.name) === lower(target))) {
            const exists = actionNames.has(lower(target));
            once(`loop:${target}`, () => err('EXPR_LOOP_REFERENCE',
              `'${t.name}' references ${call.name}('${target}'), but it is not inside a loop named '${target}'` +
              (exists ? ` ('${target}' exists but does not enclose this action)` : ` (no such loop)`) +
              `. Power Automate rejects the flow on save ("repetition actions referenced by inputs are not defined").`, path));
          }
        } else if (fn === 'item' && call.args.length === 0) {
          if (!t.allowsItem && !t.loops.some((l) => l.kind === 'foreach')) {
            // The cloud saves this; there is no current item to read when it runs.
            once('item', () => warn('EXPR_LOOP_REFERENCE', `'${t.name}' uses item(), but it is not inside a foreach loop (or a Select, Filter array or Create table), so there is no current item.`, path));
          }
        } else if (fn === 'parameters' && m.parameters) {
          const target = stringArg(call);
          if (target !== undefined && !m.parameters.has(target) && !IMPLICIT_PARAMETERS.has(target)) {
            // The cloud saves this (conformance/save-rules/structure.mjs); the expression has nothing to read.
            once(`param:${target}`, () => warn('EXPR_UNKNOWN_PARAMETER', `'${t.name}' references parameters('${target}'), but no parameter named '${target}' is defined.`, path));
          }
        } else if (fn === 'variables') {
          const target = stringArg(call);
          // Set / Append / Increment / Decrement variable may not read the variable they change,
          // however deep in the value (conformance/save-rules/structure.mjs, the self-* cases).
          // Initialize variable is not checked by the cloud.
          if (target !== undefined && t.rec?.targets !== undefined && lower(t.rec.targets) === lower(target)) {
            const rec = t.rec;
            once(`self:${lower(target)}`, () => err('VARIABLE_SELF_REFERENCE',
              `'${rec.name}' updates variable '${rec.targets}' with a value that reads variables('${target}'). Power Automate rejects the flow on save ` +
              `("Self reference is not supported when updating the value of variable '${rec.targets}'"; names are case-insensitive). ` +
              selfReferenceFix(rec), path));
          }
          if (target !== undefined && !definedVars.has(lower(target))) {
            once(`var:${target}`, () => err('VARIABLE_UNDEFINED',
              `'${t.name}' references variables('${target}'), but no InitializeVariable action defines it. ` +
              `Power Automate rejects the flow on save ("The variable '${target}' must be initialized before it can be used").`, path));
          }
        }
      }
    }
  }

  // --- connector parameters ----------------------------------------------------------------------
  // A parameter the cloud operation does not define ("WorkflowOperationParametersExtraParameter").
  // Only operations with a known parameter list are checked (@flowforger/connectors-shared,
  // cloud-operations.ts); a legacy ApiConnection action addresses its operation by path instead.
  for (const r of m.recs) {
    const c = r.connector;
    if (!c?.params || '__legacyApiConnection' in c.params) continue;
    const checked = findUndefinedCloudParameters(c.name, c.operation, Object.keys(c.params), { emitted: c.emitted });
    for (const p of checked?.undefined ?? []) {
      err('CONNECTOR_PARAM_UNDEFINED', `Action '${r.name}': ${undefinedCloudParameterMessage(checked!.operation, p)}`, r.path);
    }
  }

  return issues;
}

/** How to rewrite a variable action that reads its own variable. */
function selfReferenceFix(rec: Rec): string {
  switch (rec.kind) {
    case 'incrementvariable':
    case 'decrementvariable':
      return `Compute the amount in a Compose action first and pass its output: @outputs('<Compose>').`;
    case 'appendtoarrayvariable':
    case 'appendtostringvariable':
      return `Compute the value to append in a Compose action first and append its output: @outputs('<Compose>').`;
    default:
      return `Compute the new value in a Compose action first, then set the variable to its output: Compose '@union(variables('${rec.targets}'), …)', then value '@outputs('<Compose>')'. ` +
        `To add one item to an array use Append to array variable (x.push(item) in the DSL); in a loop, make it sequential (repetitions: 1).`;
  }
}

/**
 * The actions an expression in each action may read, as the cloud decides on save ("Action 'X' must
 * either be in 'runAfter' path or within a scope action on the 'runAfter' path of action 'Y', or be a
 * Trigger"): the transitive runAfter predecessors of the action and of every block enclosing it,
 * with everything nested inside them. An Until may also read its own body in its condition, which
 * is evaluated after each iteration. The enclosing blocks themselves are not readable, and neither
 * is the action itself. Measured in conformance/save-rules/runafter-path.mjs.
 */
function runAfterPaths(m: Model): (from: Rec) => Set<Rec> {
  const preds = new Map<Rec, Rec[]>();
  const children = new Map<Rec, Rec[]>();
  for (const g of m.groups) {
    const siblings = new Map(g.recs.map((r) => [lower(r.name), r]));
    g.recs.forEach((r, i) => {
      if (r.runAfter && typeof r.runAfter === 'object' && !Array.isArray(r.runAfter)) {
        preds.set(r, Object.keys(r.runAfter).map((k) => siblings.get(lower(k))).filter((p): p is Rec => !!p && p !== r));
      } else if (r.runAfter === undefined && m.implicitSequentialRunAfter && i > 0) {
        preds.set(r, [g.recs[i - 1]]);
      }
    });
  }
  for (const r of m.recs) if (r.parent) children.set(r.parent, [...(children.get(r.parent) || []), r]);
  const addTree = (r: Rec, into: Set<Rec>) => {
    into.add(r);
    for (const c of children.get(r) || []) addTree(c, into);
  };

  const cache = new Map<Rec, Set<Rec>>();
  return (from) => {
    let readable = cache.get(from);
    if (readable) return readable;
    readable = new Set();
    const seen = new Set<Rec>();
    for (let n: Rec | undefined = from; n; n = n.parent) {
      const stack = [...(preds.get(n) || [])];
      while (stack.length) {
        const p = stack.pop()!;
        if (seen.has(p)) continue;
        seen.add(p);
        addTree(p, readable);
        stack.push(...(preds.get(p) || []));
      }
    }
    if (from.kind === 'until') for (const c of children.get(from) || []) addTree(c, readable);
    cache.set(from, readable);
    return readable;
  };
}

// ---------------------------------------------------------------------------------------------
// runAfter reachability
// ---------------------------------------------------------------------------------------------

type RunStatus = 'succeeded' | 'failed' | 'timedout' | 'skipped';
const RAN_STATUSES: RunStatus[] = ['succeeded', 'failed', 'timedout'];
/** Above this many transitive predecessors the status search is skipped (it is exponential). */
const REACHABILITY_MAX_ANCESTORS = 12;

interface RunAfterDep {
  target: Rec;
  /** Lower-cased statuses accepted for the target. */
  statuses: Set<string>;
}

/**
 * The effective runAfter of every action in a sibling group: the explicit entries that name a
 * sibling, or the previous sibling (Succeeded) in Flow IR. Malformed entries are reported by the
 * schema rules and ignored here.
 */
function groupRunAfterDeps(g: Group, m: Model): Map<Rec, RunAfterDep[]> {
  const siblings = new Map(g.recs.map((r) => [lower(r.name), r]));
  const deps = new Map<Rec, RunAfterDep[]>();
  g.recs.forEach((r, i) => {
    if (r.runAfter && typeof r.runAfter === 'object' && !Array.isArray(r.runAfter)) {
      const list: RunAfterDep[] = [];
      for (const [k, v] of Object.entries(r.runAfter as Record<string, unknown>)) {
        const target = siblings.get(lower(k));
        if (!target || target === r) continue;
        const statuses = new Set((Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === 'string').map(lower));
        list.push({ target, statuses });
      }
      deps.set(r, list);
    } else if (r.runAfter === undefined && m.implicitSequentialRunAfter && i > 0) {
      deps.set(r, [{ target: g.recs[i - 1], statuses: new Set(['succeeded']) }]);
    } else {
      deps.set(r, []);
    }
  });
  return deps;
}

const statusLabel = (s: string) => ({ succeeded: 'Succeeded', failed: 'Failed', skipped: 'Skipped', timedout: 'TimedOut' } as Record<string, string>)[s] ?? s;
const depsLabel = (deps: RunAfterDep[]) => deps.map((d) => `'${d.target.name}': ${[...d.statuses].map(statusLabel).join(', ')}`).join('; ');

/**
 * Warn about runAfter conditions the run can never satisfy. runAfter entries are ANDed, so an
 * action after a try/catch written as `Catch: Succeeded, Skipped` + `Try: Succeeded` is Skipped
 * on the catch path: `Catch` Succeeded implies `Try` Failed. The cloud saves such a flow and the
 * run ends Succeeded with the action and everything after it Skipped, so this is a warning.
 *
 * The search assigns a status to every transitive predecessor in topological order: an action
 * whose condition is met ran (Succeeded, Failed or TimedOut), otherwise it is Skipped. A status
 * is "dead" when it can hold on its own but never together with the action's other dependencies;
 * a status the target can never reach at all (`Skipped` for the first action) is left alone,
 * since over-listing statuses is harmless and common (`Try: Succeeded, Failed, Skipped`).
 */
function runAfterReachabilityIssues(g: Group, m: Model, warn: (code: string, message: string, path?: string) => void): void {
  const deps = groupRunAfterDeps(g, m);
  const order = topologicalOrder(g.recs, deps);
  if (!order) return;
  const position = new Map(order.map((r, i) => [r, i]));
  const conditionMet = (r: Rec, world: Map<Rec, RunStatus>) => deps.get(r)!.every((d) => d.statuses.has(world.get(d.target)!));

  for (const r of g.recs) {
    const explicit = r.runAfter && typeof r.runAfter === 'object' && !Array.isArray(r.runAfter);
    const ds = deps.get(r)!;
    if (!explicit || ds.length < 2) continue;

    // transitive predecessors, in topological order
    const ancestors = new Set<Rec>();
    const stack = ds.map((d) => d.target);
    while (stack.length) {
      const p = stack.pop()!;
      if (ancestors.has(p)) continue;
      ancestors.add(p);
      stack.push(...deps.get(p)!.map((d) => d.target));
    }
    if (ancestors.size > REACHABILITY_MAX_ANCESTORS) continue;
    const chain = [...ancestors].sort((a, b) => position.get(a)! - position.get(b)!);

    /** Is there a status assignment (with `fixed` pinned) under which r's whole condition holds, or (requireAll false) that merely exists? */
    const exists = (fixed: { rec: Rec; status: RunStatus } | undefined, requireAll: boolean): boolean => {
      const world = new Map<Rec, RunStatus>();
      const step = (i: number): boolean => {
        if (i === chain.length) return !requireAll || conditionMet(r, world);
        const n = chain[i];
        const options: RunStatus[] = conditionMet(n, world) ? RAN_STATUSES : ['skipped'];
        for (const s of options) {
          if (fixed && fixed.rec === n && fixed.status !== s) continue;
          world.set(n, s);
          if (step(i + 1)) return true;
        }
        world.delete(n);
        return false;
      };
      return step(0);
    };

    if (!exists(undefined, true)) {
      warn('RUNAFTER_UNSATISFIABLE',
        `Action '${r.name}' can never run: no outcome of its runAfter dependencies (${depsLabel(ds)}) satisfies all of them at once (runAfter entries are ANDed). ` +
        `Everything chained after '${r.name}' is Skipped too, and the run still ends Succeeded. Run it after one action that covers every path, e.g. a Finally scope with runAfter Succeeded, Failed, Skipped.`,
        r.path);
      continue;
    }
    for (const d of ds) {
      for (const status of d.statuses) {
        const s = status as RunStatus;
        if (!['succeeded', 'failed', 'timedout', 'skipped'].includes(s)) continue;
        if (!exists({ rec: d.target, status: s }, false)) continue; // unreachable on its own: harmless over-listing
        if (exists({ rec: d.target, status: s }, true)) continue;
        const others = ds.filter((o) => o !== d);
        warn('RUNAFTER_DEAD_STATUS',
          `Action '${r.name}' runs after '${d.target.name}': ${statusLabel(s)}, but '${d.target.name}' can never be ${statusLabel(s)} while its other runAfter dependencies hold (${depsLabel(others)}). ` +
          `On the path where '${d.target.name}' is ${statusLabel(s)}, '${r.name}' is Skipped, and so is everything chained after it; the run still ends Succeeded. ` +
          `Remove that status or the conflicting dependency, or run '${r.name}' after one action that covers every path (a Finally scope).`,
          r.path);
      }
    }
  }
}

/**
 * Warn when no Response action runs on the path where every action succeeds: the usual shape is
 * a Response chained (implicitly) after a catch scope, so on success the catch is Skipped and so
 * is the Response — an HTTP caller waits for nothing and a parent flow fails with 502 BadGateway
 * (NoResponse). Only runAfter-driven skips count (own dependencies and enclosing blocks'); a
 * Response in an if/switch branch may run, so it is never reported. A Response inside a catch
 * scope is fine as long as another Response runs on the success path, so a flow with a Response
 * in Try and one in Catch stays quiet. Other action kinds are not checked: an error-mail chain
 * after a catch scope is deliberate, and reporting it would make the rule noise.
 */
function responseSkippedOnSuccessIssues(m: Model, warn: (code: string, message: string, path?: string) => void): void {
  const responses = m.recs.filter((r) => r.kind === 'response');
  if (responses.length === 0) return;
  const deps = new Map<Rec, RunAfterDep[]>();
  for (const g of m.groups) for (const [r, d] of groupRunAfterDeps(g, m)) deps.set(r, d);

  const memo = new Map<Rec, { skipped: boolean; why?: string }>();
  const visiting = new Set<Rec>();
  const skippedOnSuccess = (r: Rec): { skipped: boolean; why?: string } => {
    const known = memo.get(r);
    if (known) return known;
    if (visiting.has(r)) return { skipped: false }; // a cycle is reported by RUNAFTER_CYCLE
    visiting.add(r);
    let result: { skipped: boolean; why?: string } = { skipped: false };
    if (r.parent) {
      const p = skippedOnSuccess(r.parent);
      if (p.skipped) result = { skipped: true, why: `'${r.name}' is inside '${r.parent.name}', which is Skipped on that path (${p.why})` };
    }
    if (!result.skipped) {
      for (const d of deps.get(r) ?? []) {
        // On the all-success path the target is Succeeded, unless it is itself Skipped there.
        const t = skippedOnSuccess(d.target);
        if (d.statuses.has(t.skipped ? 'skipped' : 'succeeded')) continue;
        const listed = [...d.statuses].map(statusLabel).join(', ');
        result = {
          skipped: true,
          why: t.skipped
            ? `'${r.name}' runs after '${d.target.name}': ${listed}, but '${d.target.name}' is Skipped on that path (${t.why})`
            : `'${r.name}' runs after '${d.target.name}': ${listed}, and '${d.target.name}' is Succeeded on that path`,
        };
        break;
      }
    }
    visiting.delete(r);
    memo.set(r, result);
    return result;
  };

  const verdicts = responses.map((r) => ({ r, ...skippedOnSuccess(r) }));
  if (verdicts.some((v) => !v.skipped)) return;
  const first = verdicts[0];
  const names = verdicts.map((v) => `'${v.r.name}'`).join(', ');
  warn('RUNAFTER_SKIPPED_ON_SUCCESS',
    `No Response action runs when every action succeeds (${names}${verdicts.length === 1 ? ' is' : ' are'} Skipped on that path: ${first.why}). ` +
    `The caller then gets no answer — a parent flow fails with 502 BadGateway (NoResponse). ` +
    `Run the Response after an action that covers every path (a Finally scope with runAfter Succeeded, Failed, Skipped), or list both statuses of the catch scope (runAfter Catch: Succeeded, Skipped).`,
    first.r.path);
}

const LOOKUP_REF = /\b(?:body|outputs|actionBody|actionOutputs)\(\s*'([^']+)'\s*\)[^,]*?\b(_\w+_value)\b/i;
const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Dataverse "Get a row" (GetItem) whose recordId is a lookup column (`_x_value`) read from
 * another action, with no enclosing `if` whose condition mentions that same column of that same
 * action. An empty lookup makes recordId null and fails the action, so an optional lookup needs
 * the guard: wrap the GetItem in an if that checks the lookup column is not empty — a Skipped
 * action reads as null, so a later coalesce() picks whichever read ran. Informational: a required
 * lookup is fine without it, and the cloud saves either way.
 */
function dataverseLookupIssues(m: Model, info: (code: string, message: string, path?: string) => void): void {
  for (const r of m.recs) {
    const c = r.connector;
    if (!c || lower(c.name) !== 'dataverse' || lower(c.operation) !== 'getitem') continue;
    const recordId = c.params?.recordId;
    if (typeof recordId !== 'string') continue;
    const ref = LOOKUP_REF.exec(recordId);
    if (!ref) continue;
    const [, source, column] = ref;
    const sourceRef = new RegExp(`\\(\\s*'${escapeRegExp(source)}'\\s*\\)`, 'i');
    let guarded = false;
    for (let p = r.parent; p && !guarded; p = p.parent) {
      if (p.kind !== 'if' || !p.conditionText) continue;
      guarded = lower(p.conditionText).includes(lower(column)) && sourceRef.test(p.conditionText);
    }
    if (guarded) continue;
    info('DV_LOOKUP_UNGUARDED',
      `Action '${r.name}' gets a row by the lookup column '${column}' of '${source}'. When that lookup is empty, recordId is null and the action fails. ` +
      `If the lookup can be empty, run the action inside an if on the same value — if (!empty(body('${source}')?['${column}'])) { … } — ` +
      `a Skipped action reads as null, so a later coalesce() can fall back to another value.`,
      r.path);
  }
}

/** Kahn's algorithm over the group's dependencies; undefined when they form a cycle. */
function topologicalOrder(recs: Rec[], deps: Map<Rec, RunAfterDep[]>): Rec[] | undefined {
  const indegree = new Map<Rec, number>(recs.map((r) => [r, deps.get(r)!.length]));
  const dependents = new Map<Rec, Rec[]>();
  for (const r of recs) for (const d of deps.get(r)!) dependents.set(d.target, [...(dependents.get(d.target) || []), r]);
  const queue = recs.filter((r) => indegree.get(r) === 0);
  const order: Rec[] = [];
  while (queue.length) {
    const n = queue.shift()!;
    order.push(n);
    for (const d of dependents.get(n) || []) {
      indegree.set(d, indegree.get(d)! - 1);
      if (indegree.get(d) === 0) queue.push(d);
    }
  }
  return order.length === recs.length ? order : undefined;
}

function runAfterPathMessage(from: Rec, read: Rec, fn: string): string {
  const chain = (r: Rec) => {
    const out: Rec[] = [];
    for (let n: Rec | undefined = r; n; n = n.parent) out.push(n);
    return out;
  };
  const fromChain = chain(from);
  const readChain = chain(read);
  // The two sides just below their lowest common block (or the top level).
  const common = fromChain.find((r) => readChain.includes(r));
  const fromTop = common ? fromChain[fromChain.indexOf(common) - 1] : fromChain[fromChain.length - 1];
  const readTop = common ? readChain[readChain.indexOf(common) - 1] : readChain[readChain.length - 1];
  let why: string;
  let fix: string;
  if (common === read) {
    why = `'${from.name}' is inside '${read.name}', and a block can only be read from outside, by an action that runs after it`;
    fix = `Read '${read.name}' from an action after it.`;
  } else if (common === from) {
    why = `'${read.name}' is inside '${from.name}', which evaluates its ${from.kind === 'foreach' ? 'items' : 'expression'} before anything inside it runs`;
    fix = `Read '${read.name}' from an action after '${from.name}'.`;
  } else if (common && fromTop.groupPath !== readTop.groupPath) {
    why = `'${read.name}' is in another branch of '${common.name}'`;
    fix = `Read it after '${common.name}' instead.`;
  } else {
    const reads = readTop === read ? `'${read.name}'` : `'${readTop.name}' (which contains '${read.name}')`;
    const reader = fromTop === from ? `'${from.name}'` : `'${fromTop.name}' (which contains '${from.name}')`;
    why = `${reads} is not a runAfter predecessor of ${reader}: it runs in parallel or later`;
    fix = `Add '${readTop.name}' to the runAfter of '${fromTop.name}' (or of an action it runs after), or read it after the branches join.`;
  }
  return `'${from.name}' references ${fn}('${read.name}'), but ${why}. ` +
    `Power Automate rejects the flow on save ("Action '${read.name}' must either be in 'runAfter' path or within a scope action on the 'runAfter' path of action '${from.name}'"). ` +
    fix;
}

function retryPolicyIssues(policy: unknown, name: string, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!policy || typeof policy !== 'object') {
    issues.push({ level: 'error', code: 'RETRY_POLICY', message: `'${name}' has a retryPolicy that is not an object.`, path });
    return issues;
  }
  const p = policy as Record<string, unknown>;
  const type = typeof p.type === 'string' ? lower(p.type) : undefined;
  if (type === undefined || !RETRY_TYPES.has(type)) {
    issues.push({ level: 'error', code: 'RETRY_POLICY', message: `'${name}' has retryPolicy.type ${JSON.stringify(p.type)}; allowed values are none, fixed and exponential.`, path });
  }
  if (type === 'none') return issues;
  if (p.count !== undefined && (!isInt(p.count) || p.count < LIMITS.retryCount.min || p.count > LIMITS.retryCount.max)) {
    issues.push({ level: 'error', code: 'RETRY_POLICY', message: `'${name}' has retryPolicy.count ${JSON.stringify(p.count)}; allowed range is ${LIMITS.retryCount.min}-${LIMITS.retryCount.max}.`, path });
  }
  for (const key of ['interval', 'minimumInterval', 'maximumInterval'] as const) {
    if (p[key] === undefined) continue;
    const ms = parseIsoDurationMs(p[key]);
    if (ms === undefined) {
      issues.push({ level: 'error', code: 'RETRY_POLICY', message: `'${name}' has retryPolicy.${key} ${JSON.stringify(p[key])}, which is not an ISO 8601 duration (e.g. 'PT20S').`, path });
    } else if (ms < LIMITS.retryIntervalMs.min || ms > LIMITS.retryIntervalMs.max) {
      issues.push({ level: 'error', code: 'RETRY_POLICY', message: `'${name}' has retryPolicy.${key} '${p[key]}'; allowed range is PT5S to P1D.`, path });
    }
  }
  return issues;
}

function recurrenceIssues(rec: unknown, name: string, path: string): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (!rec || typeof rec !== 'object') {
    issues.push({ level: 'error', code: 'RECURRENCE', message: `Trigger '${name}' has a recurrence that is not an object.`, path });
    return issues;
  }
  const r = rec as Record<string, any>;
  const freq = typeof r.frequency === 'string' ? r.frequency : undefined;
  if (freq === undefined || !RECURRENCE_FREQUENCIES.has(lower(freq))) {
    issues.push({ level: 'error', code: 'RECURRENCE', message: `Trigger '${name}' has recurrence.frequency ${JSON.stringify(r.frequency)}; allowed values are Second, Minute, Hour, Day, Week, Month and Year.`, path });
  }
  if (r.interval !== undefined || freq !== undefined) {
    const max = freq ? LIMITS.recurrenceIntervalMax[freq.charAt(0).toUpperCase() + lower(freq).slice(1)] : undefined;
    if (!isInt(r.interval) || r.interval < 1 || (max !== undefined && r.interval > max)) {
      issues.push({ level: 'error', code: 'RECURRENCE', message: `Trigger '${name}' has recurrence.interval ${JSON.stringify(r.interval)}; it must be an integer from 1 to ${max ?? '…'} for frequency '${freq ?? '?'}' (the period can be at most 500 days).`, path });
    }
  }
  // Measured in conformance/save-rules/structure.mjs: each of these fails the save.
  const schedule = r.schedule;
  const scheduleKeys = schedule && typeof schedule === 'object' ? Object.keys(schedule).filter((k) => schedule[k] !== undefined) : [];
  if (scheduleKeys.length > 0 && freq) {
    const f = lower(freq);
    if (f !== 'day' && f !== 'week' && f !== 'month') {
      issues.push({ level: 'error', code: 'RECURRENCE_SCHEDULE', message: `Trigger '${name}' has a schedule with frequency '${freq}'; a schedule needs frequency Day, Week or Month. Power Automate rejects the flow on save ("The recurrence schedule ... has an invalid recurrence frequency '${freq}'").`, path });
    } else {
      if (schedule.weekDays !== undefined && f !== 'week') {
        issues.push({ level: 'error', code: 'RECURRENCE_SCHEDULE', message: `Trigger '${name}' sets schedule.weekDays with frequency '${freq}'; weekDays needs frequency Week. Power Automate rejects the flow on save ("could not have 'WeekDays' for recurrence frequency '${freq}'").`, path });
      }
      if (schedule.monthDays !== undefined && f !== 'month') {
        issues.push({ level: 'error', code: 'RECURRENCE_SCHEDULE', message: `Trigger '${name}' sets schedule.monthDays with frequency '${freq}'; monthDays needs frequency Month. Power Automate rejects the flow on save ("could not have 'MonthDays' for recurrence frequency '${freq}'").`, path });
      }
    }
    const start = typeof r.startTime === 'string' ? Date.parse(r.startTime) : NaN;
    const limit = new Date();
    limit.setUTCMonth(limit.getUTCMonth() + LIMITS.recurrenceScheduleStartMonths);
    if (!Number.isNaN(start) && start > limit.getTime()) {
      issues.push({ level: 'error', code: 'RECURRENCE', message: `Trigger '${name}' has a schedule that starts ${r.startTime}; a scheduled recurrence must next run within ${LIMITS.recurrenceScheduleStartMonths} months. Power Automate rejects the flow on save ("The next execution time ... must be within '18' months from the current time").`, path });
    }
  }
  const startMs = typeof r.startTime === 'string' ? Date.parse(r.startTime) : NaN;
  const latestStart = new Date();
  latestStart.setUTCFullYear(latestStart.getUTCFullYear() + LIMITS.recurrenceStartYears);
  if (!Number.isNaN(startMs) && startMs > latestStart.getTime()) {
    issues.push({ level: 'error', code: 'RECURRENCE', message: `Trigger '${name}' has recurrence.startTime ${r.startTime}, more than ${LIMITS.recurrenceStartYears} years ahead. Power Automate rejects the flow on save ("start time ... cannot be greater than '49' years in the future").`, path });
  }
  if (r.startTime !== undefined && (typeof r.startTime !== 'string' || Number.isNaN(Date.parse(r.startTime)))) {
    issues.push({ level: 'error', code: 'RECURRENCE', message: `Trigger '${name}' has recurrence.startTime ${JSON.stringify(r.startTime)}, which is not a parseable date-time (e.g. '2026-01-01T08:00:00Z').`, path });
  }
  return issues;
}

// ---------------------------------------------------------------------------------------------
// Flow IR → model
// ---------------------------------------------------------------------------------------------

const VAR_TARGET_KINDS = new Set(['setvariable', 'incrementvariable', 'decrementvariable', 'appendtoarrayvariable', 'appendtostringvariable']);

function irModel(ir: FlowIR): Model {
  const recs: Rec[] = [];
  const groups: Group[] = [];
  let trigger: TriggerInfo | undefined;
  let triggerCount = 0;

  function walk(nodes: Node[], path: string, loops: Rec['loopAncestors'], parent?: Rec) {
    const group: Group = { path, recs: [] };
    for (const n of nodes) {
      const anyN = n as any;
      if (n.type === 'trigger' || n.type === 'recurrence') {
        triggerCount++;
        if (!trigger) {
          const inputs = anyN.inputs || {};
          let kind: string | undefined;
          if (n.type === 'trigger') {
            if (anyN.kind === 'http') kind = lower(inputs.triggerKind || 'Http');
            else if (anyN.kind === 'manual') kind = lower(inputs.triggerKind || 'Button');
          }
          trigger = {
            name: n.name,
            path: `nodes.${n.name}`,
            kind,
            // A polling connector trigger's recurrence is held to the same limits.
            recurrence: n.type === 'recurrence' ? inputs : anyN.kind === 'connector' ? inputs.recurrence : undefined,
            concurrencyRuns: anyN.runtimeConfiguration?.concurrency?.runs,
            retryPolicy: inputs.retryPolicy,
            scanValue: n.type === 'trigger' && anyN.kind === 'connector' ? inputs.params : undefined,
          };
        }
        continue;
      }
      const nodePath = `nodes.${n.name}`;
      const rec: Rec = {
        name: n.name,
        path: nodePath,
        kind: 'other',
        runAfter: anyN.runAfter,
        loopAncestors: loops,
        scanValue: undefined,
        retryPolicy: anyN.retryPolicy,
        parent,
        groupPath: path,
        paginationItems: anyN.runtimeConfiguration?.paginationPolicy?.minimumItemCount,
      };
      if (n.type === 'action') {
        const k = anyN.kind as string;
        rec.scanValue = anyN.inputs;
        if (k === 'select' || k === 'filterarray' || k === 'createcsvtable' || k === 'createhtmltable') rec.allowsItem = true;
        if (k === 'select') rec.selectMap = anyN.inputs?.select;
        if (k === 'response') { rec.kind = 'response'; rec.responseKind = anyN.inputs?.kind; }
        else if (k === 'terminate') { rec.kind = 'terminate'; rec.terminate = { runStatus: anyN.inputs?.runStatus, hasRunError: anyN.inputs?.runError !== undefined }; }
        else if (k === 'initializevariable') {
          rec.kind = 'initializevariable';
          const vn = anyN.inputs?.variableName;
          rec.defines = typeof vn === 'string' ? [{ name: vn, type: anyN.inputs?.variableType }] : [];
        } else if (VAR_TARGET_KINDS.has(k)) {
          rec.kind = k as RecKind;
          const target = anyN.inputs?.name ?? anyN.inputs?.variableName;
          if (typeof target === 'string') rec.targets = target;
        }
      } else if (n.type === 'connector' || n.type === 'connectorwebhook') {
        rec.kind = 'connector';
        rec.scanValue = anyN.params;
        if (typeof anyN.connector === 'string' && typeof anyN.operation === 'string') {
          rec.connector = { name: anyN.connector, operation: anyN.operation, params: anyN.params && typeof anyN.params === 'object' ? anyN.params : undefined };
        }
      } else if (n.type === 'foreach') {
        rec.kind = 'foreach';
        rec.scanValue = { itemsExpression: anyN.itemsExpression };
        rec.foreachConcurrency = anyN.runtimeConfiguration?.concurrency?.repetitions;
      } else if (n.type === 'dountil') {
        rec.kind = 'until';
        rec.scanValue = { condition: anyN.condition };
        // The emitter defaults count (60) and timeout (PT1H), so only explicit values are checked.
        rec.until = { actionCount: (anyN.actions || []).length, hasLimit: true, count: anyN.limit, timeout: anyN.timeout };
      } else if (n.type === 'if') {
        rec.kind = 'if';
        rec.scanValue = { condition: anyN.condition };
        rec.conditionText = typeof anyN.condition === 'string' ? anyN.condition : anyN.condition === undefined ? undefined : JSON.stringify(anyN.condition);
      } else if (n.type === 'switch') {
        rec.kind = 'switch';
        rec.scanValue = { expression: anyN.expression };
        rec.switchExpression = anyN.expression;
        rec.caseCount = (anyN.cases || []).length;
      } else if (n.type === 'scope') {
        rec.kind = 'scope';
      }
      recs.push(rec);
      group.recs.push(rec);

      const childLoops: Rec['loopAncestors'] =
        n.type === 'foreach' ? [...loops, { name: n.name, kind: 'foreach' }]
        : n.type === 'dountil' ? [...loops, { name: n.name, kind: 'until' }]
        : loops;
      if (n.type === 'foreach' || n.type === 'dountil' || n.type === 'scope') {
        walk(anyN.actions || [], `${nodePath}.actions`, childLoops, rec);
      } else if (n.type === 'if') {
        walk(anyN.actions || [], `${nodePath}.actions`, childLoops, rec);
        walk(anyN.elseActions || [], `${nodePath}.elseActions`, childLoops, rec);
      } else if (n.type === 'switch') {
        (anyN.cases || []).forEach((c: any, i: number) => walk(c.actions || [], `${nodePath}.cases[${i}].actions`, childLoops, rec));
        walk(anyN.defaultActions || [], `${nodePath}.defaultActions`, childLoops, rec);
      }
    }
    groups.push(group);
  }
  walk(ir.nodes, 'nodes', []);

  const paramNames = ir.parameters ? Object.keys(ir.parameters) : undefined;
  return {
    recs,
    groups,
    trigger,
    triggerCount,
    parameters: paramNames ? new Set(paramNames) : undefined,
    // The emitter adds $connections and $authentication, and the cloud counts them.
    parameterCount: new Set([...(paramNames ?? []), ...IMPLICIT_PARAMETERS]).size,
    connectionReferences: undefined,
    implicitSequentialRunAfter: true,
  };
}

export function collectIrStructureIssues(ir: FlowIR): ValidationIssue[] {
  return runRules(irModel(ir));
}

// ---------------------------------------------------------------------------------------------
// Logic Apps JSON → model
// ---------------------------------------------------------------------------------------------

const LA_CONTAINER_KEYS = new Set(['actions', 'else', 'cases', 'default', 'description', 'metadata', 'runAfter', 'type', 'kind', 'trackedProperties', 'operationOptions', 'runtimeConfiguration']);

function laScanValue(action: any): unknown {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(action)) if (!LA_CONTAINER_KEYS.has(k)) out[k] = v;
  return out;
}

function laKind(type: string): RecKind {
  switch (type) {
    case 'response': case 'terminate': case 'foreach': case 'until': case 'switch': case 'if': case 'scope':
    case 'initializevariable': case 'setvariable': case 'incrementvariable': case 'decrementvariable':
    case 'appendtoarrayvariable': case 'appendtostringvariable':
      return type;
    case 'openapiconnection': case 'openapiconnectionwebhook': case 'openapiconnectionnotification': case 'apiconnection': case 'apiconnectionwebhook':
      return 'connector';
    default:
      return 'other';
  }
}

/** The IR connector name for a Logic Apps apiId (`.../apis/shared_commondataserviceforapps` → `dataverse`). */
function laConnectorName(apiId: string): string {
  const api = apiId.split('/').pop() ?? '';
  const bare = api.replace(/^shared_/, '');
  if (bare === 'commondataserviceforapps') return 'dataverse';
  if (bare === 'sharepointonline') return 'sharepoint';
  return bare;
}

function laModel(def: any, definition: any): Model {
  const recs: Rec[] = [];
  const groups: Group[] = [];

  function walk(actions: any, path: string, loops: Rec['loopAncestors'], parent?: Rec) {
    if (!actions || typeof actions !== 'object') return;
    const group: Group = { path, recs: [] };
    for (const [name, action] of Object.entries<any>(actions)) {
      if (!action || typeof action !== 'object') continue;
      const actionPath = `${path}.${name}`;
      const type = lower(String(action.type ?? ''));
      const rec: Rec = {
        name,
        path: actionPath,
        kind: laKind(type),
        runAfter: action.runAfter,
        loopAncestors: loops,
        scanValue: laScanValue(action),
        retryPolicy: action.inputs?.retryPolicy,
        parent,
        groupPath: path,
        paginationItems: action.runtimeConfiguration?.paginationPolicy?.minimumItemCount,
      };
      if (type === 'select' || type === 'query' || type === 'table') rec.allowsItem = true;
      if (type === 'select') rec.selectMap = action.inputs?.select;
      if (type === 'response') rec.responseKind = typeof action.kind === 'string' ? action.kind : undefined;
      if (type === 'terminate') rec.terminate = { runStatus: action.inputs?.runStatus, hasRunError: action.inputs?.runError !== undefined };
      if (type === 'initializevariable') {
        const vars = Array.isArray(action.inputs?.variables) ? action.inputs.variables : [];
        rec.defines = vars.filter((v: any) => v && typeof v.name === 'string').map((v: any) => ({ name: v.name, type: v.type }));
      }
      if (VAR_TARGET_KINDS.has(type) && typeof action.inputs?.name === 'string') rec.targets = action.inputs.name;
      if (type === 'foreach') rec.foreachConcurrency = action.runtimeConfiguration?.concurrency?.repetitions;
      if (type === 'switch') rec.switchExpression = action.expression;
      if (type === 'if') {
        rec.ifExpression = action.expression;
        rec.conditionText = typeof action.expression === 'string' ? action.expression : action.expression === undefined ? undefined : JSON.stringify(action.expression);
      }
      if (type === 'switch') rec.caseCount = action.cases && typeof action.cases === 'object' ? Object.keys(action.cases).length : 0;
      if (type === 'until') {
        const limit = action.limit && typeof action.limit === 'object' ? action.limit : undefined;
        rec.until = {
          actionCount: action.actions && typeof action.actions === 'object' ? Object.keys(action.actions).length : 0,
          // The cloud requires the property, but accepts an empty one.
          hasLimit: !!limit,
          count: limit?.count,
          timeout: limit?.timeout,
        };
      }
      if (rec.kind === 'connector' && typeof action.inputs?.host?.connectionName === 'string') rec.connectionName = action.inputs.host.connectionName;
      if (rec.kind === 'connector') {
        const apiId = typeof action.inputs?.host?.apiId === 'string' ? action.inputs.host.apiId : '';
        const operationId = typeof action.inputs?.host?.operationId === 'string' ? action.inputs.host.operationId : '';
        if (apiId && operationId) {
          rec.connector = {
            name: laConnectorName(apiId),
            operation: operationId,
            params: action.inputs?.parameters && typeof action.inputs.parameters === 'object' ? action.inputs.parameters : undefined,
            emitted: true,
          };
        }
      }
      recs.push(rec);
      group.recs.push(rec);

      const childLoops: Rec['loopAncestors'] =
        type === 'foreach' ? [...loops, { name, kind: 'foreach' }]
        : type === 'until' ? [...loops, { name, kind: 'until' }]
        : loops;
      walk(action.actions, `${actionPath}.actions`, childLoops, rec);
      walk(action.else?.actions, `${actionPath}.else.actions`, childLoops, rec);
      walk(action.default?.actions, `${actionPath}.default.actions`, childLoops, rec);
      if (action.cases && typeof action.cases === 'object') {
        for (const [caseName, c] of Object.entries<any>(action.cases)) walk(c?.actions, `${actionPath}.cases.${caseName}.actions`, childLoops, rec);
      }
    }
    groups.push(group);
  }
  walk(definition?.actions, 'definition.actions', []);

  const triggerEntries = Object.entries<any>(definition?.triggers || {}).filter(([, t]) => t && typeof t === 'object');
  let trigger: TriggerInfo | undefined;
  if (triggerEntries.length > 0) {
    const [name, t] = triggerEntries[0];
    const type = lower(String(t.type ?? ''));
    trigger = {
      name,
      path: `definition.triggers.${name}`,
      kind: type === 'request' || type === 'manual' ? lower(String(t.kind ?? 'Http')) : undefined,
      // The Recurrence trigger, or a polling connector trigger (same limits).
      recurrence: t.recurrence,
      concurrencyRuns: t.runtimeConfiguration?.concurrency?.runs,
      retryPolicy: t.inputs?.retryPolicy,
      scanValue: laScanValue(t),
      connectionName: typeof t.inputs?.host?.connectionName === 'string' ? t.inputs.host.connectionName : undefined,
    };
  }

  const params = definition?.parameters && typeof definition.parameters === 'object' ? Object.keys(definition.parameters) : undefined;
  const connRefs = def?.properties?.connectionReferences ?? def?.connectionReferences;
  return {
    recs,
    groups,
    trigger,
    triggerCount: triggerEntries.length,
    parameters: params ? new Set(params) : undefined,
    parameterCount: params?.length ?? 0,
    connectionReferences: connRefs && typeof connRefs === 'object' ? new Set(Object.keys(connRefs)) : undefined,
    implicitSequentialRunAfter: false,
  };
}

/** `def` is the whole document (for connectionReferences); `definition` the workflow definition inside it. */
export function collectLogicAppsStructureIssues(def: any, definition: any): ValidationIssue[] {
  return runRules(laModel(def, definition));
}
