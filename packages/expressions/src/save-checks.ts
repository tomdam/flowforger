/**
 * What the cloud checks in a parsed expression when a flow is saved, beyond the grammar
 * (measured by conformance/save-rules/expressions.mjs). Little is: unknown functions, argument
 * counts and literal argument types are all saved and only fail when the action runs, except
 * - the functions that name an action, loop or variable (the cloud reads them to work out what
 *   an action depends on) must have that name: `body()` fails "must have at least one
 *   parameter", `body(1)` fails "The provided parameters ... are not valid";
 * - string literals must use single quotes: `concat("a")` fails;
 * - an '@' anywhere inside an expression: the '@' only starts one (`strayAtSigns`).
 */
import type { ExprNode } from './ast.js';
import { FUNCTION_ARITY } from './arity.js';
import { tokenize, type Token } from './lexer.js';

export interface ExpressionSaveError {
  code: 'EXPR_ARG_COUNT' | 'EXPR_ARG_TYPE' | 'EXPR_SYNTAX';
  message: string;
  /** The function the error is about (EXPR_ARG_COUNT / EXPR_ARG_TYPE). */
  name?: string;
}

/** An '@' the cloud refuses inside an expression. */
export interface StrayAtSign {
  /** Offset of the '@' in the text that was checked. */
  offset: number;
  /** The cloud's message for it. */
  message: string;
}

const strayAtCache = new Map<string, StrayAtSign[]>();
const NO_STRAY_AT: StrayAtSign[] = [];

/**
 * Every '@' the cloud refuses to save in an expression (conformance/save-rules/expressions.mjs,
 * the `at-*` cases). An '@' starts an expression and is not part of one, so the cloud rejects it
 * - before an argument or an index: `@concat(@concat('a'))`, `@createArray(1)[@add(0, 1)]`,
 * - anywhere inside `@{...}`, also right after the brace: `@{@concat('a')}`, `@{@'a'}`, `@{@@x()}`,
 * with "The template language expression '…' is not valid: the string character '@' at position
 * 'N' is not expected." An '@' inside a string literal is text and is fine.
 *
 * `kind` is 'expression' for a whole value with its leading '@' (the one '@' that is allowed) and
 * 'segment' for the text between `@{` and `}`. The shared parser tolerates these (flows stored by
 * old FlowForger versions have them), so this is a separate check. Text that does not tokenize
 * gives no result: it is a syntax error already.
 *
 * 'condition' is a Flow IR If condition, which is never deployed as written: the emitter turns
 * `and`/`or`/`not` and the comparisons below them into a condition object and each operand into
 * a value of its own, so an '@' that starts such an operand is fine
 * (`@greater(@length(x), 1)` becomes `{ greater: ['@length(x)', 1] }`). Any other '@' stays.
 */
export function strayAtSigns(text: string, kind: 'expression' | 'segment' | 'condition'): StrayAtSign[] {
  // Nearly every expression has no second '@' at all.
  if (text.indexOf('@', kind === 'segment' ? 0 : text.indexOf('@') + 1) === -1) return NO_STRAY_AT;
  const key = kind + text;
  const hit = strayAtCache.get(key);
  if (hit) return hit;

  let result = NO_STRAY_AT;
  try {
    const tokens = tokenize(text);
    const leading = kind !== 'segment' && tokens[0]?.t === '@' ? tokens[0].pos + 1 : 0;
    // The cloud names the expression without its leading '@' and counts positions from there.
    const source = text.slice(leading);
    const operands = kind === 'condition' ? conditionOperandStarts(tokens) : undefined;
    const stray = tokens.filter((tk, i) => tk.t === '@' && !(leading && i === 0) && !operands?.has(i));
    if (stray.length) {
      result = stray.map((tk) => ({
        offset: tk.pos,
        message: `The template language expression '${source}' is not valid: the string character '@' at position '${tk.pos - leading}' is not expected.`,
      }));
    }
  } catch {
    // not tokenizable: reported as a syntax error by the parser
  }
  if (strayAtCache.size >= 10_000) strayAtCache.clear();
  strayAtCache.set(key, result);
  return result;
}

// The functions the emitter's expressionToCondition takes apart (matched by exact name, as there).
const CONDITION_LOGICAL = new Set(['and', 'or', 'not']);
const CONDITION_COMPARISON = new Set(['equals', 'greater', 'greaterOrEquals', 'less', 'lessOrEquals', 'contains', 'startsWith', 'endsWith']);

/**
 * Token indexes of the '@' signs that start an operand of an If condition: the whole condition,
 * an argument of and/or/not at the top of it (recursively), or an argument of a comparison there.
 * Lenient: the tokens come from text the parser has accepted.
 */
function conditionOperandStarts(tokens: Token[]): Set<number> {
  const starts = new Set<number>();
  let i = 0;
  const expr = (structural: boolean, operand: boolean): void => {
    if (tokens[i].t === '@') {
      if (operand) starts.add(i);
      i++;
    }
    const tk = tokens[i];
    if (tk.t === 'eof') return;
    i++;
    if (tk.t !== 'ident' || tokens[i].t !== '(') return; // a literal or a keyword
    i++;
    const logical = structural && CONDITION_LOGICAL.has(tk.v);
    const comparison = structural && CONDITION_COMPARISON.has(tk.v);
    while (tokens[i].t !== ')' && tokens[i].t !== 'eof') {
      const before = i;
      expr(logical, logical || comparison);
      if (tokens[i].t === ',' || i === before) i++;
    }
    if (tokens[i].t === ')') i++;
    // the path after a call: ?, .name, [index]
    for (;;) {
      const t = tokens[i].t;
      if (t === '?' || t === '.') i++;
      else if (t === 'ident' && tokens[i - 1].t === '.') i++;
      else if (t === '[') {
        i++;
        expr(false, false);
        if (tokens[i].t === ']') i++;
      } else break;
    }
  };
  expr(true, true);
  return starts;
}

/** Functions whose first argument names an action, loop or variable (lowercase). */
const NAMED_REFERENCE_FUNCTIONS = new Set(['variables', 'body', 'actionbody', 'outputs', 'actionoutputs', 'actions', 'items', 'result']);

/** The errors the cloud would refuse to save this expression for, in source order. */
export function expressionSaveErrors(node: ExprNode): ExpressionSaveError[] {
  const errors: ExpressionSaveError[] = [];
  visit(node, errors);
  return errors;
}

/**
 * The cloud's run-time message for a call with a number of arguments the function does not take
 * (conformance/flows/expr-errors.ff.ts); undefined when the count is fine or not measured.
 */
export function argumentCountMessage(name: string, count: number): string | undefined {
  const entry = FUNCTION_ARITY[name.toLowerCase()];
  if (!entry) return undefined;
  const [min, max, message] = entry;
  if (count >= min && count <= max) return undefined;
  return message.replace('{name}', name).replace('{count}', String(count));
}

export interface ExpressionRuntimeError {
  code: 'EXPR_ARG_COUNT';
  name: string;
  message: string;
}

/**
 * Calls the cloud saves but fails whenever it evaluates them: a wrong number of arguments.
 * A named reference without its name is left out: that one is a save error.
 */
export function expressionRuntimeErrors(node: ExprNode): ExpressionRuntimeError[] {
  const errors: ExpressionRuntimeError[] = [];
  const walk = (n: ExprNode): void => {
    if (n.kind !== 'call') return;
    const lower = n.name.toLowerCase();
    const message = argumentCountMessage(n.name, n.args.length);
    if (message && !(n.args.length === 0 && NAMED_REFERENCE_FUNCTIONS.has(lower))) {
      errors.push({ code: 'EXPR_ARG_COUNT', name: n.name, message });
    }
    for (const arg of n.args) walk(arg);
    for (const seg of n.path) if (seg.kind === 'index') walk(seg.expr);
  };
  walk(node);
  return errors;
}

function visit(node: ExprNode, errors: ExpressionSaveError[]): void {
  if (node.kind === 'str' && node.quote === '"') {
    errors.push({
      code: 'EXPR_SYNTAX',
      message: `the string "${node.value}" is in double quotes; expression strings must be in single quotes`,
    });
    return;
  }
  if (node.kind !== 'call') return;
  if (NAMED_REFERENCE_FUNCTIONS.has(node.name.toLowerCase())) {
    const first = node.args[0];
    if (!first) {
      errors.push({ code: 'EXPR_ARG_COUNT', name: node.name, message: `The template language function '${node.name}' must have at least one parameter.` });
    } else if (first.kind === 'num' || first.kind === 'bool' || first.kind === 'null') {
      errors.push({ code: 'EXPR_ARG_TYPE', name: node.name, message: `The provided parameters for template language function '${node.name}' are not valid.` });
    }
  }
  for (const arg of node.args) visit(arg, errors);
  for (const seg of node.path) if (seg.kind === 'index') visit(seg.expr, errors);
}
