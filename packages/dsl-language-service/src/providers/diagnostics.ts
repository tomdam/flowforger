/**
 * Diagnostics Provider - detects DSL-specific errors and warnings.
 * Uses the symbol index to validate code and report issues.
 */

import ts from 'typescript';
import {
  buildSymbolIndex,
  findUnusedVariables,
  findInvalidActionReferences,
  findInvalidParameterReferences,
  findInvalidConnectionReferences,
  getAllParameterNames,
  getAllConnectionReferenceNames,
  type SymbolIndex,
} from '../analyzer/symbol-index.js';
import {
  parseSource,
  getNodeRange,
  findFlowClass,
  findActionMethod,
  findTriggerMethod,
  hasDecorator,
  getDecoratorArgument,
  type SourceRange,
} from '../analyzer/dsl-parser.js';
import { findDuplicateActions } from '../analyzer/action-finder.js';
import { findDuplicateVariables } from '../analyzer/variable-finder.js';
import { DiagnosticCodes, type DiagnosticSeverity } from '../data/diagnostic-codes.js';
import { flowContextMethods } from '../data/flow-context-methods.js';
import {
  parseExpression,
  parseTemplateWithDiagnostics,
  walkCalls,
  KNOWN_FUNCTIONS,
  ParseError,
  expressionSaveErrors,
  expressionRuntimeErrors,
  strayAtSigns,
  type ExprNode,
} from '@flowforger/expressions';
import { getPositionFromOffset } from '../analyzer/dsl-parser.js';
import { invalidActionNameParts, MAX_FLOW_DESCRIPTION_LENGTH, flowDescriptionTooLongMessage } from '@flowforger/ir';
import { findUndefinedCloudParameters, undefinedCloudParameterMessage } from '@flowforger/connectors-shared';

/**
 * A diagnostic message with location information.
 */
export interface Diagnostic {
  /** Diagnostic code (e.g., DSL001) */
  code: string;
  /** Severity level */
  severity: DiagnosticSeverity;
  /** Human-readable message */
  message: string;
  /** Location in the source */
  range: SourceRange;
  /** Source identifier */
  source: string;
}

/**
 * Options for diagnostic analysis.
 */
export interface DiagnosticsOptions {
  /** Check for missing @Flow decorator */
  checkFlowDecorator?: boolean;
  /** Check for missing trigger */
  checkTrigger?: boolean;
  /** Check for missing @Action */
  checkAction?: boolean;
  /** Check for invalid action references */
  checkActionReferences?: boolean;
  /** Check for invalid variable references */
  checkVariableReferences?: boolean;
  /** Check for invalid parameter references */
  checkParameterReferences?: boolean;
  /** Check for invalid connection reference usages */
  checkConnectionReferences?: boolean;
  /** Check for unused variables */
  checkUnusedVariables?: boolean;
  /** Check for duplicate action names */
  checkDuplicateActions?: boolean;
  /** Check for duplicate variable declarations */
  checkDuplicateVariables?: boolean;
  /** Check for variable initialization inside control structures */
  checkNestedVariableInit?: boolean;
  /** Check for missing await on action calls */
  checkMissingAwait?: boolean;
  /** Check for return/throw/try/break/continue and const variables in @Action method */
  checkActionMethodBody?: boolean;
  /** Check for multiple @Action methods in a single class */
  checkMultipleActionMethods?: boolean;
  /** Check @runAfter annotations for invalid status values and action references */
  checkRunAfterAnnotations?: boolean;
  /** Check for empty @Flow name */
  checkFlowName?: boolean;
  /** Check @type and JSON annotations (@metadata, @retryPolicy, etc.) in JSDoc */
  checkJSDocAnnotations?: boolean;
  /** Check for unrecognized ctx method calls */
  checkUnknownCtxMethods?: boolean;
  /** Check for quoted spread operator like '...varName' in array literals */
  checkQuotedSpread?: boolean;
  /** Check for self-referential array reassignment like `x = [...x, value]` */
  checkSelfRefArrayReassign?: boolean;
  /** Check Power Automate expressions inside ctx.eval(`...`) literals (DSL033, DSL034) */
  checkEvalExpressions?: boolean;
  /** Check `@action` tag values for characters the cloud refuses in an action name (DSL035) */
  checkActionNameTags?: boolean;
  /** Check ctx.response()/ctx.terminate() placement: not inside loops (DSL037), response needs a request trigger (DSL038) */
  checkActionPlacement?: boolean;
  /** Check definition limits: name length, action/switch-case/variable counts (DSL039-DSL042) */
  checkLimits?: boolean;
  /** Check response kind vs trigger (DSL044) and @RecurrenceTrigger options (DSL045, DSL046) */
  checkTriggerOptions?: boolean;
  /** Check flow variables changed inside a foreach that runs in parallel in the cloud (DSL047) */
  checkParallelLoopState?: boolean;
  /** Check that actions only read actions on their runAfter path (DSL048) */
  checkRunAfterPath?: boolean;
  /** Check connector call parameters against the parameters the cloud operation defines (DSL052) */
  checkConnectorParameters?: boolean;
  /** Check for ctx.eval('@…') used inside another expression (DSL053) */
  checkNestedEval?: boolean;
  /** Check variable updates whose value reads the variable itself (DSL054) */
  checkVariableSelfReference?: boolean;
  /** Check the flow description against the designer's 1024-character limit (DSL055) */
  checkFlowDescriptionLength?: boolean;
  /**
   * Report TypeScript parse errors (DSL051). TypeScript recovers from most syntax errors, so
   * without this the recovered AST is analysed — and compiled — as if the source were valid.
   * Hosts that already show TypeScript's own syntax diagnostics (the LSP server, Monaco) turn it off.
   */
  checkSyntax?: boolean;
}

const defaultOptions: DiagnosticsOptions = {
  checkFlowDecorator: true,
  checkTrigger: true,
  checkAction: true,
  checkActionReferences: true,
  checkVariableReferences: true,
  checkParameterReferences: true,
  checkConnectionReferences: true,
  checkUnusedVariables: true, // Now enabled - improved detection handles variables in expressions
  checkDuplicateActions: true,
  checkDuplicateVariables: true,
  checkNestedVariableInit: true,
  checkMissingAwait: true,
  checkActionMethodBody: true,
  checkMultipleActionMethods: true,
  checkRunAfterAnnotations: true,
  checkFlowName: true,
  checkJSDocAnnotations: true,
  checkUnknownCtxMethods: true,
  checkQuotedSpread: true,
  checkSelfRefArrayReassign: true,
  checkEvalExpressions: true,
  checkActionNameTags: true,
  checkActionPlacement: true,
  checkLimits: true,
  checkTriggerOptions: true,
  checkParallelLoopState: true,
  checkRunAfterPath: true,
  checkConnectorParameters: true,
  checkNestedEval: true,
  checkVariableSelfReference: true,
  checkFlowDescriptionLength: true,
  checkSyntax: true,
};

/**
 * Analyze source code and return diagnostics.
 */
export function getDiagnostics(
  code: string,
  options: DiagnosticsOptions = {}
): Diagnostic[] {
  const opts = { ...defaultOptions, ...options };
  const diagnostics: Diagnostic[] = [];

  // Build symbol index
  const index = buildSymbolIndex(code);
  const sourceFile = index.sourceFile;

  // Check TypeScript syntax
  if (opts.checkSyntax) {
    diagnostics.push(...checkSyntax(sourceFile));
  }

  // Check flow structure
  if (opts.checkFlowDecorator || opts.checkTrigger || opts.checkAction) {
    diagnostics.push(...checkFlowStructure(sourceFile, index, opts));
  }

  // Check action references
  if (opts.checkActionReferences) {
    diagnostics.push(...checkActionReferences(index));
  }

  // Check variable references
  if (opts.checkVariableReferences) {
    diagnostics.push(...checkVariableReferences(sourceFile, index));
  }

  // Check parameter references
  if (opts.checkParameterReferences) {
    diagnostics.push(...checkParameterReferences(index));
  }

  // Check connection reference usages
  if (opts.checkConnectionReferences) {
    diagnostics.push(...checkConnectionReferences(index));
  }

  // Check for unused symbols
  if (opts.checkUnusedVariables) {
    diagnostics.push(...checkUnusedVariables(index));
  }

  // Check for duplicates
  if (opts.checkDuplicateActions) {
    diagnostics.push(...checkDuplicateActions(index));
  }

  // Check for duplicate variable declarations (DSL030)
  if (opts.checkDuplicateVariables) {
    diagnostics.push(...checkDuplicateVariables(code));
  }

  // Check for variable initialization inside control structures
  if (opts.checkNestedVariableInit) {
    diagnostics.push(...checkNestedVariableInitialization(sourceFile));
  }

  // Check for missing await on action calls
  if (opts.checkMissingAwait) {
    diagnostics.push(...checkMissingAwait(sourceFile));
  }

  // Check for return/throw/try/break/continue and const variables in @Action method (DSL018, DSL020, DSL025)
  if (opts.checkActionMethodBody) {
    diagnostics.push(...checkActionMethodBody(sourceFile));
  }

  // Check for multiple @Action methods (DSL019)
  if (opts.checkMultipleActionMethods) {
    diagnostics.push(...checkMultipleActionMethods(sourceFile));
  }

  // Check @runAfter annotations (DSL021, DSL022)
  if (opts.checkRunAfterAnnotations) {
    diagnostics.push(...checkRunAfterAnnotations(sourceFile, index));
  }

  // Check for empty @Flow name (DSL023)
  if (opts.checkFlowName) {
    diagnostics.push(...checkFlowName(sourceFile));
  }

  // Check @type and JSON annotations in JSDoc (DSL024, DSL027)
  if (opts.checkJSDocAnnotations) {
    diagnostics.push(...checkJSDocAnnotations(sourceFile));
  }

  // Check for unrecognized ctx method calls (DSL026)
  if (opts.checkUnknownCtxMethods) {
    diagnostics.push(...checkUnknownCtxMethods(sourceFile));
  }

  // Check Power Automate expressions inside ctx.eval literals (DSL033, DSL034)
  if (opts.checkEvalExpressions) {
    diagnostics.push(...checkEvalExpressions(sourceFile));
  }

  // Check @action tag values the cloud would refuse as an action name (DSL035)
  if (opts.checkActionNameTags) {
    diagnostics.push(...checkActionNameTags(sourceFile));
  }

  // Check Response/Terminate placement: not inside loops, Response needs a request trigger (DSL037, DSL038)
  if (opts.checkActionPlacement) {
    diagnostics.push(...checkActionPlacement(sourceFile));
  }

  // Check definition limits (DSL039-DSL042) and an inline retryPolicy in ctx.http inputs (DSL043)
  if (opts.checkLimits) {
    diagnostics.push(...checkLimits(sourceFile, index));
    diagnostics.push(...checkHttpRetryPolicyInputs(sourceFile));
  }

  // Check response kind vs trigger and @RecurrenceTrigger options (DSL044-DSL046)
  if (opts.checkTriggerOptions) {
    diagnostics.push(...checkTriggerOptions(sourceFile));
  }

  // Check flow variables changed inside a parallel foreach (DSL047)
  if (opts.checkParallelLoopState) {
    diagnostics.push(...checkParallelLoopState(sourceFile));
  }

  // Check that actions only read actions on their runAfter path (DSL048)
  if (opts.checkRunAfterPath) {
    diagnostics.push(...checkRunAfterPath(sourceFile, index));
  }

  // Check connector parameters the cloud operation does not define (DSL052)
  if (opts.checkConnectorParameters) {
    diagnostics.push(...checkConnectorParameters(sourceFile));
  }

  // Check ctx.eval('@…') inside another expression (DSL053)
  if (opts.checkNestedEval) {
    diagnostics.push(...checkNestedEval(sourceFile));
  }

  // Check variable updates whose value reads the variable itself (DSL054)
  if (opts.checkVariableSelfReference) {
    diagnostics.push(...checkVariableSelfReference(sourceFile));
  }

  // Check the flow description's length (DSL055)
  if (opts.checkFlowDescriptionLength) {
    diagnostics.push(...checkFlowDescriptionLength(sourceFile));
  }

  // Check for quoted spread / self-referential array reassignment (DSL028, DSL029)
  if (opts.checkQuotedSpread || opts.checkSelfRefArrayReassign) {
    diagnostics.push(...checkArrayAntiPatterns(sourceFile, index, opts));
  }

  return diagnostics;
}

/**
 * Check flow structure (decorators, trigger, action method).
 */
/** TypeScript's own parse diagnostics for the source file (not exposed on the public type). */
function parseDiagnosticsOf(sourceFile: ts.SourceFile): readonly ts.DiagnosticWithLocation[] {
  return (sourceFile as ts.SourceFile & { parseDiagnostics?: readonly ts.DiagnosticWithLocation[] }).parseDiagnostics ?? [];
}

/**
 * Report TypeScript parse errors as DSL051 (one per parse diagnostic, in source order).
 * `ts.createSourceFile` never throws: it recovers and records the errors on the source
 * file, so every later check — and the transformer — would otherwise run on a recovered
 * AST whose expressions are not what the author wrote.
 */
function checkSyntax(sourceFile: ts.SourceFile): Diagnostic[] {
  return parseDiagnosticsOf(sourceFile).map((d) => {
    const start = sourceFile.getLineAndCharacterOfPosition(d.start);
    const end = sourceFile.getLineAndCharacterOfPosition(d.start + Math.max(d.length, 1));
    return {
      code: DiagnosticCodes.DSL051.code,
      severity: DiagnosticCodes.DSL051.severity,
      message: DiagnosticCodes.DSL051.format!(ts.flattenDiagnosticMessageText(d.messageText, ' ')),
      range: { start, end },
      source: 'flowforger',
    };
  });
}

function checkFlowStructure(
  sourceFile: ts.SourceFile,
  index: SymbolIndex,
  opts: DiagnosticsOptions
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  // Find any class declarations
  let hasClass = false;
  ts.forEachChild(sourceFile, (node) => {
    if (ts.isClassDeclaration(node)) {
      hasClass = true;
    }
  });

  // If there's a class but no @Flow decorator
  if (hasClass && opts.checkFlowDecorator && !index.flow.exists) {
    // Find the class to get its range
    ts.forEachChild(sourceFile, (node) => {
      if (ts.isClassDeclaration(node)) {
        const range = getNodeRange(sourceFile, node);
        diagnostics.push({
          code: DiagnosticCodes.DSL001.code,
          severity: DiagnosticCodes.DSL001.severity,
          message: DiagnosticCodes.DSL001.format!(),
          range: {
            start: range.start,
            end: { line: range.start.line, character: range.start.character + 5 },
          },
          source: 'flowforger',
        });
      }
    });
  }

  // If @Flow exists but no trigger
  if (index.flow.exists && opts.checkTrigger && !index.flow.hasTrigger) {
    const flowClass = findFlowClass(sourceFile);
    if (flowClass) {
      const range = getNodeRange(sourceFile, flowClass);
      diagnostics.push({
        code: DiagnosticCodes.DSL002.code,
        severity: DiagnosticCodes.DSL002.severity,
        message: DiagnosticCodes.DSL002.format!(),
        range: {
          start: range.start,
          end: { line: range.start.line, character: range.start.character + 10 },
        },
        source: 'flowforger',
      });
    }
  }

  // If @Flow exists but no @Action method
  if (index.flow.exists && opts.checkAction && !index.flow.hasAction) {
    const flowClass = findFlowClass(sourceFile);
    if (flowClass) {
      const range = getNodeRange(sourceFile, flowClass);
      diagnostics.push({
        code: DiagnosticCodes.DSL003.code,
        severity: DiagnosticCodes.DSL003.severity,
        message: DiagnosticCodes.DSL003.format!(),
        range: {
          start: range.start,
          end: { line: range.start.line, character: range.start.character + 10 },
        },
        source: 'flowforger',
      });
    }
  }

  return diagnostics;
}

/**
 * Check for invalid action references.
 */
function checkActionReferences(index: SymbolIndex): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const invalidRefs = findInvalidActionReferences(index);

  for (const ref of invalidRefs) {
    diagnostics.push({
      code: DiagnosticCodes.DSL004.code,
      severity: DiagnosticCodes.DSL004.severity,
      message: DiagnosticCodes.DSL004.format!(ref.name),
      range: ref.range,
      source: 'flowforger',
    });
  }

  return diagnostics;
}

/**
 * Find all comment ranges in the source file.
 * Returns an array of [start, end] positions for each comment.
 */
function findCommentRanges(sourceText: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];

  // Match single-line comments (// ...) and multi-line comments (/* ... */ including JSDoc)
  const commentPattern = /\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
  let match;
  while ((match = commentPattern.exec(sourceText)) !== null) {
    ranges.push([match.index, match.index + match[0].length]);
  }

  return ranges;
}

/**
 * Check if a position is inside any comment range.
 */
function isInComment(position: number, commentRanges: Array<[number, number]>): boolean {
  return commentRanges.some(([start, end]) => position >= start && position < end);
}

/**
 * Check for invalid variable references (case-insensitive, matching Logic Apps behavior).
 * Skips references inside JSDoc comments (e.g., @description containing PA expressions).
 */
function checkVariableReferences(
  sourceFile: ts.SourceFile,
  index: SymbolIndex
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  // Use `sourceFile.text` (raw input), not `getText()`. The latter strips leading
  // detached trivia (e.g., file-level JSDoc), which shifts regex match offsets
  // relative to the line map and produces diagnostics on wrong lines.
  const sourceText = sourceFile.text;
  // Build case-insensitive lookup set from TypeScript variable names
  const validNames = new Set(
    index.variables.filter((v) => v.isInitialDeclaration).map((v) => v.name.toLowerCase())
  );

  // Also include original PA names from @originalName JSDoc annotations.
  // e.g., /** @originalName "Activity FetchXML Filter" */ let Activity_FetchXML_Filter = ...
  // The original name is used in appendToStringVariable(), variables(), etc.
  const originalNamePattern = /@originalName\s+"([^"]+)"/g;
  let origMatch;
  while ((origMatch = originalNamePattern.exec(sourceText)) !== null) {
    validNames.add(origMatch[1].toLowerCase());
  }

  // Find all comment ranges to skip matches inside comments
  const commentRanges = findCommentRanges(sourceText);

  // Find variables() calls
  const pattern = /variables\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  let match;

  while ((match = pattern.exec(sourceText)) !== null) {
    // Skip matches inside comments (e.g., JSDoc @description with PA expressions)
    if (isInComment(match.index, commentRanges)) {
      continue;
    }

    const name = match[1];
    const matchLine = sourceFile.getLineAndCharacterOfPosition(match.index).line;

    // Skip if this is inside a ctx.eval() or ctx.braced() call (contains raw PA expressions)
    // Look backwards from match to find if we're inside one of these
    const beforeMatch = sourceText.substring(0, match.index);

    // Check for ctx.eval(`...`)
    const lastEvalStart = beforeMatch.lastIndexOf('ctx.eval(`');
    const lastBacktick = beforeMatch.lastIndexOf('`)');
    if (lastEvalStart !== -1 && (lastBacktick === -1 || lastBacktick < lastEvalStart)) {
      continue;
    }

    // Check for ctx.braced(...) - can contain variables() calls with original names
    const lastBracedStart = beforeMatch.lastIndexOf('ctx.braced(');
    const lastCloseParen = beforeMatch.lastIndexOf(')');
    // Count parentheses to find matching close
    if (lastBracedStart !== -1) {
      let parenCount = 1;
      let pos = lastBracedStart + 'ctx.braced('.length;
      while (pos < beforeMatch.length && parenCount > 0) {
        if (beforeMatch[pos] === '(') parenCount++;
        if (beforeMatch[pos] === ')') parenCount--;
        pos++;
      }
      // If we haven't closed all parens yet, we're inside ctx.braced()
      if (parenCount > 0) {
        continue;
      }
    }

    // Check if variable exists and is declared before this reference (case-insensitive)
    const lowerName = name.toLowerCase();
    const variable = index.variables.find(
      (v) => v.name.toLowerCase() === lowerName && v.isInitialDeclaration && v.line < matchLine
    );

    if (!variable && !validNames.has(lowerName)) {
      const startPos = sourceFile.getLineAndCharacterOfPosition(match.index);
      const endPos = sourceFile.getLineAndCharacterOfPosition(
        match.index + match[0].length
      );

      diagnostics.push({
        code: DiagnosticCodes.DSL005.code,
        severity: DiagnosticCodes.DSL005.severity,
        message: DiagnosticCodes.DSL005.format!(name),
        range: { start: startPos, end: endPos },
        source: 'flowforger',
      });
    }
  }

  // Also check methods that take a variable name as parameter
  // (e.g., ctx.appendToStringVariable('varName', value))
  const varNameMethods = /(?:appendToStringVariable)\s*\(\s*['"]([^'"]+)['"]/g;
  let varMethodMatch;

  while ((varMethodMatch = varNameMethods.exec(sourceText)) !== null) {
    if (isInComment(varMethodMatch.index, commentRanges)) {
      continue;
    }

    const name = varMethodMatch[1];
    const lowerName = name.toLowerCase();

    if (!validNames.has(lowerName)) {
      // Highlight just the variable name string argument
      const nameArgOffset = varMethodMatch.index + varMethodMatch[0].indexOf(name) - 1; // include the quote
      const startPos = sourceFile.getLineAndCharacterOfPosition(nameArgOffset);
      const endPos = sourceFile.getLineAndCharacterOfPosition(nameArgOffset + name.length + 2); // include both quotes

      diagnostics.push({
        code: DiagnosticCodes.DSL005.code,
        severity: DiagnosticCodes.DSL005.severity,
        message: DiagnosticCodes.DSL005.format!(name),
        range: { start: startPos, end: endPos },
        source: 'flowforger',
      });
    }
  }

  // Check bare-identifier assignments: `x = value` where x was never declared with `let`.
  // variable-finder only indexes reassignments when a prior `let` exists, so these slip
  // past the push/variables() regexes above.
  const assignedButUndeclared = new Set<string>();
  function visitAssignments(node: ts.Node): void {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      const name = node.left.text;
      const lower = name.toLowerCase();
      // Skip 'ctx' and common JS globals to avoid noise.
      if (name === 'ctx' || name === 'console' || name === 'window' || name === 'globalThis') {
        // no-op
      } else if (!validNames.has(lower) && !assignedButUndeclared.has(name)) {
        assignedButUndeclared.add(name);
        const nameStart = node.left.getStart(sourceFile);
        const startPos = sourceFile.getLineAndCharacterOfPosition(nameStart);
        const endPos = sourceFile.getLineAndCharacterOfPosition(node.left.getEnd());
        diagnostics.push({
          code: DiagnosticCodes.DSL005.code,
          severity: DiagnosticCodes.DSL005.severity,
          message: DiagnosticCodes.DSL005.format!(name),
          range: { start: startPos, end: endPos },
          source: 'flowforger',
        });
      }
    }
    ts.forEachChild(node, visitAssignments);
  }
  visitAssignments(sourceFile);

  // Check array.push() calls — generates AppendToArrayVariable, so the array must be declared.
  // Match standalone identifiers before .push( — exclude chained access like ctx.something.push(
  const pushPattern = /(?<![.\w])([a-zA-Z_$][\w$]*)\.push\s*\(/g;
  let pushMatch;

  while ((pushMatch = pushPattern.exec(sourceText)) !== null) {
    if (isInComment(pushMatch.index, commentRanges)) {
      continue;
    }

    const name = pushMatch[1];
    const lowerName = name.toLowerCase();

    // Skip known non-variable identifiers
    if (name === 'ctx' || name === 'Array' || name === 'console') {
      continue;
    }

    if (!validNames.has(lowerName)) {
      const startPos = sourceFile.getLineAndCharacterOfPosition(pushMatch.index);
      const endPos = sourceFile.getLineAndCharacterOfPosition(
        pushMatch.index + name.length
      );

      diagnostics.push({
        code: DiagnosticCodes.DSL005.code,
        severity: DiagnosticCodes.DSL005.severity,
        message: DiagnosticCodes.DSL005.format!(name),
        range: { start: startPos, end: endPos },
        source: 'flowforger',
      });
    }
  }

  return diagnostics;
}

/**
 * Check for invalid parameter references.
 */
function checkParameterReferences(index: SymbolIndex): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const invalidRefs = findInvalidParameterReferences(index);
  const definedParams = getAllParameterNames(index);
  const definedList = definedParams.length > 0 ? definedParams.join(', ') : undefined;

  for (const ref of invalidRefs) {
    diagnostics.push({
      code: DiagnosticCodes.DSL015.code,
      severity: DiagnosticCodes.DSL015.severity,
      message: DiagnosticCodes.DSL015.format!(ref.name, definedList),
      range: ref.range,
      source: 'flowforger',
    });
  }

  return diagnostics;
}

/**
 * Check for invalid connection reference usages.
 */
function checkConnectionReferences(index: SymbolIndex): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const invalidRefs = findInvalidConnectionReferences(index);
  const definedRefs = getAllConnectionReferenceNames(index);
  const definedList = definedRefs.length > 0 ? definedRefs.join(', ') : undefined;

  for (const ref of invalidRefs) {
    diagnostics.push({
      code: DiagnosticCodes.DSL016.code,
      severity: DiagnosticCodes.DSL016.severity,
      message: DiagnosticCodes.DSL016.format!(ref.name, definedList),
      range: ref.range,
      source: 'flowforger',
    });
  }

  return diagnostics;
}

/**
 * Check for unused variables.
 */
function checkUnusedVariables(index: SymbolIndex): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const unused = findUnusedVariables(index);

  for (const variable of unused) {
    diagnostics.push({
      code: DiagnosticCodes.DSL007.code,
      severity: DiagnosticCodes.DSL007.severity,
      message: DiagnosticCodes.DSL007.format!(variable.name),
      range: variable.nameRange,
      source: 'flowforger',
    });
  }

  return diagnostics;
}

/**
 * Check for duplicate action names.
 */
function checkDuplicateActions(index: SymbolIndex): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const duplicateGroups = findDuplicateActions(index.actions);

  for (const group of duplicateGroups) {
    // Skip the first one (it's the original), report the duplicates
    for (let i = 1; i < group.length; i++) {
      const duplicate = group[i];
      const original = group[0];

      diagnostics.push({
        code: DiagnosticCodes.DSL008.code,
        severity: DiagnosticCodes.DSL008.severity,
        message: DiagnosticCodes.DSL008.format!(
          duplicate.name,
          String(original.line + 1)
        ),
        range: duplicate.nameRange,
        source: 'flowforger',
      });
    }
  }

  return diagnostics;
}

/**
 * Check for duplicate variable declarations (case-sensitive).
 * Each `let x` becomes a Power Automate InitializeVariable action, and PA
 * requires unique variable names. The transformer also throws on this, but
 * surfacing it as an LSP diagnostic shows the error in the Problems panel
 * before the user tries to compile/run.
 *
 * Re-walks the source via `findDuplicateVariables` because the symbol index
 * collapses second `let x` and reassignment `x = ...` into the same shape.
 */
function checkDuplicateVariables(code: string): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const groups = findDuplicateVariables(code);

  for (const group of groups) {
    // First declaration is the original; flag every subsequent one.
    const original = group[0];
    for (let i = 1; i < group.length; i++) {
      const duplicate = group[i];
      diagnostics.push({
        code: DiagnosticCodes.DSL030.code,
        severity: DiagnosticCodes.DSL030.severity,
        message: DiagnosticCodes.DSL030.format!(
          duplicate.name,
          String(original.line + 1)
        ),
        range: duplicate.nameRange,
        source: 'flowforger',
      });
    }
  }

  return diagnostics;
}

/**
 * Check for variable initialization inside control structures.
 * In Logic Apps, InitializeVariable can only be at the root level.
 */
function checkNestedVariableInitialization(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  function isControlStructure(node: ts.Node): boolean {
    return (
      ts.isIfStatement(node) ||
      ts.isForStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node) ||
      ts.isSwitchStatement(node) ||
      ts.isTryStatement(node)
    );
  }

  function visit(node: ts.Node, insideControlStructure: boolean): void {
    // Check if we're entering a control structure
    if (isControlStructure(node)) {
      insideControlStructure = true;
    }

    // Check for 'let' variable declarations inside control structures
    if (ts.isVariableStatement(node) && insideControlStructure) {
      const declList = node.declarationList;

      // Only check 'let' declarations (not const)
      if (declList.flags & ts.NodeFlags.Let) {
        for (const decl of declList.declarations) {
          if (ts.isIdentifier(decl.name)) {
            const varName = decl.name.text;
            const startPos = sourceFile.getLineAndCharacterOfPosition(decl.getStart(sourceFile));
            const endPos = sourceFile.getLineAndCharacterOfPosition(decl.getEnd());

            diagnostics.push({
              code: DiagnosticCodes.DSL014.code,
              severity: DiagnosticCodes.DSL014.severity,
              message: DiagnosticCodes.DSL014.format!(varName),
              range: { start: startPos, end: endPos },
              source: 'flowforger',
            });
          }
        }
      }
    }

    // Continue traversing
    ts.forEachChild(node, (child) => visit(child, insideControlStructure));
  }

  visit(sourceFile, false);

  return diagnostics;
}

/**
 * Action methods on ctx that produce IR nodes and require 'await'.
 */
const AWAITABLE_ACTION_METHODS = new Set([
  'http',
  'compose',
  'saveFile',
  'expression',
  'response',
  'terminate',
  'delay',
  'delayUntil',
  'callWorkflow',
  'parseJson',
  'join',
  'select',
  'filter',
  'filterArray',
  'createCsvTable',
  'createHtmlTable',
  'appendToStringVariable',
  'connector',
  'connectorWebhook',
]);

/**
 * Check if a call expression is a ctx action call that requires await.
 * Returns a descriptive string (e.g., "ctx.http(...)") if it is, undefined otherwise.
 */
function getCtxActionCallText(call: ts.CallExpression): string | undefined {
  const expr = call.expression;

  // Pattern: ctx.method(...)
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'ctx' &&
    AWAITABLE_ACTION_METHODS.has(expr.name.text)
  ) {
    return `ctx.${expr.name.text}(...)`;
  }

  // Pattern: ctx.connectors.<connector>.<operation>(...) — all dot notation
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isPropertyAccessExpression(expr.expression.expression) &&
    ts.isIdentifier(expr.expression.expression.expression) &&
    expr.expression.expression.expression.text === 'ctx' &&
    expr.expression.expression.name.text === 'connectors'
  ) {
    return `ctx.connectors.${expr.expression.name.text}.${expr.name.text}(...)`;
  }

  // Pattern: ctx.connectors['connector'].<operation>(...) — bracket on connector
  if (
    ts.isPropertyAccessExpression(expr) &&
    ts.isElementAccessExpression(expr.expression) &&
    ts.isPropertyAccessExpression(expr.expression.expression) &&
    ts.isIdentifier(expr.expression.expression.expression) &&
    expr.expression.expression.expression.text === 'ctx' &&
    expr.expression.expression.name.text === 'connectors'
  ) {
    return `ctx.connectors[...].${expr.name.text}(...)`;
  }

  // Pattern: ctx.connectors.<connector>['operation'](...) — bracket on operation
  if (
    ts.isElementAccessExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isPropertyAccessExpression(expr.expression.expression) &&
    ts.isIdentifier(expr.expression.expression.expression) &&
    expr.expression.expression.expression.text === 'ctx' &&
    expr.expression.expression.name.text === 'connectors'
  ) {
    return `ctx.connectors.${expr.expression.name.text}[...](...)`;
  }

  // Pattern: ctx.connectors['connector']['operation'](...) — full bracket
  if (
    ts.isElementAccessExpression(expr) &&
    ts.isElementAccessExpression(expr.expression) &&
    ts.isPropertyAccessExpression(expr.expression.expression) &&
    ts.isIdentifier(expr.expression.expression.expression) &&
    expr.expression.expression.expression.text === 'ctx' &&
    expr.expression.expression.name.text === 'connectors'
  ) {
    return `ctx.connectors[...][...](...)`;
  }

  return undefined;
}

/**
 * For an un-awaited action call that is used as a value inside another expression (an argument,
 * a template literal, an operand): what to write instead, since 'await' is not the fix there.
 * Undefined for a call that stands on its own (a statement, a declared or assigned value).
 */
function actionAsValueHint(call: ts.CallExpression): string | undefined {
  const n = outermostWrapper(call);
  const p = n.parent;
  if (!p || ts.isExpressionStatement(p) || ts.isVariableDeclaration(p)) return undefined;
  if (ts.isBinaryExpression(p) && ASSIGNMENT_OPERATORS.has(p.operatorToken.kind) && p.right === n) return undefined;
  if (ctxMethodName(call) === 'join') {
    return "ctx.join(name, from, joinWith) is the Join action. To join an array inside an expression, call join on the array: arr.join(', ') compiles to join(arr, ', ').";
  }
  return "Run it as its own statement ('await ctx.…(\"Name\", …)') and read its result with ctx.outputs('Name') or ctx.body('Name').";
}

/**
 * Check for action calls missing 'await'.
 * Without await, action calls are silently omitted from the compiled flow.
 */
function checkMissingAwait(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  // Only check inside the @Action method
  const flowClass = findFlowClass(sourceFile);
  if (!flowClass) return diagnostics;

  const actionMethod = findActionMethod(flowClass);
  if (!actionMethod || !actionMethod.body) return diagnostics;

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const callText = getCtxActionCallText(node);
      if (callText && (!node.parent || node.parent.kind !== ts.SyntaxKind.AwaitExpression)) {
        const startPos = sourceFile.getLineAndCharacterOfPosition(
          node.getStart(sourceFile)
        );
        const endPos = sourceFile.getLineAndCharacterOfPosition(node.getEnd());

        diagnostics.push({
          code: DiagnosticCodes.DSL017.code,
          severity: DiagnosticCodes.DSL017.severity,
          message: DiagnosticCodes.DSL017.format!(callText, actionAsValueHint(node)),
          range: { start: startPos, end: endPos },
          source: 'flowforger',
        });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(actionMethod.body);

  return diagnostics;
}

/** ctx reference-read methods whose result cannot be captured in a `const` (use `let`, or reference inline). */
const CTX_REFERENCE_READ_METHODS = new Set([
  'body',
  'outputs',
  'actions',
  'triggerBody',
  'triggerOutputs',
  'variables',
  'item',
  'items',
]);

/**
 * True if `expr` is a call whose callee chain roots at the `ctx` identifier —
 * e.g. `ctx.http(...)` or `ctx.connectors.dataverse.ListRecords(...)`.
 */
function isCtxRootedCall(expr: ts.Expression): boolean {
  if (!ts.isCallExpression(expr)) return false;
  let cur: ts.Expression = expr.expression;
  while (ts.isPropertyAccessExpression(cur) || ts.isElementAccessExpression(cur)) {
    cur = cur.expression;
  }
  return ts.isIdentifier(cur) && cur.text === 'ctx';
}

/** True if `call` is a direct ctx reference read (`ctx.body(...)`, `ctx.variables(...)`, etc.). */
function isCtxReferenceRead(call: ts.CallExpression): boolean {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee)) return false;
  if (!ts.isIdentifier(callee.expression) || callee.expression.text !== 'ctx') return false;
  return CTX_REFERENCE_READ_METHODS.has(callee.name.text);
}

/**
 * Check for return statements (DSL018), unsupported statements (DSL020),
 * const variable declarations (DSL025), and action-result bindings (DSL032)
 * inside the @Action method body.
 */
function checkActionMethodBody(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  const flowClass = findFlowClass(sourceFile);
  if (!flowClass) return diagnostics;

  const actionMethod = findActionMethod(flowClass);
  if (!actionMethod || !actionMethod.body) return diagnostics;

  const unsupportedStatements: Record<number, string> = {
    [ts.SyntaxKind.ThrowStatement]: 'throw',
    [ts.SyntaxKind.TryStatement]: 'try/catch',
    [ts.SyntaxKind.BreakStatement]: 'break',
    [ts.SyntaxKind.ContinueStatement]: 'continue',
  };

  function visit(node: ts.Node): void {
    // DSL018: return statement
    if (ts.isReturnStatement(node)) {
      const startPos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      const endPos = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
      diagnostics.push({
        code: DiagnosticCodes.DSL018.code,
        severity: DiagnosticCodes.DSL018.severity,
        message: DiagnosticCodes.DSL018.format!(),
        range: { start: startPos, end: endPos },
        source: 'flowforger',
      });
    }

    // DSL020: unsupported statements
    const stmtName = unsupportedStatements[node.kind];
    if (stmtName) {
      const startPos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      const endPos = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
      diagnostics.push({
        code: DiagnosticCodes.DSL020.code,
        severity: DiagnosticCodes.DSL020.severity,
        message: DiagnosticCodes.DSL020.format!(stmtName),
        range: { start: startPos, end: endPos },
        source: 'flowforger',
      });
    }

    // DSL032 (action result binding) and DSL025 (const won't generate InitializeVariable)
    if (ts.isVariableStatement(node)) {
      const declList = node.declarationList;
      const isConst = (declList.flags & ts.NodeFlags.Const) !== 0;
      for (const decl of declList.declarations) {
        if (!ts.isIdentifier(decl.name)) continue;
        const init = decl.initializer;
        // No initializer (const x;) is a TS error anyway — skip
        if (!init) continue;

        const varName = decl.name.text;
        const startPos = sourceFile.getLineAndCharacterOfPosition(decl.getStart(sourceFile));
        const endPos = sourceFile.getLineAndCharacterOfPosition(decl.getEnd());

        // DSL032: const/let x = await ctx.<action>(...) — the await IS the action call;
        // the binding is dropped and any use of `x` compiles to a broken '@x' reference.
        // Applies to both const and let (neither can capture an action result).
        if (ts.isAwaitExpression(init) && isCtxRootedCall(init.expression)) {
          diagnostics.push({
            code: DiagnosticCodes.DSL032.code,
            severity: DiagnosticCodes.DSL032.severity,
            message: DiagnosticCodes.DSL032.format!(varName),
            range: { start: startPos, end: endPos },
            source: 'flowforger',
          });
          continue;
        }

        // Remaining checks only concern `const`. A `let` bound to a reference read or a
        // simple value is valid — it becomes an InitializeVariable action.
        if (!isConst) continue;

        // DSL025: const bound to a ctx reference read (ctx.body/outputs/variables/...) —
        // const is not tracked as a variable, so `x` leaks as '@x'. `let` works here.
        if (ts.isCallExpression(init) && isCtxReferenceRead(init)) {
          diagnostics.push({
            code: DiagnosticCodes.DSL025.code,
            severity: DiagnosticCodes.DSL025.severity,
            message: DiagnosticCodes.DSL025.format!(varName),
            range: { start: startPos, end: endPos },
            source: 'flowforger',
          });
          continue;
        }

        // DSL025: const bound to a simple value (literal/object/array/...) that should be a
        // `let` InitializeVariable. Other expressions (helpers, odata builders) are left alone.
        const isSimpleValue =
          ts.isNumericLiteral(init) ||
          ts.isStringLiteral(init) ||
          ts.isNoSubstitutionTemplateLiteral(init) ||
          ts.isArrayLiteralExpression(init) ||
          ts.isObjectLiteralExpression(init) ||
          ts.isTemplateExpression(init) ||
          init.kind === ts.SyntaxKind.TrueKeyword ||
          init.kind === ts.SyntaxKind.FalseKeyword ||
          init.kind === ts.SyntaxKind.NullKeyword ||
          ts.isPrefixUnaryExpression(init); // e.g., -1
        if (!isSimpleValue) continue;

        diagnostics.push({
          code: DiagnosticCodes.DSL025.code,
          severity: DiagnosticCodes.DSL025.severity,
          message: DiagnosticCodes.DSL025.format!(varName),
          range: { start: startPos, end: endPos },
          source: 'flowforger',
        });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(actionMethod.body);
  return diagnostics;
}

/**
 * Check for multiple @Action methods in a single class (DSL019).
 */
function checkMultipleActionMethods(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  const flowClass = findFlowClass(sourceFile);
  if (!flowClass) return diagnostics;

  const actionMethods: ts.MethodDeclaration[] = [];
  for (const member of flowClass.members) {
    if (ts.isMethodDeclaration(member) && hasDecorator(member, 'Action')) {
      actionMethods.push(member);
    }
  }

  if (actionMethods.length > 1) {
    const firstName = actionMethods[0].name && ts.isIdentifier(actionMethods[0].name)
      ? actionMethods[0].name.text
      : 'run';

    // Report on the 2nd and subsequent @Action methods
    for (let i = 1; i < actionMethods.length; i++) {
      const method = actionMethods[i];
      const startPos = sourceFile.getLineAndCharacterOfPosition(method.getStart(sourceFile));
      const endPos = sourceFile.getLineAndCharacterOfPosition(method.getEnd());
      diagnostics.push({
        code: DiagnosticCodes.DSL019.code,
        severity: DiagnosticCodes.DSL019.severity,
        message: DiagnosticCodes.DSL019.format!(firstName),
        range: {
          start: startPos,
          end: { line: startPos.line, character: startPos.character + 20 },
        },
        source: 'flowforger',
      });
    }
  }

  return diagnostics;
}

/**
 * Valid @runAfter status values.
 */
const VALID_RUN_AFTER_STATUSES = new Set(['succeeded', 'failed', 'skipped', 'timedout']);

/**
 * Add the action names the transformer generates for mutations the variable index does not
 * record: `arr.push(v)` → Append_to_arr, `s += v` → Append_s (string) or Increment_s (number),
 * `n -= v` / `n--` → Decrement_n, `n++` → Increment_n. A repeat of the same name gets _2, _3 ….
 * Both candidates are added for `+=` because the type is not known here; the check is only
 * "does this name exist", so being permissive costs nothing.
 */
function addAutoMutationActionNames(sourceFile: ts.SourceFile, declaredActions: Set<string>): void {
  const counts = new Map<string, number>();
  const add = (prefix: string, name: string) => {
    const key = `${prefix}_${name}`.toLowerCase();
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    declaredActions.add(n === 1 ? key : `${key}_${n}`);
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'push' &&
      ts.isIdentifier(node.expression.expression)
    ) {
      add('append_to', node.expression.expression.text);
    } else if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left)) {
      const kind = node.operatorToken.kind;
      if (kind === ts.SyntaxKind.PlusEqualsToken) {
        add('increment', node.left.text);
        add('append', node.left.text);
      } else if (kind === ts.SyntaxKind.MinusEqualsToken) {
        add('decrement', node.left.text);
      }
    } else if ((ts.isPostfixUnaryExpression(node) || ts.isPrefixUnaryExpression(node)) && ts.isIdentifier(node.operand)) {
      if (node.operator === ts.SyntaxKind.PlusPlusToken) add('increment', node.operand.text);
      else if (node.operator === ts.SyntaxKind.MinusMinusToken) add('decrement', node.operand.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
}

/**
 * Check @runAfter annotations for invalid statuses (DSL021) and
 * non-existent action references (DSL022).
 */
function checkRunAfterAnnotations(sourceFile: ts.SourceFile, index: SymbolIndex): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const sourceText = sourceFile.text;

  // Build set of declared action names (case-insensitive)
  const declaredActions = new Set(
    index.actions.map(a => a.name.toLowerCase())
  );

  // Also include auto-generated variable initialization action names.
  // `let x = 0` generates an InitializeVariable action named "Initialize_x" (or a JSDoc @action override).
  for (const variable of index.variables) {
    if (variable.isInitialDeclaration) {
      declaredActions.add(`initialize_${variable.name}`.toLowerCase());
    }
  }

  // Also include auto-generated variable mutation action names.
  // Reassignments like `x = value` generate "Set_x" (or "Increment_x" / "Decrement_x"
  // for self-referencing patterns like `x = x + 1`). Multiple mutations to the same
  // variable get counter suffixes: Set_x, Set_x_2, Set_x_3, etc.
  // We add all possible prefixes since the language service cannot determine the exact
  // mutation type without full compiler analysis.
  const mutationCounters = new Map<string, number>();
  for (const variable of index.variables) {
    if (!variable.isInitialDeclaration) {
      const name = variable.name.toLowerCase();
      const current = mutationCounters.get(name) || 0;
      const next = current + 1;
      mutationCounters.set(name, next);
      const suffix = next === 1 ? '' : `_${next}`;

      declaredActions.add(`set_${name}${suffix}`);
      declaredActions.add(`increment_${name}${suffix}`);
      declaredActions.add(`decrement_${name}${suffix}`);
      declaredActions.add(`append_${name}${suffix}`);
    }
  }

  // `.push()`, `+=`, `-=`, `++` and `--` are not in the variable index but compile to
  // Append_to_x / Append_x / Increment_x / Decrement_x (with _2, _3 … on repeats).
  addAutoMutationActionNames(sourceFile, declaredActions);

  // Also scan ALL JSDoc comments for @action annotations. The action-finder only extracts
  // @action from control structures and ctx.method() calls, but @action can appear on any
  // statement (variable assignments, expression statements, etc.).
  const actionAnnotationPattern = /\/\*\*[\s\S]*?@[Aa]ction\s+([^\s@*]+)[\s\S]*?\*\//g;
  let actionAnnotationMatch;
  while ((actionAnnotationMatch = actionAnnotationPattern.exec(sourceText)) !== null) {
    declaredActions.add(actionAnnotationMatch[1].trim().toLowerCase());
  }

  // Scan for @runAfter in JSDoc comments
  const jsDocPattern = /\/\*\*[\s\S]*?\*\//g;
  let jsDocMatch;

  while ((jsDocMatch = jsDocPattern.exec(sourceText)) !== null) {
    const jsDocText = jsDocMatch[0];
    const jsDocStart = jsDocMatch.index;

    // Parse @runAfter entries within this JSDoc
    // Format: @runAfter ActionName: Status1, Status2
    // or:     @runAfter "ActionName:With:Colons": Status1, Status2
    const runAfterRegex = /@runAfter\s+(?:"([^"]+)"|([^:@\s]+)):\s*([^@*\n]+)/g;
    let raMatch;

    while ((raMatch = runAfterRegex.exec(jsDocText)) !== null) {
      const actionName = (raMatch[1] || raMatch[2]).trim();
      const statusesStr = raMatch[3].trim();
      const statuses = statusesStr.split(',').map(s => s.trim()).filter(s => s.length > 0);

      // DSL022: Check if action exists
      if (actionName !== 'trigger' && actionName !== 'first' &&
          !declaredActions.has(actionName.toLowerCase())) {
        const absOffset = jsDocStart + raMatch.index + raMatch[0].indexOf(actionName);
        const startPos = sourceFile.getLineAndCharacterOfPosition(absOffset);
        const endPos = sourceFile.getLineAndCharacterOfPosition(absOffset + actionName.length);
        diagnostics.push({
          code: DiagnosticCodes.DSL022.code,
          severity: DiagnosticCodes.DSL022.severity,
          message: DiagnosticCodes.DSL022.format!(actionName),
          range: { start: startPos, end: endPos },
          source: 'flowforger',
        });
      }

      // DSL021: Check status values
      for (const status of statuses) {
        if (!VALID_RUN_AFTER_STATUSES.has(status.toLowerCase())) {
          const statusOffset = jsDocStart + raMatch.index +
            raMatch[0].indexOf(status, raMatch[0].indexOf(':'));
          const startPos = sourceFile.getLineAndCharacterOfPosition(statusOffset);
          const endPos = sourceFile.getLineAndCharacterOfPosition(statusOffset + status.length);
          diagnostics.push({
            code: DiagnosticCodes.DSL021.code,
            severity: DiagnosticCodes.DSL021.severity,
            message: DiagnosticCodes.DSL021.format!(status),
            range: { start: startPos, end: endPos },
            source: 'flowforger',
          });
        }
      }
    }
  }

  return diagnostics;
}

/** The text of a JSDoc comment, as the transformer reads a description from one. */
function jsDocCommentText(comment: string): string {
  return comment
    .replace(/^\/\*\*\s*/, '')
    .replace(/\s*\*\/\s*$/, '')
    .split('\n')
    .map((line) => line.replace(/^\s*\*? ?/, ''))
    .join('\n')
    .trim();
}

/**
 * DSL055: a flow description over 1024 characters. It deploys, but the designer then refuses to
 * save the flow ("WorkflowDescriptionTooLong"). The description is found the way the transformer
 * finds it: `description` in @Flow({ ... }), else the JSDoc above the class, else the file's
 * first JSDoc comment.
 */
function checkFlowDescriptionLength(sourceFile: ts.SourceFile): Diagnostic[] {
  const flowClass = findFlowClass(sourceFile);
  if (!flowClass) return [];

  let found: { text: string; start: number; end: number } | undefined;
  for (const decorator of flowClass.modifiers ?? []) {
    if (found || !ts.isDecorator(decorator) || !ts.isCallExpression(decorator.expression)) continue;
    const callee = decorator.expression.expression;
    const arg = decorator.expression.arguments[0];
    if (!ts.isIdentifier(callee) || callee.text !== 'Flow' || !arg || !ts.isObjectLiteralExpression(arg)) continue;
    for (const prop of arg.properties) {
      if (ts.isPropertyAssignment(prop) && ts.isIdentifier(prop.name) && prop.name.text === 'description' &&
          ts.isStringLiteral(prop.initializer) && prop.initializer.text) {
        found = { text: prop.initializer.text, start: prop.initializer.getStart(sourceFile), end: prop.initializer.getEnd() };
        break;
      }
    }
  }
  if (!found) {
    const jsDoc = (flowClass as ts.ClassDeclaration & { jsDoc?: ts.Node[] }).jsDoc?.[0];
    const text = jsDoc ? jsDocCommentText(jsDoc.getText(sourceFile)) : '';
    if (jsDoc && text) found = { text, start: jsDoc.getStart(sourceFile), end: jsDoc.getStart(sourceFile) + 3 };
  }
  if (!found) {
    const first = sourceFile.statements[0];
    const ranges = first ? ts.getLeadingCommentRanges(sourceFile.text, first.getFullStart()) ?? [] : [];
    const range = ranges.find((r) => sourceFile.text.startsWith('/**', r.pos));
    const text = range ? jsDocCommentText(sourceFile.text.slice(range.pos, range.end)) : '';
    if (range && text) found = { text, start: range.pos, end: range.pos + 3 };
  }
  if (!found || found.text.length <= MAX_FLOW_DESCRIPTION_LENGTH) return [];

  return [{
    code: DiagnosticCodes.DSL055.code,
    severity: DiagnosticCodes.DSL055.severity,
    message: DiagnosticCodes.DSL055.format(flowDescriptionTooLongMessage(found.text.length)),
    range: {
      start: sourceFile.getLineAndCharacterOfPosition(found.start),
      end: sourceFile.getLineAndCharacterOfPosition(found.end),
    },
    source: 'flowforger',
  }];
}

/**
 * Check for empty @Flow name (DSL023).
 */
function checkFlowName(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  const flowClass = findFlowClass(sourceFile);
  if (!flowClass) return diagnostics;

  // Find the @Flow decorator
  for (const decorator of (flowClass.modifiers ?? [])) {
    if (!ts.isDecorator(decorator)) continue;
    const expr = decorator.expression;
    if (!ts.isCallExpression(expr)) continue;
    const callee = expr.expression;
    if (!ts.isIdentifier(callee) || callee.text !== 'Flow') continue;

    const args = expr.arguments;
    if (args.length === 0) {
      // @Flow() with no arguments — class name is used as fallback, but worth flagging
      break;
    }

    const firstArg = args[0];

    // @Flow('') — empty string
    if (ts.isStringLiteral(firstArg) && firstArg.text.trim() === '') {
      const startPos = sourceFile.getLineAndCharacterOfPosition(firstArg.getStart(sourceFile));
      const endPos = sourceFile.getLineAndCharacterOfPosition(firstArg.getEnd());
      diagnostics.push({
        code: DiagnosticCodes.DSL023.code,
        severity: DiagnosticCodes.DSL023.severity,
        message: DiagnosticCodes.DSL023.format!(),
        range: { start: startPos, end: endPos },
        source: 'flowforger',
      });
    }

    // @Flow({ name: '' }) — empty string in object literal
    if (ts.isObjectLiteralExpression(firstArg)) {
      for (const prop of firstArg.properties) {
        if (ts.isPropertyAssignment(prop) &&
            ts.isIdentifier(prop.name) &&
            prop.name.text === 'name' &&
            ts.isStringLiteral(prop.initializer) &&
            prop.initializer.text.trim() === '') {
          const startPos = sourceFile.getLineAndCharacterOfPosition(prop.initializer.getStart(sourceFile));
          const endPos = sourceFile.getLineAndCharacterOfPosition(prop.initializer.getEnd());
          diagnostics.push({
            code: DiagnosticCodes.DSL023.code,
            severity: DiagnosticCodes.DSL023.severity,
            message: DiagnosticCodes.DSL023.format!(),
            range: { start: startPos, end: endPos },
            source: 'flowforger',
          });
        }
      }
    }

    break; // Only check first @Flow decorator
  }

  return diagnostics;
}

/**
 * Valid @type values for JSDoc annotations.
 */
const VALID_JSDOC_TYPES = new Set(['scope', 'if', 'foreach', 'switch', 'until', 'dountil', 'case']);

/**
 * JSDoc annotations that expect JSON values.
 */
const JSON_JSDOC_ANNOTATIONS = ['metadata', 'retryPolicy', 'trackedProperties', 'runtimeConfig'];

/**
 * Check @type values (DSL024) and JSON annotation syntax (DSL027) in JSDoc comments.
 */
function checkJSDocAnnotations(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const sourceText = sourceFile.text;

  const jsDocPattern = /\/\*\*[\s\S]*?\*\//g;
  let jsDocMatch;

  while ((jsDocMatch = jsDocPattern.exec(sourceText)) !== null) {
    const jsDocText = jsDocMatch[0];
    const jsDocStart = jsDocMatch.index;

    // DSL024: Check @type values
    const typeMatch = jsDocText.match(/@type\s+([^\s@*]+)/);
    if (typeMatch) {
      const typeValue = typeMatch[1].trim();
      if (!VALID_JSDOC_TYPES.has(typeValue)) {
        const absOffset = jsDocStart + typeMatch.index! + typeMatch[0].indexOf(typeValue);
        const startPos = sourceFile.getLineAndCharacterOfPosition(absOffset);
        const endPos = sourceFile.getLineAndCharacterOfPosition(absOffset + typeValue.length);
        diagnostics.push({
          code: DiagnosticCodes.DSL024.code,
          severity: DiagnosticCodes.DSL024.severity,
          message: DiagnosticCodes.DSL024.format!(typeValue),
          range: { start: startPos, end: endPos },
          source: 'flowforger',
        });
      }
    }

    // DSL027: Check JSON annotations
    for (const annotation of JSON_JSDOC_ANNOTATIONS) {
      const annotationRegex = new RegExp(`@${annotation}\\s+(\\{[\\s\\S]*?\\})(?=\\s*(?:@|\\*\\/|\\*\\s*@))`, 'g');
      let annMatch;

      while ((annMatch = annotationRegex.exec(jsDocText)) !== null) {
        const jsonStr = annMatch[1];
        const absOffset = jsDocStart + annMatch.index;
        const range = {
          start: sourceFile.getLineAndCharacterOfPosition(absOffset),
          end: sourceFile.getLineAndCharacterOfPosition(absOffset + annMatch[0].length),
        };
        let parsed: unknown;
        try {
          parsed = JSON.parse(jsonStr);
        } catch {
          diagnostics.push({
            code: DiagnosticCodes.DSL027.code,
            severity: DiagnosticCodes.DSL027.severity,
            message: DiagnosticCodes.DSL027.format!(annotation),
            range,
            source: 'flowforger',
          });
          continue;
        }
        // DSL043: the JSON parsed — check the values against Power Automate's limits
        for (const detail of annotationValueProblems(annotation, parsed)) {
          diagnostics.push({
            code: DiagnosticCodes.DSL043.code,
            severity: DiagnosticCodes.DSL043.severity,
            message: DiagnosticCodes.DSL043.format!(annotation, detail),
            range,
            source: 'flowforger',
          });
        }
      }
    }

    // DSL043: @limit on a loop — `@limit 100` or `@limit {"count":100,"timeout":"PT1H"}`
    const limitMatch = jsDocText.match(/@limit\s+(\{[^}]*\}|\d+)/);
    if (limitMatch) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(limitMatch[1]);
      } catch {
        parsed = undefined; // malformed JSON is not this rule's concern
      }
      if (parsed !== undefined) {
        const absOffset = jsDocStart + limitMatch.index!;
        const range = {
          start: sourceFile.getLineAndCharacterOfPosition(absOffset),
          end: sourceFile.getLineAndCharacterOfPosition(absOffset + limitMatch[0].length),
        };
        for (const detail of annotationValueProblems('limit', parsed)) {
          diagnostics.push({
            code: DiagnosticCodes.DSL043.code,
            // A warning: the cloud saves an Until whose count or timeout is out of range
            // (conformance/save-rules/structure.mjs).
            severity: 'warning',
            message: DiagnosticCodes.DSL043.format!('limit', detail),
            range,
            source: 'flowforger',
          });
        }
      }
    }
  }

  return diagnostics;
}

/** Power Automate definition limits (learn.microsoft.com/power-automate/limits-and-config). */
const PA_LIMITS = {
  nameLength: 80,
  actionsPerFlow: 500,
  switchCases: 25,
  variablesPerFlow: 250,
  foreachConcurrency: { min: 1, max: 50 },
  untilCount: { min: 1, max: 5000 },
  retryCount: { min: 1, max: 90 },
  retryIntervalMs: { min: 5_000, max: 86_400_000 }, // PT5S .. P1D
  // A 500-day period at most, measured in conformance/save-rules/structure.mjs.
  recurrenceIntervalMax: { year: 1, month: 16, week: 71, day: 500, hour: 12_000, minute: 720_000, second: 43_200_000 } as Record<string, number>,
  /** A scheduled recurrence must next run within this many months. */
  recurrenceScheduleStartMonths: 18,
  /** A recurrence may start at most this many years ahead. */
  recurrenceStartYears: 49,
};

/** Parse an ISO 8601 duration (P[nW][nD][T[nH][nM][nS]]) to milliseconds; undefined if malformed. */
function isoDurationMs(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const m = value.match(/^P(?:(\d+(?:\.\d+)?)W)?(?:(\d+(?:\.\d+)?)D)?(?:T(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i);
  if (!m) return undefined;
  const [, w, d, h, min, s] = m;
  if (!w && !d && !h && !min && !s) return undefined;
  return (Number(w || 0) * 7 + Number(d || 0)) * 86_400_000 + Number(h || 0) * 3_600_000 + Number(min || 0) * 60_000 + Number(s || 0) * 1000;
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

/** Marks an object-literal property whose value is not a plain literal (an expression, a call). */
const NON_LITERAL = Symbol('non-literal');

/**
 * The plain JSON value of a literal expression: strings, numbers (incl. negative), booleans,
 * null and nested object literals. Anything else is NON_LITERAL; inside an object such a
 * property is left out and its key recorded, so callers can tell "absent" from "dynamic".
 */
function literalValue(expr: ts.Expression): unknown {
  if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return expr.text;
  if (ts.isNumericLiteral(expr)) return Number(expr.text);
  if (ts.isPrefixUnaryExpression(expr) && expr.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(expr.operand)) {
    return -Number(expr.operand.text);
  }
  if (expr.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (expr.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (expr.kind === ts.SyntaxKind.NullKeyword) return null;
  if (ts.isObjectLiteralExpression(expr)) return literalObject(expr).value;
  return NON_LITERAL;
}

function literalObject(obj: ts.ObjectLiteralExpression): { value: Record<string, unknown>; dynamic: Set<string> } {
  const value: Record<string, unknown> = {};
  const dynamic = new Set<string>();
  for (const p of obj.properties) {
    if (!ts.isPropertyAssignment(p)) continue;
    const key = ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : undefined;
    if (key === undefined) continue;
    const v = literalValue(p.initializer);
    if (v === NON_LITERAL) dynamic.add(key);
    else value[key] = v;
  }
  return { value, dynamic };
}

/**
 * DSL043 for a `retryPolicy` written inline in `ctx.http('X', { ..., retryPolicy: {...} })`
 * inputs — the same value checks as the @retryPolicy JSDoc annotation (type, count, and ISO 8601
 * intervals from PT5S to P1D; a number of milliseconds is not accepted by the cloud). Only literal
 * values are checked: a dynamic `type` skips the policy, a dynamic count/interval skips that key.
 */
function checkHttpRetryPolicyInputs(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'ctx' &&
      node.expression.name.text === 'http' &&
      node.arguments.length >= 2 &&
      ts.isObjectLiteralExpression(node.arguments[1])
    ) {
      const prop = node.arguments[1].properties.find(
        (p): p is ts.PropertyAssignment =>
          ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === 'retryPolicy',
      );
      if (prop && ts.isObjectLiteralExpression(prop.initializer)) {
        const { value, dynamic } = literalObject(prop.initializer);
        if (!dynamic.has('type')) {
          const range = getNodeRange(sourceFile, prop);
          for (const detail of annotationValueProblems('retryPolicy', value)) {
            diagnostics.push({
              code: DiagnosticCodes.DSL043.code,
              severity: DiagnosticCodes.DSL043.severity,
              message: `Invalid retryPolicy in ctx.http inputs: ${detail}`,
              range,
              source: 'flowforger',
            });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return diagnostics;
}

/** The name of an object-literal property written as an identifier or a string literal. */
function literalPropertyName(prop: ts.ObjectLiteralElementLike): string | undefined {
  if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) return undefined;
  const name = prop.name;
  return ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name) ? name.text : undefined;
}

/**
 * The parameter keys one property of a connector call's params object compiles to. A nested
 * object literal is flattened to `parent/child` keys, as the transformer's flattenParams does
 * (a key that already has a "/" or starts with "__" keeps its value as is).
 */
function connectorParameterKeys(prop: ts.ObjectLiteralElementLike, prefix = ''): string[] {
  const name = literalPropertyName(prop);
  if (name === undefined) return [];
  const key = prefix ? `${prefix}/${name}` : name;
  if (
    ts.isPropertyAssignment(prop) &&
    ts.isObjectLiteralExpression(prop.initializer) &&
    !name.includes('/') &&
    !name.startsWith('__')
  ) {
    const nested = prop.initializer.properties.flatMap((p) => connectorParameterKeys(p, key));
    // An empty object, or one with only spreads/computed names, stays a value of its own key.
    return nested.length > 0 ? nested : [key];
  }
  return [key];
}

/** `ctx.connectors.<connector>.<Operation>` (dot or bracket notation with string literals). */
function connectorCallTarget(callee: ts.Expression): { connector: string; operation: string } | undefined {
  const memberName = (e: ts.Expression): string | undefined =>
    ts.isPropertyAccessExpression(e) ? e.name.text
    : ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression) ? e.argumentExpression.text
    : undefined;
  const parent = (e: ts.Expression): ts.Expression | undefined =>
    ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) ? e.expression : undefined;

  const operation = memberName(callee);
  const connectorAccess = parent(callee);
  const connector = connectorAccess && memberName(connectorAccess);
  const connectorsAccess = connectorAccess && parent(connectorAccess);
  if (!operation || !connector || !connectorsAccess) return undefined;
  if (!ts.isPropertyAccessExpression(connectorsAccess) || connectorsAccess.name.text !== 'connectors') return undefined;
  if (!ts.isIdentifier(connectorsAccess.expression) || connectorsAccess.expression.text !== 'ctx') return undefined;
  return { connector, operation };
}

/**
 * DSL052: a parameter in `ctx.connectors.<connector>.<Operation>('Name', { ... })` that the cloud
 * operation does not define. Power Automate refuses such a flow on save
 * (WorkflowOperationParametersExtraParameter), so a flow must not pass one. Only operations with
 * a known parameter list are checked (@flowforger/connectors-shared, cloud-operations.ts), and
 * only properties written literally: a spread or a computed name is left to the IR check
 * (CONNECTOR_PARAM_UNDEFINED), which `flowforger validate` runs on a clean DSL pass.
 */
function checkConnectorParameters(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.arguments.length >= 2 && ts.isObjectLiteralExpression(node.arguments[1])) {
      const target = connectorCallTarget(node.expression);
      if (target) {
        for (const prop of node.arguments[1].properties) {
          const checked = findUndefinedCloudParameters(target.connector, target.operation, connectorParameterKeys(prop));
          // One diagnostic per property: a nested object's keys all fail under the same name.
          const first = checked?.undefined[0];
          if (!checked || !first) continue;
          diagnostics.push({
            code: DiagnosticCodes.DSL052.code,
            severity: DiagnosticCodes.DSL052.severity,
            message: DiagnosticCodes.DSL052.format!(undefinedCloudParameterMessage(checked.operation, first)),
            range: getNodeRange(sourceFile, prop.name ?? prop),
            source: 'flowforger',
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return diagnostics;
}

/**
 * Value checks for parsed JSDoc annotations (DSL043): @runtimeConfig concurrency, @retryPolicy
 * type/count/interval, @limit count/timeout. Returns one human-readable problem per finding.
 */
function annotationValueProblems(annotation: string, value: unknown): string[] {
  const problems: string[] = [];
  const obj = value && typeof value === 'object' ? (value as Record<string, any>) : undefined;
  if (annotation === 'runtimeConfig') {
    const reps = obj?.concurrency?.repetitions;
    if (reps !== undefined && (!isInt(reps) || reps < PA_LIMITS.foreachConcurrency.min || reps > PA_LIMITS.foreachConcurrency.max)) {
      problems.push(`concurrency.repetitions is ${JSON.stringify(reps)}; allowed range is ${PA_LIMITS.foreachConcurrency.min}-${PA_LIMITS.foreachConcurrency.max}.`);
    }
    const runs = obj?.concurrency?.runs;
    if (runs !== undefined && (!isInt(runs) || runs < 1 || runs > 100)) {
      problems.push(`concurrency.runs is ${JSON.stringify(runs)}; allowed range is 1-100.`);
    }
  } else if (annotation === 'retryPolicy') {
    if (!obj) return ['retryPolicy must be a JSON object.'];
    const type = typeof obj.type === 'string' ? obj.type.toLowerCase() : undefined;
    if (type === undefined || !['none', 'fixed', 'exponential'].includes(type)) {
      problems.push(`type is ${JSON.stringify(obj.type)}; allowed values are none, fixed and exponential.`);
    }
    if (type !== 'none') {
      if (obj.count !== undefined && (!isInt(obj.count) || obj.count < PA_LIMITS.retryCount.min || obj.count > PA_LIMITS.retryCount.max)) {
        problems.push(`count is ${JSON.stringify(obj.count)}; allowed range is ${PA_LIMITS.retryCount.min}-${PA_LIMITS.retryCount.max}.`);
      }
      for (const key of ['interval', 'minimumInterval', 'maximumInterval']) {
        if (obj[key] === undefined) continue;
        const ms = isoDurationMs(obj[key]);
        if (ms === undefined) problems.push(`${key} is ${JSON.stringify(obj[key])}, which is not an ISO 8601 duration (e.g. "PT20S").`);
        else if (ms < PA_LIMITS.retryIntervalMs.min || ms > PA_LIMITS.retryIntervalMs.max) problems.push(`${key} is "${obj[key]}"; allowed range is PT5S to P1D.`);
      }
    }
  } else if (annotation === 'limit') {
    const count = isInt(value) ? value : obj?.count;
    if (count !== undefined && (!isInt(count) || count < PA_LIMITS.untilCount.min || count > PA_LIMITS.untilCount.max)) {
      problems.push(`count is ${JSON.stringify(count)}; allowed range is ${PA_LIMITS.untilCount.min}-${PA_LIMITS.untilCount.max}.`);
    }
    if (obj?.timeout !== undefined && isoDurationMs(obj.timeout) === undefined) {
      problems.push(`timeout is ${JSON.stringify(obj.timeout)}, which is not an ISO 8601 duration (e.g. "PT1H").`);
    }
  }
  return problems;
}

/**
 * Definition limits that are visible in the source (DSL039-DSL042): action name length, number
 * of actions, cases per switch, number of variables.
 */
function checkLimits(sourceFile: ts.SourceFile, index: SymbolIndex): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const flowClass = findFlowClass(sourceFile);
  const flowRange = flowClass?.name ? getNodeRange(sourceFile, flowClass.name) : { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };

  for (const action of index.actions) {
    if (action.name.length > PA_LIMITS.nameLength) {
      diagnostics.push({
        code: DiagnosticCodes.DSL039.code,
        severity: DiagnosticCodes.DSL039.severity,
        message: DiagnosticCodes.DSL039.format!(action.name, String(action.name.length)),
        range: action.nameRange,
        source: 'flowforger',
      });
    }
  }

  if (index.actions.length > PA_LIMITS.actionsPerFlow) {
    diagnostics.push({
      code: DiagnosticCodes.DSL040.code,
      severity: DiagnosticCodes.DSL040.severity,
      message: DiagnosticCodes.DSL040.format!(String(index.actions.length)),
      range: flowRange,
      source: 'flowforger',
    });
  }

  const variableCount = index.variables.filter((v) => v.isInitialDeclaration).length;
  if (variableCount > PA_LIMITS.variablesPerFlow) {
    diagnostics.push({
      code: DiagnosticCodes.DSL042.code,
      severity: DiagnosticCodes.DSL042.severity,
      message: DiagnosticCodes.DSL042.format!(String(variableCount)),
      range: flowRange,
      source: 'flowforger',
    });
  }

  function visit(node: ts.Node): void {
    if (ts.isSwitchStatement(node)) {
      const cases = node.caseBlock.clauses.filter((c) => ts.isCaseClause(c)).length;
      if (cases > PA_LIMITS.switchCases) {
        diagnostics.push({
          code: DiagnosticCodes.DSL041.code,
          severity: DiagnosticCodes.DSL041.severity,
          message: DiagnosticCodes.DSL041.format!(String(cases)),
          range: getNodeRange(sourceFile, node.expression),
          source: 'flowforger',
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);

  return diagnostics;
}

/** The object-literal argument of a decorator on a class member, if any. */
function decoratorObjectArgument(member: ts.Node, decoratorName: string): ts.ObjectLiteralExpression | undefined {
  const decorators = ts.canHaveDecorators(member) ? ts.getDecorators(member) : undefined;
  for (const d of decorators || []) {
    if (!ts.isCallExpression(d.expression)) continue;
    const callee = d.expression.expression;
    if (!ts.isIdentifier(callee) || callee.text !== decoratorName) continue;
    const arg = d.expression.arguments[0];
    return arg && ts.isObjectLiteralExpression(arg) ? arg : undefined;
  }
  return undefined;
}

function literalProperty(obj: ts.ObjectLiteralExpression | undefined, name: string): ts.Expression | undefined {
  if (!obj) return undefined;
  for (const p of obj.properties) {
    if (ts.isPropertyAssignment(p) && (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name)) && p.name.text === name) {
      return p.initializer;
    }
  }
  return undefined;
}

/**
 * Response kind vs trigger (DSL044) and @RecurrenceTrigger option ranges (DSL045, DSL046).
 * Only literal values are checked; anything computed is left alone.
 */
function checkTriggerOptions(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const flowClass = findFlowClass(sourceFile);
  if (!flowClass) return diagnostics;

  let triggerName: string | undefined;
  let triggerOptions: ts.ObjectLiteralExpression | undefined;
  for (const member of flowClass.members) {
    if (!ts.isMethodDeclaration(member)) continue;
    for (const name of ['HttpTrigger', 'ManualTrigger', 'RecurrenceTrigger', 'ConnectorTrigger']) {
      if (hasDecorator(member, name)) {
        triggerName = name;
        triggerOptions = decoratorObjectArgument(member, name);
      }
    }
  }
  if (!triggerName) return diagnostics;

  // DSL044 — ctx.response(name, status, body, headers, schema, kind)
  const triggerKindLit = literalProperty(triggerOptions, 'triggerKind');
  const triggerKind = triggerKindLit && ts.isStringLiteralLike(triggerKindLit) ? triggerKindLit.text : undefined;
  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'ctx' &&
      node.expression.name.text === 'response'
    ) {
      const kindArg = node.arguments[5];
      const kind = kindArg && ts.isStringLiteralLike(kindArg) ? kindArg.text : undefined;
      let expected: string | undefined;
      let ok = true;
      if (kind === 'PowerApp') {
        expected = '@ManualTrigger (Power Apps / button / child-flow trigger)';
        ok = triggerName === 'ManualTrigger';
      } else if (kind === 'VirtualAgent') {
        expected = "@HttpTrigger({ triggerKind: 'VirtualAgent' })";
        ok = triggerName === 'HttpTrigger' && triggerKind === 'VirtualAgent';
      }
      if (expected && !ok) {
        const actual = `@${triggerName}` + (triggerKind ? `({ triggerKind: '${triggerKind}' })` : '');
        diagnostics.push({
          code: DiagnosticCodes.DSL044.code,
          severity: DiagnosticCodes.DSL044.severity,
          message: DiagnosticCodes.DSL044.format!(kind!, expected, actual),
          range: getNodeRange(sourceFile, kindArg!),
          source: 'flowforger',
        });
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(flowClass);

  // DSL045 / DSL046 — @RecurrenceTrigger({ frequency, interval, schedule })
  if (triggerName === 'RecurrenceTrigger' && triggerOptions) {
    const push = (code: 'DSL045' | 'DSL046', node: ts.Node, detail: string) =>
      diagnostics.push({
        code: DiagnosticCodes[code].code,
        severity: DiagnosticCodes[code].severity,
        message: DiagnosticCodes[code].format!(detail),
        range: getNodeRange(sourceFile, node),
        source: 'flowforger',
      });
    const freqLit = literalProperty(triggerOptions, 'frequency');
    const freq = freqLit && ts.isStringLiteralLike(freqLit) ? freqLit.text : undefined;
    const freqLower = freq?.toLowerCase();
    if (freqLit && freq !== undefined && !['second', 'minute', 'hour', 'day', 'week', 'month', 'year'].includes(freqLower!)) {
      push('DSL045', freqLit, `frequency '${freq}' is not one of Second, Minute, Hour, Day, Week, Month, Year.`);
    }
    const intervalLit = literalProperty(triggerOptions, 'interval');
    if (intervalLit) {
      const text = intervalLit.getText(sourceFile);
      const n = ts.isNumericLiteral(intervalLit) ? Number(intervalLit.text) : ts.isPrefixUnaryExpression(intervalLit) ? Number(text) : undefined;
      const max = freqLower ? PA_LIMITS.recurrenceIntervalMax[freqLower] : undefined;
      if (n !== undefined && (!Number.isInteger(n) || n < 1 || (max !== undefined && n > max))) {
        push('DSL045', intervalLit, `interval ${text} must be an integer from 1 to ${max ?? '…'} for frequency '${freq ?? '?'}' (the period can be at most 500 days).`);
      }
    }
    const startTimeLit = literalProperty(triggerOptions, 'startTime');
    if (startTimeLit && ts.isStringLiteralLike(startTimeLit)) {
      const latest = new Date();
      latest.setUTCFullYear(latest.getUTCFullYear() + PA_LIMITS.recurrenceStartYears);
      if (Date.parse(startTimeLit.text) > latest.getTime()) {
        push('DSL045', startTimeLit, `startTime ${startTimeLit.text} is more than ${PA_LIMITS.recurrenceStartYears} years ahead.`);
      }
    }
    const scheduleLit = literalProperty(triggerOptions, 'schedule');
    if (scheduleLit && ts.isObjectLiteralExpression(scheduleLit) && freqLower) {
      // Measured in conformance/save-rules/structure.mjs: each of these fails the save.
      const has = (k: string) => literalProperty(scheduleLit, k);
      if (freqLower !== 'day' && freqLower !== 'week' && freqLower !== 'month') {
        if (scheduleLit.properties.length > 0) push('DSL046', scheduleLit, `a schedule needs frequency Day, Week or Month (this trigger uses '${freq}').`);
      } else {
        const weekDays = has('weekDays');
        if (weekDays && freqLower !== 'week') push('DSL046', weekDays, `weekDays needs frequency Week (this trigger uses '${freq}').`);
        const monthDays = has('monthDays');
        if (monthDays && freqLower !== 'month') push('DSL046', monthDays, `monthDays needs frequency Month (this trigger uses '${freq}').`);
      }
      const startLit = literalProperty(triggerOptions, 'startTime');
      const startText = startLit && ts.isStringLiteralLike(startLit) ? startLit.text : undefined;
      const start = startText !== undefined ? Date.parse(startText) : NaN;
      const limit = new Date();
      limit.setUTCMonth(limit.getUTCMonth() + PA_LIMITS.recurrenceScheduleStartMonths);
      if (startLit && !Number.isNaN(start) && start > limit.getTime()) {
        push('DSL045', startLit, `a schedule must next run within ${PA_LIMITS.recurrenceScheduleStartMonths} months, and this one starts ${startText}.`);
      }
    }
  }

  return diagnostics;
}

/**
 * Build set of all known ctx method names for DSL026.
 * Combines methods from flow-context-methods.ts, expression-transformer cases,
 * and action methods.
 */
const KNOWN_CTX_METHODS = new Set([
  // From flowContextMethods (dynamically populated below)
  ...flowContextMethods.map(m => m.name),
  // Action methods (require await)
  ...AWAITABLE_ACTION_METHODS,
  // Expression-transformer explicit cases not in flowContextMethods
  'eval', 'braced', 'atTrue', 'atFalse', 'atNumber', 'null',
  'result', 'parseDateTime', 'bool', 'and', 'or', 'int', 'float',
  'rand', 'coalesce', 'empty', 'contains', 'first', 'last',
  'skip', 'take', 'concat', 'sort',
  'json', 'string', 'base64', 'base64ToString', 'base64ToBinary',
  'binary', 'dataUri', 'dataUriToBinary', 'dataUriToString', 'decodeDataUri',
  'uriComponent', 'uriComponentToString', 'uriComponentToBinary', 'decodeUriComponent',
  'xml',
  'includes',
  // Common Power Automate expression functions (valid passthrough)
  'indexOf', 'lastIndexOf', 'nthIndexOf', 'substring', 'replace',
  'toLower', 'toUpper', 'trim', 'split', 'startsWith', 'endsWith',
  'length', 'equals', 'greater', 'less', 'greaterOrEquals', 'lessOrEquals',
  'not', 'if', 'add', 'sub', 'mul', 'div', 'mod', 'min', 'max',
  'createArray', 'range', 'union', 'intersection',
  'setProperty', 'removeProperty', 'addProperty', 'xpath',
  'decodeBase64', 'encodeUriComponent', 'encodeURIComponent',
  'slice', 'chunk', 'reverse',
  'array', 'decimal', 'isFloat', 'isInt',
  'dateDifference', 'subtractFromTime', 'addToTime',
  'getFutureTime', 'getPastTime',
  'ticks', 'dayOfMonth', 'dayOfWeek', 'dayOfYear',
  'startOfDay', 'startOfHour', 'startOfMonth',
  'convertFromUtc', 'convertToUtc', 'convertTimeZone',
  'uriHost', 'uriPath', 'uriPathAndQuery', 'uriPort', 'uriQuery', 'uriScheme',
  'formDataValue', 'formDataMultiValues', 'multipartBody',
  'triggerFormDataValue', 'triggerFormDataMultiValues', 'triggerMultipartBody',
  'action', 'actionBody', 'iterationIndexes', 'listCallbackUrl',
  // Property-like access (not methods but accessed on ctx)
  'flow', 'connectors',
]);

/**
 * Check for unrecognized ctx method calls (DSL026).
 */
function checkUnknownCtxMethods(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  const flowClass = findFlowClass(sourceFile);
  if (!flowClass) return diagnostics;

  const actionMethod = findActionMethod(flowClass);
  if (!actionMethod || !actionMethod.body) return diagnostics;

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node)) {
      const expr = node.expression;
      // Only check ctx.xxx() direct calls (not ctx.connectors.*.* etc.)
      if (ts.isPropertyAccessExpression(expr) &&
          ts.isIdentifier(expr.expression) &&
          expr.expression.text === 'ctx') {
        const methodName = expr.name.text;
        if (!KNOWN_CTX_METHODS.has(methodName)) {
          const startPos = sourceFile.getLineAndCharacterOfPosition(expr.name.getStart(sourceFile));
          const endPos = sourceFile.getLineAndCharacterOfPosition(expr.name.getEnd());
          diagnostics.push({
            code: DiagnosticCodes.DSL026.code,
            severity: DiagnosticCodes.DSL026.severity,
            message: DiagnosticCodes.DSL026.format!(methodName),
            range: { start: startPos, end: endPos },
            source: 'flowforger',
          });
        }
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(actionMethod.body);
  return diagnostics;
}

/**
 * Check for two array anti-patterns that compile to silently-broken flows:
 *   DSL028: `x = ['...x', value]` — quoted spread; the string is taken literally,
 *           overwriting x with a 2-element array on every iteration.
 *   DSL029: `x = [...x, value]` / `x = x.concat(value)` — generates SetVariable
 *           rather than AppendToArrayVariable; idiomatic fix is `x.push(value)`.
 */
function checkArrayAntiPatterns(
  sourceFile: ts.SourceFile,
  index: SymbolIndex,
  opts: DiagnosticsOptions
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  // Only run inside the @Action method body — matches scope of other flow-only checks
  // and prevents false positives on UI-label arrays like `let labels = ['...loading']`
  // that might appear outside flow code.
  const flowClass = findFlowClass(sourceFile);
  if (!flowClass) return diagnostics;
  const actionMethod = findActionMethod(flowClass);
  if (!actionMethod || !actionMethod.body) return diagnostics;

  // Case-insensitive lookup of declared DSL variable names (matches the rest of this file).
  const declaredVars = new Set(
    index.variables
      .filter((v) => v.isInitialDeclaration)
      .map((v) => v.name.toLowerCase())
  );

  function visit(node: ts.Node): void {
    // DSL028: string literal of the form "...ident" inside an array literal.
    // The regex itself (exact "..." + identifier, nothing else) is tight enough
    // to avoid firing on strings like "...loading" or "...foo bar".
    if (opts.checkQuotedSpread && ts.isArrayLiteralExpression(node)) {
      for (const elem of node.elements) {
        if (!ts.isStringLiteral(elem) && !ts.isNoSubstitutionTemplateLiteral(elem)) continue;
        const text = elem.text;
        const m = /^\.\.\.([a-zA-Z_$][\w$]*)$/.exec(text);
        if (!m) continue;
        const ident = m[1];

        const startPos = sourceFile.getLineAndCharacterOfPosition(elem.getStart(sourceFile));
        const endPos = sourceFile.getLineAndCharacterOfPosition(elem.getEnd());
        diagnostics.push({
          code: DiagnosticCodes.DSL028.code,
          severity: DiagnosticCodes.DSL028.severity,
          message: DiagnosticCodes.DSL028.format!(ident),
          range: { start: startPos, end: endPos },
          source: 'flowforger',
        });
      }
    }

    // DSL029: assignment `x = <expr>` where <expr> references x itself, and x
    // is a known DSL variable. Matches: [...x, v], [v, ...x], x.concat(v).
    if (
      opts.checkSelfRefArrayReassign &&
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      const lhsName = node.left.text;
      if (declaredVars.has(lhsName.toLowerCase()) && referencesIdentifier(node.right, lhsName)) {
        const startPos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        const endPos = sourceFile.getLineAndCharacterOfPosition(node.getEnd());
        diagnostics.push({
          code: DiagnosticCodes.DSL029.code,
          severity: DiagnosticCodes.DSL029.severity,
          message: DiagnosticCodes.DSL029.format!(lhsName),
          range: { start: startPos, end: endPos },
          source: 'flowforger',
        });
      }
    }

    ts.forEachChild(node, visit);
  }

  visit(actionMethod.body);
  return diagnostics;
}

/**
 * True if `expr` is one of the self-referential shapes we warn about:
 *   [...name, ...], [..., ...name], name.concat(...)
 */
function referencesIdentifier(expr: ts.Expression, name: string): boolean {
  // [...name, ...]  or  [..., ...name]
  if (ts.isArrayLiteralExpression(expr)) {
    return expr.elements.some(
      (e) =>
        ts.isSpreadElement(e) &&
        ts.isIdentifier(e.expression) &&
        e.expression.text === name
    );
  }
  // name.concat(...)
  if (
    ts.isCallExpression(expr) &&
    ts.isPropertyAccessExpression(expr.expression) &&
    ts.isIdentifier(expr.expression.expression) &&
    expr.expression.expression.text === name &&
    expr.expression.name.text === 'concat'
  ) {
    return true;
  }
  return false;
}

/**
 * Quick check if code has any structural issues (for fast feedback).
 */
export function hasStructuralIssues(code: string): boolean {
  const index = buildSymbolIndex(code);

  // Check if there's a class but missing required elements
  if (code.includes('class ')) {
    if (!index.flow.exists) return true;
    if (!index.flow.hasTrigger) return true;
    if (!index.flow.hasAction) return true;
  }

  return false;
}

/**
 * Get diagnostic count by severity.
 */
export function getDiagnosticCounts(
  diagnostics: Diagnostic[]
): Record<DiagnosticSeverity, number> {
  const counts: Record<DiagnosticSeverity, number> = {
    error: 0,
    warning: 0,
    info: 0,
    hint: 0,
  };

  for (const d of diagnostics) {
    counts[d.severity]++;
  }

  return counts;
}

/**
 * Check Power Automate expressions inside ctx.eval(`...`) / ctx.eval('...')
 * literals (DSL033 syntax error, DSL034 unknown function).
 *
 * Substitution templates (`...${x}...`) are skipped — their content is
 * dynamic. When the literal contains escape sequences (cooked text differs
 * from raw source text), inner offsets would be misaligned, so findings fall
 * back to squiggling the whole literal.
 */
interface CommentInfo {
  pos: number;
  end: number;
  text: string;
  kind: 'line' | 'block' | 'jsdoc';
}

/**
 * Collect every real comment in the file via the AST's trivia (never regex over the raw text,
 * which would mistake `//` or `@{` inside string/template literals for a comment).
 */
function collectComments(sourceFile: ts.SourceFile): CommentInfo[] {
  const text = sourceFile.text;
  const seen = new Set<number>();
  const out: CommentInfo[] = [];

  const add = (ranges: ts.CommentRange[] | undefined) => {
    for (const r of ranges ?? []) {
      if (seen.has(r.pos)) continue;
      seen.add(r.pos);
      const commentText = text.slice(r.pos, r.end);
      const kind =
        r.kind === ts.SyntaxKind.SingleLineCommentTrivia
          ? 'line'
          : commentText.startsWith('/**')
            ? 'jsdoc'
            : 'block';
      out.push({ pos: r.pos, end: r.end, text: commentText, kind });
    }
  };

  const visit = (node: ts.Node) => {
    // Leading ranges skip same-line comments after the previous token; trailing ranges catch those.
    add(ts.getLeadingCommentRanges(text, node.pos));
    add(ts.getTrailingCommentRanges(text, node.pos));
    for (const child of node.getChildren(sourceFile)) visit(child);
  };
  visit(sourceFile);

  return out.sort((a, b) => a.pos - b.pos);
}

/**
 * Placement of ctx.response() / ctx.terminate().
 *
 * Logic Apps rejects a Response or Terminate action nested (at any depth) under a Foreach or
 * Until action — the DSL's `for...of`, `while` and `do...while` — with
 * "The workflow run action 'X' has type 'Response' that could not be nested under an action of
 * type 'foreach'" (DSL037). A Response action is also rejected when the trigger has a recurrence:
 * @RecurrenceTrigger, or a polling @ConnectorTrigger (one with a `recurrence` option); a webhook
 * @ConnectorTrigger is fine (DSL038). Mirrors RESPONSE_NESTED / TERMINATE_NESTED /
 * RESPONSE_TRIGGER in @flowforger/validator.
 */
function checkActionPlacement(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  // Which trigger decorator the flow uses (undefined when there is none — DSL002 covers that)
  let triggerDecorator: string | undefined;
  let triggerOptions: ts.ObjectLiteralExpression | undefined;
  const flowClass = findFlowClass(sourceFile);
  if (flowClass) {
    for (const member of flowClass.members) {
      if (!ts.isMethodDeclaration(member)) continue;
      for (const name of ['HttpTrigger', 'ManualTrigger', 'RecurrenceTrigger', 'ConnectorTrigger']) {
        if (hasDecorator(member, name)) {
          triggerDecorator = name;
          triggerOptions = decoratorObjectArgument(member, name);
        }
      }
    }
  }
  const triggerAllowsResponse =
    triggerDecorator !== 'RecurrenceTrigger' &&
    !(triggerDecorator === 'ConnectorTrigger' && literalProperty(triggerOptions, 'recurrence'));

  function loopLabel(node: ts.Node): string | undefined {
    if (ts.isForOfStatement(node)) return 'for...of loop (foreach / Apply to each)';
    if (ts.isWhileStatement(node) || ts.isDoStatement(node)) return 'while / do...while loop (until)';
    return undefined;
  }

  function ctxMethodName(node: ts.Node): string | undefined {
    if (!ts.isCallExpression(node)) return undefined;
    const expr = node.expression;
    if (
      ts.isPropertyAccessExpression(expr) &&
      ts.isIdentifier(expr.expression) &&
      expr.expression.text === 'ctx'
    ) {
      return expr.name.text;
    }
    return undefined;
  }

  function visit(node: ts.Node, enclosingLoop: string | undefined): void {
    const loop = loopLabel(node) ?? enclosingLoop;

    const method = ctxMethodName(node);
    if (method === 'response' || method === 'terminate') {
      const range = getNodeRange(sourceFile, node);
      if (enclosingLoop) {
        diagnostics.push({
          code: DiagnosticCodes.DSL037.code,
          severity: DiagnosticCodes.DSL037.severity,
          message: DiagnosticCodes.DSL037.format!(method, enclosingLoop),
          range,
          source: 'flowforger',
        });
      }
      if (method === 'response' && !triggerAllowsResponse) {
        diagnostics.push({
          code: DiagnosticCodes.DSL038.code,
          severity: DiagnosticCodes.DSL038.severity,
          message: DiagnosticCodes.DSL038.format!(triggerDecorator!),
          range,
          source: 'flowforger',
        });
      }
    }

    ts.forEachChild(node, (child) => visit(child, loop));
  }

  visit(sourceFile, undefined);
  return diagnostics;
}

/**
 * Check for flow variables changed inside a foreach that runs in parallel in the cloud (DSL047).
 *
 * A `for...of` without `@runtimeConfig {"concurrency":{"repetitions":1}}` is an Apply to each
 * with the default concurrency: the cloud runs up to 20 iterations at once, while the local
 * engine runs them one at a time. Changes to a flow variable inside it then depend on timing:
 * `.push()` and string `+=` append in whatever order iterations finish, and `=` (Set variable)
 * races with the reads of other iterations. `++`, `--`, numeric `+=` and `x = x ± n` are left
 * alone: they compile to Increment/Decrement variable, which the cloud applies atomically, so
 * the final value is the same either way.
 */
function checkParallelLoopState(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  // Flow variables: `let`/`const` declarations whose initializer is not an awaited action call.
  // Remember the string ones (their `+=` is Append to string variable) and the numeric ones
  // (their `x = x + n` is Increment variable).
  const flowVariables = new Map<string, { isString: boolean; isNumber: boolean }>();
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && !ts.isForOfStatement(node.parent.parent)) {
      const init = node.initializer;
      if (!init || !ts.isAwaitExpression(init)) {
        const isString =
          node.type?.kind === ts.SyntaxKind.StringKeyword ||
          (init !== undefined && (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init) || ts.isTemplateExpression(init)));
        const isNumber = node.type?.kind === ts.SyntaxKind.NumberKeyword || (init !== undefined && ts.isNumericLiteral(init));
        flowVariables.set(node.name.text, { isString, isNumber });
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(sourceFile);

  /** The loop's name (its @action, or the transformer's ForEach_<var>) when it runs in parallel. */
  function parallelLoopName(loop: ts.ForOfStatement): string | undefined {
    const jsDoc = leadingJSDoc(loop);
    const config = jsDoc.match(/@runtimeConfig\s+(\{[\s\S]*\})/);
    if (config) {
      try {
        if (JSON.parse(balancedJson(config[1]))?.concurrency?.repetitions === 1) return undefined;
      } catch {
        // malformed JSON is DSL027's to report
      }
    }
    const named = jsDoc.match(/@action\s+([^\s*@]+)/)?.[1];
    const decl = loop.initializer;
    const loopVar =
      ts.isVariableDeclarationList(decl) && decl.declarations[0] && ts.isIdentifier(decl.declarations[0].name)
        ? decl.declarations[0].name.text
        : 'item';
    return named ?? `ForEach_${loopVar}`;
  }

  function leadingJSDoc(node: ts.Node): string {
    const ranges = ts.getLeadingCommentRanges(sourceFile.text, node.getFullStart()) ?? [];
    const docs = ranges.map(r => sourceFile.text.slice(r.pos, r.end)).filter(t => t.startsWith('/**'));
    return docs[docs.length - 1] ?? '';
  }

  function balancedJson(text: string): string {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '{') depth++;
      else if (text[i] === '}' && --depth === 0) return text.slice(0, i + 1);
    }
    return text;
  }

  /** The flow variable a statement changes in an order-dependent way, and how. */
  function orderDependentChange(node: ts.Node): { name: string; change: string } | undefined {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'push' &&
      ts.isIdentifier(node.expression.expression) &&
      flowVariables.has(node.expression.expression.text)
    ) {
      return { name: node.expression.expression.text, change: 'appended to' };
    }
    if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) && flowVariables.has(node.left.text)) {
      if (node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
        // `x = x - n`, and `x = x + n` on a number, compile to Decrement/Increment variable.
        const right = node.right;
        const selfStep =
          ts.isBinaryExpression(right) &&
          ts.isIdentifier(right.left) &&
          right.left.text === node.left.text &&
          (right.operatorToken.kind === ts.SyntaxKind.MinusToken ||
            (right.operatorToken.kind === ts.SyntaxKind.PlusToken && flowVariables.get(node.left.text)!.isNumber));
        return selfStep ? undefined : { name: node.left.text, change: 'set' };
      }
      if (node.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken && flowVariables.get(node.left.text)!.isString) {
        return { name: node.left.text, change: 'appended to' };
      }
    }
    return undefined;
  }

  const reported = new Set<string>();
  function visit(node: ts.Node, parallelLoop: string | undefined): void {
    let loop = parallelLoop;
    if (ts.isForOfStatement(node)) loop = parallelLoop ?? parallelLoopName(node);
    // A while / do...while is an Until, which runs its iterations one at a time.

    const change = loop ? orderDependentChange(node) : undefined;
    if (change && loop && !reported.has(`${loop}\u0000${change.name}`)) {
      reported.add(`${loop}\u0000${change.name}`);
      diagnostics.push({
        code: DiagnosticCodes.DSL047.code,
        severity: DiagnosticCodes.DSL047.severity,
        message: DiagnosticCodes.DSL047.format!(change.name, loop, change.change),
        range: getNodeRange(sourceFile, node),
        source: 'flowforger',
      });
    }
    ts.forEachChild(node, child => visit(child, loop));
  }
  visit(sourceFile, undefined);
  return diagnostics;
}

/**
 * DSL twin of the validator's EXPR_RUNAFTER_PATH / EXPR_SELF_REFERENCE: an action may read only
 * the actions on its runAfter path — the transitive @runAfter predecessors (default: the previous
 * statement) of its statement and of every block enclosing it, with everything nested inside them.
 * A while/do...while (Until) may also read its body in its condition. Measured in the cloud:
 * conformance/save-rules/runafter-path.mjs.
 *
 * The statement tree mirrors the transformer: plain `{}` blocks are flattened, `@type scope`
 * blocks, if/else branches, switch cases and loop bodies are sibling groups. Reads are
 * `ctx.body/outputs/actions/result('X')`, the same functions inside expression strings, and
 * `const x = await ctx.<action>("X", ...)` identifiers. Nothing is reported when a name or a
 * @runAfter target cannot be resolved; `flowforger validate` still checks the transformed IR.
 */
function checkRunAfterPath(sourceFile: ts.SourceFile, index: SymbolIndex): Diagnostic[] {
  const flowClass = findFlowClass(sourceFile);
  const actionMethod = flowClass && findActionMethod(flowClass);
  if (!actionMethod?.body) return [];

  interface PathNode {
    names: string[];
    parent?: PathNode;
    group: number;
    /** Until: its condition may read its body. */
    isUntil: boolean;
    /** Lower-cased @runAfter names; [] = start of its container; undefined = previous sibling. */
    runAfter?: string[];
    prev?: PathNode;
    preds?: PathNode[];
    /** A @runAfter name did not resolve to a sibling. */
    uncertain?: boolean;
    children: PathNode[];
    refs: Array<{ name: string; node: ts.Node; start: number; end: number }>;
  }

  const text = sourceFile.text;
  const nodes: PathNode[] = [];
  const constActions = new Map<string, PathNode>(); // `const x = await ctx.compose("X")` → node
  let groupCount = 0;
  /** Leave a block: its consts go out of scope. */
  const restore = (outer: Map<string, PathNode>): void => {
    constActions.clear();
    for (const [k, v] of outer) constActions.set(k, v);
  };

  const leadingJSDoc = (node: ts.Node): string => {
    const ranges = ts.getLeadingCommentRanges(text, node.getFullStart()) ?? [];
    const docs = ranges.map(r => text.slice(r.pos, r.end)).filter(t => t.startsWith('/**'));
    return docs[docs.length - 1] ?? '';
  };
  const statementsOf = (s: ts.Statement): readonly ts.Statement[] => (ts.isBlock(s) ? s.statements : [s]);

  /** Action calls (`ctx.compose("X", ...)`, connector operations) by the offset they start at. */
  const actionCallsAt = new Map<number, string>();
  for (const a of index.actions) {
    if (a.type === 'scope' || a.type === 'if' || a.type === 'foreach' || a.type === 'switch' || a.type === 'dountil') continue;
    actionCallsAt.set(sourceFile.getPositionOfLineAndCharacter(a.range.start.line, a.range.start.character), a.name);
  }

  /** Reads in `node` that are not inside a nested group (those belong to the nested statements). */
  function collectRefs(node: ts.Node, into: PathNode['refs'], skip: Set<ts.Node>): void {
    if (skip.has(node)) return;
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) &&
        ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'ctx' &&
        /^(body|outputs|actions|result)$/i.test(node.expression.name.text)) {
      const arg = node.arguments[0];
      if (arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
        into.push({ name: arg.text, node: arg, start: arg.getStart(sourceFile), end: arg.getEnd() });
        return;
      }
    }
    if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const start = node.getStart(sourceFile);
      const raw = text.slice(start, node.getEnd());
      const re = /\b(?:body|outputs|actions|result)\s*\(\s*'([^']+)'\s*\)/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(raw)) !== null) {
        into.push({ name: m[1], node, start: start + m.index, end: start + m.index + m[0].length });
      }
      return;
    }
    if (ts.isIdentifier(node) && constActions.has(node.text)) {
      const parent = node.parent;
      const isName =
        (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
        (ts.isPropertyAssignment(parent) && parent.name === node) ||
        (ts.isVariableDeclaration(parent) && parent.name === node);
      if (!isName) {
        const target = constActions.get(node.text)!;
        into.push({ name: target.names[0], node, start: node.getStart(sourceFile), end: node.getEnd() });
      }
    }
    ts.forEachChild(node, child => collectRefs(child, into, skip));
  }

  function buildGroup(statements: readonly ts.Statement[], parent: PathNode | undefined, group: number, prev: { node?: PathNode }): void {
    for (const s of statements) {
      if (ts.isBlock(s) && !/@type\s+scope\b/.test(leadingJSDoc(s))) {
        const outer = new Map(constActions);
        buildGroup(s.statements, parent, group, prev); // flattened, like the transformer
        restore(outer);
        continue;
      }
      if (ts.isEmptyStatement(s) || ts.isBreakStatement(s) || ts.isContinueStatement(s) || ts.isReturnStatement(s)) continue;

      const jsDoc = leadingJSDoc(s);
      const node: PathNode = { names: [], parent, group, isUntil: ts.isWhileStatement(s) || ts.isDoStatement(s), prev: prev.node, children: [], refs: [] };
      const named = jsDoc.match(/@action\s+([^\s*@]+)/)?.[1];
      if (named) node.names.push(named);
      if (/@runAfter\s+(?:trigger|first)\b/.test(jsDoc)) {
        node.runAfter = [];
      } else {
        const entries = [...jsDoc.matchAll(/@runAfter\s+(?:"([^"]+)"|([^:@\s]+)):/g)].map(m => (m[1] || m[2]).trim().toLowerCase());
        if (entries.length > 0) node.runAfter = entries;
      }

      // Child groups, and the parts of a block statement its own expressions live in.
      const childGroups: Array<readonly ts.Statement[]> = [];
      const skip = new Set<ts.Node>();
      if (ts.isBlock(s)) {
        childGroups.push(s.statements);
        s.statements.forEach(c => skip.add(c));
      } else if (ts.isIfStatement(s)) {
        childGroups.push(statementsOf(s.thenStatement));
        skip.add(s.thenStatement);
        if (s.elseStatement) {
          childGroups.push(statementsOf(s.elseStatement));
          skip.add(s.elseStatement);
        }
      } else if (ts.isForOfStatement(s) || ts.isWhileStatement(s) || ts.isDoStatement(s)) {
        childGroups.push(statementsOf(s.statement));
        skip.add(s.statement);
      } else if (ts.isSwitchStatement(s)) {
        for (const clause of s.caseBlock.clauses) {
          childGroups.push(clause.statements);
          clause.statements.forEach(c => skip.add(c));
        }
      } else {
        // A simple statement: its ctx action call names it.
        const visit = (n: ts.Node): void => {
          const name = ts.isCallExpression(n) ? actionCallsAt.get(n.getStart(sourceFile)) : undefined;
          if (name) {
            node.names.push(name);
            return;
          }
          if (!ts.isArrowFunction(n) && !ts.isFunctionExpression(n)) ts.forEachChild(n, visit);
        };
        visit(s);
      }
      collectRefs(s, node.refs, skip);
      nodes.push(node);
      prev.node = node;

      // `const x = await ctx.compose("X", ...)`: later reads of `x` read X.
      if (ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const) && node.names.length > 0) {
        for (const d of s.declarationList.declarations) {
          if (ts.isIdentifier(d.name) && d.initializer && ts.isAwaitExpression(d.initializer)) constActions.set(d.name.text, node);
        }
      }

      for (const statementsInGroup of childGroups) {
        const before = nodes.length;
        const outer = new Map(constActions);
        buildGroup(statementsInGroup, node, ++groupCount, {});
        restore(outer);
        for (let i = before; i < nodes.length; i++) if (nodes[i].parent === node) node.children.push(nodes[i]);
      }
    }
  }
  buildGroup(actionMethod.body.statements, undefined, ++groupCount, {});

  // Names → nodes (a name used twice is DSL005's problem, and ambiguous here).
  const byName = new Map<string, PathNode | null>();
  for (const n of nodes) for (const name of new Set(n.names.map(x => x.toLowerCase()))) byName.set(name, byName.has(name) ? null : n);

  for (const n of nodes) {
    if (n.runAfter === undefined) {
      n.preds = n.prev ? [n.prev] : [];
    } else {
      n.preds = [];
      for (const name of n.runAfter) {
        const p = byName.get(name);
        if (p && p.group === n.group && p !== n) n.preds.push(p);
        else n.uncertain = true;
      }
    }
  }

  const addTree = (n: PathNode, into: Set<PathNode>): void => {
    into.add(n);
    n.children.forEach(c => addTree(c, into));
  };
  /** Everything `from` may read, or undefined when an unresolved @runAfter makes it unknowable. */
  const readable = (from: PathNode): Set<PathNode> | undefined => {
    const out = new Set<PathNode>();
    const seen = new Set<PathNode>();
    for (let n: PathNode | undefined = from; n; n = n.parent) {
      if (n.uncertain) return undefined;
      const stack = [...n.preds!];
      while (stack.length) {
        const p = stack.pop()!;
        if (seen.has(p)) continue;
        if (p.uncertain) return undefined;
        seen.add(p);
        addTree(p, out);
        stack.push(...p.preds!);
      }
    }
    if (from.isUntil) from.children.forEach(c => addTree(c, out));
    return out;
  };

  const chain = (n: PathNode): PathNode[] => {
    const out: PathNode[] = [];
    for (let x: PathNode | undefined = n; x; x = x.parent) out.push(x);
    return out;
  };
  const label = (n: PathNode): string | undefined => n.names[0];

  const diagnostics: Diagnostic[] = [];
  for (const from of nodes) {
    if (from.refs.length === 0) continue;
    let allowed: Set<PathNode> | undefined | null = null;
    const reported = new Set<string>();
    for (const ref of from.refs) {
      const read = byName.get(ref.name.toLowerCase());
      if (!read || reported.has(ref.name.toLowerCase())) continue;
      let why = '';
      let fix = '';
      if (read !== from) {
        if (allowed === null) allowed = readable(from);
        if (!allowed || allowed.has(read)) continue;
        const fromChain = chain(from);
        const readChain = chain(read);
        const common = fromChain.find(x => readChain.includes(x));
        const fromTop = common ? fromChain[fromChain.indexOf(common) - 1] : fromChain[fromChain.length - 1];
        const readTop = common ? readChain[readChain.indexOf(common) - 1] : readChain[readChain.length - 1];
        if (common === read) {
          why = `it is inside '${label(read)}', and a block can only be read from outside, by an action that runs after it`;
          fix = `Read '${label(read)}' after the block.`;
        } else if (common === from) {
          why = `'${label(read)}' is inside this block, which evaluates its condition or items before anything inside it runs`;
          fix = `Read '${label(read)}' after the block.`;
        } else if (common && fromTop.group !== readTop.group) {
          why = `'${label(read)}' is in another branch of '${label(common) ?? 'the enclosing block'}'`;
          fix = `Read it after the block instead.`;
        } else {
          const readsName = label(readTop);
          why = readTop === read
            ? `'${label(read)}' is not a runAfter predecessor: it runs in parallel or later`
            : `'${readsName ?? 'the block'}' (which contains '${label(read)}') is not a runAfter predecessor: it runs in parallel or later`;
          fix = readsName
            ? `Add '@runAfter ${readsName}: Succeeded' to ${fromTop === from ? 'this action' : `'${label(fromTop) ?? 'the enclosing block'}'`}, or read it after the branches join.`
            : `Read it after the branches join.`;
        }
      }
      reported.add(ref.name.toLowerCase());
      diagnostics.push({
        code: DiagnosticCodes.DSL048.code,
        severity: DiagnosticCodes.DSL048.severity,
        message: DiagnosticCodes.DSL048.format!(
          read === from ? label(from)! : label(from) ? `'${label(from)}'` : 'This action',
          label(read)!,
          why,
          fix,
        ),
        range: { start: getPositionFromOffset(sourceFile, ref.start), end: getPositionFromOffset(sourceFile, ref.end) },
        source: 'flowforger',
      });
    }
  }
  return diagnostics;
}

/**
 * DSL035: an `@action` tag value the cloud refuses as an action name. The transformer takes the
 * rest of the tag's line as the name (it may contain spaces, e.g. "Case 2"), so a note written
 * after the name on the same line — `@action B — uses @{outputs('A')}` — becomes part of it,
 * and Power Automate rejects a name containing "@{", a control character or < > % & \ ? /
 * on save. Mirrors `parseActionNameFromJSDoc` (@flowforger/dsl-native) and ACTION_NAME_INVALID in
 * @flowforger/validator. Comments that become descriptions are not checked: the cloud saves
 * "@{...}" and a leading "@" in a description as is (conformance/save-rules/descriptions.mjs).
 */
function checkActionNameTags(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const comment of collectComments(sourceFile)) {
    if (comment.kind !== 'jsdoc') continue;
    // A Switch case's @action is the case key, not an action name: "/" and "&" are fine there
    // (designer-built flows use them).
    if (/@type\s+case\b/.test(comment.text)) continue;
    if (/^\s*(?:case\b|default\s*:)/.test(sourceFile.text.slice(comment.end))) continue;
    const tag = /@action[ \t]+([^\r\n]+?)(?=\s+@[a-zA-Z]|\s*\*\/|[ \t]*(?:\r?\n|$))/g;
    let m: RegExpExecArray | null;
    while ((m = tag.exec(comment.text)) !== null) {
      const name = m[1].trim();
      const invalid = invalidActionNameParts(name);
      if (invalid.length === 0) continue;
      const start = comment.pos + m.index + m[0].indexOf(m[1]);
      diagnostics.push({
        code: DiagnosticCodes.DSL035.code,
        severity: DiagnosticCodes.DSL035.severity,
        message: DiagnosticCodes.DSL035.format!(name, invalid.map((c) => JSON.stringify(c)).join(', ')),
        range: {
          start: sourceFile.getLineAndCharacterOfPosition(start),
          end: sourceFile.getLineAndCharacterOfPosition(start + m[1].length),
        },
        source: 'flowforger',
      });
    }
  }
  return diagnostics;
}

function checkEvalExpressions(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  function visit(node: ts.Node): void {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      ts.isIdentifier(node.expression.expression) &&
      node.expression.expression.text === 'ctx' &&
      node.expression.name.text === 'eval' &&
      node.arguments.length > 0
    ) {
      const arg = node.arguments[0];
      if (ts.isNoSubstitutionTemplateLiteral(arg) || ts.isStringLiteral(arg)) {
        // The whole condition of an 'if' is deployed as a condition object (see strayAtSigns).
        const whole = outermostWrapper(node);
        const isIfCondition = !!whole.parent && ts.isIfStatement(whole.parent) && whole.parent.expression === whole;
        checkEvalLiteral(sourceFile, arg, diagnostics, isIfCondition);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return diagnostics;
}

function checkEvalLiteral(
  sourceFile: ts.SourceFile,
  arg: ts.NoSubstitutionTemplateLiteral | ts.StringLiteral,
  diagnostics: Diagnostic[],
  isIfCondition = false
): void {
  const content = arg.text; // cooked (escapes processed)
  const literalStart = arg.getStart(sourceFile);
  const literalRange: SourceRange = {
    start: getPositionFromOffset(sourceFile, literalStart),
    end: getPositionFromOffset(sourceFile, arg.getEnd()),
  };
  // Raw text includes the two delimiters; any difference beyond that means
  // escape sequences shifted the offsets — fall back to the whole literal.
  const exactOffsets = arg.getText(sourceFile).length - 2 === content.length;
  const contentStart = literalStart + 1;

  const rangeAt = (offset: number, length: number): SourceRange => {
    if (!exactOffsets) return literalRange;
    const startOff = contentStart + offset;
    return {
      start: getPositionFromOffset(sourceFile, startOff),
      end: getPositionFromOffset(sourceFile, startOff + Math.max(1, length)),
    };
  };

  const pushSyntax = (detail: string, offset: number, length: number) => {
    diagnostics.push({
      code: DiagnosticCodes.DSL033.code,
      severity: DiagnosticCodes.DSL033.severity,
      message: DiagnosticCodes.DSL033.format(detail),
      range: rangeAt(offset, length),
      source: 'flowforger',
    });
  };

  const pushUnknowns = (node: ExprNode) => {
    const seen = new Set<string>();
    for (const name of walkCalls(node)) {
      const lower = name.toLowerCase();
      if (KNOWN_FUNCTIONS.has(lower) || seen.has(lower)) continue;
      seen.add(lower);
      const idx = content.indexOf(name);
      diagnostics.push({
        code: DiagnosticCodes.DSL034.code,
        severity: DiagnosticCodes.DSL034.severity,
        message: DiagnosticCodes.DSL034.format(name),
        range: idx >= 0 ? rangeAt(idx, name.length) : literalRange,
        source: 'flowforger',
      });
    }
  };

  // What the cloud refuses to save beyond the grammar: a double-quoted string (DSL033) and a
  // reference function without a usable name (DSL049).
  const pushSaveErrors = (node: ExprNode) => {
    for (const e of expressionSaveErrors(node)) {
      if (e.code === 'EXPR_SYNTAX') {
        pushSyntax(e.message, 0, content.length);
        continue;
      }
      const idx = e.name ? content.indexOf(e.name) : -1;
      diagnostics.push({
        code: DiagnosticCodes.DSL049.code,
        severity: DiagnosticCodes.DSL049.severity,
        message: DiagnosticCodes.DSL049.format(e.message),
        range: idx >= 0 ? rangeAt(idx, e.name!.length) : literalRange,
        source: 'flowforger',
      });
    }
    // Saved by the cloud, but the call fails whenever it is evaluated (DSL050).
    for (const e of expressionRuntimeErrors(node)) {
      const idx = content.indexOf(e.name);
      diagnostics.push({
        code: DiagnosticCodes.DSL050.code,
        severity: DiagnosticCodes.DSL050.severity,
        message: DiagnosticCodes.DSL050.format(e.message),
        range: idx >= 0 ? rangeAt(idx, e.name.length) : literalRange,
        source: 'flowforger',
      });
    }
  };

  const trimmed = content.trim();
  const leadWs = content.length - content.trimStart().length;

  // Full expression form: @... (not the @{...} template, not the @@ escape, not a lone '@')
  if (trimmed.startsWith('@') && !trimmed.startsWith('@{') && !trimmed.startsWith('@@') && trimmed !== '@') {
    let node: ExprNode;
    try {
      node = parseExpression(trimmed);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const pos = err instanceof ParseError && err.pos !== undefined ? leadWs + err.pos : 0;
      pushSyntax(message, pos, content.length - pos);
      return;
    }
    // An '@' inside the expression: the parser reads past it, the cloud refuses to save it.
    for (const at of strayAtSigns(trimmed, isIfCondition ? 'condition' : 'expression')) {
      pushSyntax(at.message + " An '@' starts an expression and cannot appear inside one: remove it.", leadWs + at.offset, 1);
    }
    pushUnknowns(node);
    pushSaveErrors(node);
    return;
  }

  // Template form: text with embedded @{...} segments
  if (content.includes('@{')) {
    const { parts, errors } = parseTemplateWithDiagnostics(content);
    for (const e of errors) {
      const offset = e.pos ?? e.start;
      pushSyntax(e.message, offset, e.start + e.length - offset);
    }
    for (const part of parts) {
      if (part.kind !== 'expr') continue;
      for (const at of strayAtSigns(part.raw, 'segment')) {
        pushSyntax(at.message + " An '@' starts an expression and cannot appear inside one: write @{concat(...)}, not @{@concat(...)}.", part.start + 2 + at.offset, 1);
      }
      pushUnknowns(part.node);
      pushSaveErrors(part.node);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// ctx.eval('@…') inside another expression (DSL053) and variable self-references (DSL054)
// ---------------------------------------------------------------------------------------------

/** 'node' with the parentheses, casts and '!' around it: the outermost of those wrappers. */
function outermostWrapper(node: ts.Node): ts.Node {
  let n = node;
  while (
    n.parent &&
    (ts.isParenthesizedExpression(n.parent) ||
      ts.isAsExpression(n.parent) ||
      ts.isNonNullExpression(n.parent) ||
      ts.isTypeAssertionExpression(n.parent) ||
      ts.isSatisfiesExpression(n.parent))
  ) {
    n = n.parent;
  }
  return n;
}

/** The ctx method a call names (ctx.eval(...) gives 'eval'), or undefined. */
function ctxMethodName(node: ts.Node): string | undefined {
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    ts.isIdentifier(node.expression.expression) &&
    node.expression.expression.text === 'ctx'
  ) {
    return node.expression.name.text;
  }
  return undefined;
}

/** ctx methods that build an expression from their arguments (not actions, not connector calls). */
const CTX_EXPRESSION_HELPERS = new Set(
  flowContextMethods.filter((m) => m.category !== 'Action' && m.category !== 'Connector').map((m) => m.name)
);

const ASSIGNMENT_OPERATORS = new Set([
  ts.SyntaxKind.EqualsToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
]);

/** The literal start of a ctx.eval argument: a string, or a template literal up to its first \${. */
function evalLiteralStart(arg: ts.Expression): string | undefined {
  if (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)) return arg.text;
  if (ts.isTemplateExpression(arg)) return arg.head.text;
  return undefined;
}

/** True when a ctx.eval argument is one '@{...}' from its first to its last character. */
function isWholeInterpolation(arg: ts.Expression | undefined): boolean {
  if (!arg) return false;
  const text =
    ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg)
      ? arg.text
      : ts.isTemplateExpression(arg)
        ? arg.getText().slice(1, -1)
        : undefined;
  if (text === undefined) return false;
  const trimmed = text.trim();
  return trimmed.startsWith('@{') && trimmed.endsWith('}');
}

/** nestedEvalPosition's answer for ctx.eval(...).x, ctx.eval(...)?.['x'] and ctx.eval(...).join(...). */
const ACCESS_ON_EVAL = 'a property or method access';

/** True when 'node' is part of the condition of an 'if' statement. */
function isInIfCondition(node: ts.Node): boolean {
  for (let n = node; n.parent; n = n.parent) {
    if (ts.isIfStatement(n.parent)) return n.parent.expression === n;
    if (ts.isStatement(n.parent)) return false;
  }
  return false;
}

/**
 * What a ctx.eval call is nested in when it is part of a larger expression; undefined when it is
 * a whole value (an action input, an assigned value, a loop source) or the position is not one of
 * the shapes below. Measured against the transformer: in each of them the eval text lands inside
 * the surrounding expression with its '@'.
 */
function nestedEvalPosition(call: ts.CallExpression): string | undefined {
  const n = outermostWrapper(call);
  const p = n.parent;
  if (!p) return undefined;
  if (ts.isTemplateSpan(p)) return 'a template literal';
  if ((ts.isPropertyAccessExpression(p) || ts.isElementAccessExpression(p)) && p.expression === n) {
    return ACCESS_ON_EVAL;
  }
  if (ts.isCallExpression(p) && p.arguments.some((a) => a === n)) {
    const method = ctxMethodName(p);
    if (!method || getCtxActionCallText(p) || !CTX_EXPRESSION_HELPERS.has(method)) return undefined;
    // ctx.braced(ctx.eval('@{...}')) is what the generator writes for a value that is one @{...}:
    // the transformer passes text that starts with '@{' and ends with '}' through unchanged.
    if (method === 'braced' && isWholeInterpolation(call.arguments[0])) return undefined;
    return 'ctx.' + method + '(...)';
  }
  if (ts.isBinaryExpression(p)) {
    if (ASSIGNMENT_OPERATORS.has(p.operatorToken.kind) && p.right === n) return undefined;
    return "a '" + p.operatorToken.getText() + "' expression";
  }
  if (ts.isPrefixUnaryExpression(p)) {
    // 'do { } while (!(cond))' is how an Until is written: the '!' is taken off, not compiled.
    const outer = outermostWrapper(p);
    if (p.operator === ts.SyntaxKind.ExclamationToken && outer.parent && ts.isDoStatement(outer.parent) && outer.parent.expression === outer) return undefined;
    return "a '" + (ts.tokenToString(p.operator) ?? '!') + "' expression";
  }
  if (ts.isConditionalExpression(p)) return "a conditional ('? :') expression";
  return undefined;
}

/**
 * DSL053: ctx.eval('@…') used as part of another expression. ctx.eval returns its text as
 * written, so the '@' ends up inside the compiled expression ("@{@if(...)}",
 * "@concat(@length(...))"), which the cloud refuses to save (conformance/save-rules/expressions.mjs,
 * the at-* cases). An 'if' condition is left to the IR check (EXPR_NESTED_AT): the emitter deploys
 * the operands of its comparisons as separate values, where a leading '@' is right.
 */
function checkNestedEval(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const flowClass = findFlowClass(sourceFile);
  const actionMethod = flowClass && findActionMethod(flowClass);
  if (!actionMethod?.body) return diagnostics;

  function visit(node: ts.Node): void {
    if (ts.isCallExpression(node) && ctxMethodName(node) === 'eval' && node.arguments.length > 0) {
      const text = evalLiteralStart(node.arguments[0])?.trimStart();
      if (text !== undefined && text.startsWith('@') && !text.startsWith('@@') && !isInIfCondition(node)) {
        const where = nestedEvalPosition(node);
        if (where) {
          diagnostics.push({
            code: DiagnosticCodes.DSL053.code,
            severity: DiagnosticCodes.DSL053.severity,
            message: DiagnosticCodes.DSL053.format(where, where === ACCESS_ON_EVAL ? where : undefined),
            range: {
              start: getPositionFromOffset(sourceFile, node.getStart(sourceFile)),
              end: getPositionFromOffset(sourceFile, node.getEnd()),
            },
            source: 'flowforger',
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(actionMethod.body);
  return diagnostics;
}

/** True when an expression text or @{...} template calls variables('<name>') (names ignore case). */
function expressionReadsVariable(text: string, lowerName: string): boolean {
  const nodes: ExprNode[] = [];
  const trimmed = text.trim();
  if (trimmed.startsWith('@') && !trimmed.startsWith('@{') && !trimmed.startsWith('@@')) {
    try {
      nodes.push(parseExpression(trimmed));
    } catch {
      // not an expression: fall through to the text test
    }
  } else if (text.includes('@{')) {
    for (const part of parseTemplateWithDiagnostics(text).parts) if (part.kind === 'expr') nodes.push(part.node);
  } else {
    return false;
  }
  const reads = (n: ExprNode): boolean => {
    if (n.kind !== 'call') return false;
    const first = n.args[0];
    if (n.name.toLowerCase() === 'variables' && first?.kind === 'str' && first.value.toLowerCase() === lowerName) return true;
    return n.args.some(reads) || n.path.some((seg) => seg.kind === 'index' && reads(seg.expr));
  };
  return nodes.some(reads);
}

/**
 * DSL054: a variable update whose value reads the variable it changes, however deep in the value.
 * The cloud refuses to save Set, Append to array/string, Increment and Decrement variable alike
 * ("Self reference is not supported when updating the value of variable 'x'";
 * conformance/save-rules/structure.mjs, the self-* cases). The transformer's own rewrites are
 * followed: 'x = x + n' on a number is Increment by n and 'x = x - n' is Decrement by n, so only
 * 'n' counts as the value there. 'x = [...x, v]' and 'x.concat(v)' are DSL029.
 */
function checkVariableSelfReference(sourceFile: ts.SourceFile): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const flowClass = findFlowClass(sourceFile);
  const actionMethod = flowClass && findActionMethod(flowClass);
  if (!actionMethod?.body) return diagnostics;

  // The flow variables ('let') and the const aliases the transformer inlines, by name.
  const variables = new Map<string, ts.VariableDeclaration>();
  const aliases = new Map<string, ts.Expression>();
  const collect = (node: ts.Node): void => {
    if (ts.isVariableDeclarationList(node)) {
      const isConst = (node.flags & ts.NodeFlags.Const) !== 0;
      for (const d of node.declarations) {
        if (!ts.isIdentifier(d.name)) continue;
        if (!isConst) variables.set(d.name.text, d);
        else if (d.initializer && !ts.isAwaitExpression(d.initializer)) aliases.set(d.name.text, d.initializer);
      }
    }
    ts.forEachChild(node, collect);
  };
  collect(actionMethod.body);

  const isNumeric = (d: ts.VariableDeclaration): boolean => {
    if (d.type) return d.type.kind === ts.SyntaxKind.NumberKeyword;
    const init = d.initializer;
    return !!init && (ts.isNumericLiteral(init) || (ts.isPrefixUnaryExpression(init) && ts.isNumericLiteral(init.operand)));
  };
  const isString = (d: ts.VariableDeclaration): boolean => {
    if (d.type) return d.type.kind === ts.SyntaxKind.StringKeyword;
    const init = d.initializer;
    return !!init && (ts.isStringLiteral(init) || ts.isNoSubstitutionTemplateLiteral(init) || ts.isTemplateExpression(init));
  };

  /** True when evaluating 'expr' reads the flow variable 'name'. */
  const reads = (expr: ts.Node, name: string, depth = 0): boolean => {
    const lowerName = name.toLowerCase();
    let found = false;
    const visit = (node: ts.Node): void => {
      if (found) return;
      if (ts.isIdentifier(node)) {
        const p = node.parent;
        const isName =
          (ts.isPropertyAccessExpression(p) && p.name === node) ||
          (ts.isPropertyAssignment(p) && p.name === node) ||
          ts.isShorthandPropertyAssignment(p) ||
          // '...x' in an array literal compiles to the text "...x", not to a read (DSL028/DSL029)
          ts.isSpreadElement(p);
        if (isName) return;
        if (node.text === name) found = true;
        else if (depth < 5 && aliases.has(node.text)) found = reads(aliases.get(node.text)!, name, depth + 1);
        return;
      }
      if (ts.isCallExpression(node)) {
        const method = ctxMethodName(node);
        const arg = node.arguments[0];
        if (method === 'variables' && arg && (ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg))) {
          if (arg.text.toLowerCase() === lowerName) found = true;
          return;
        }
        if (method === 'eval' && arg) {
          const text = ts.isStringLiteral(arg) || ts.isNoSubstitutionTemplateLiteral(arg) ? arg.text : undefined;
          if (text !== undefined && expressionReadsVariable(text, lowerName)) found = true;
          if (text !== undefined) return;
        }
        // x.concat(v): DSL029
        if (
          ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'concat' &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === name
        ) {
          node.arguments.forEach(visit);
          return;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(expr);
    return found;
  };

  const report = (node: ts.Node, name: string, fix: string): void => {
    diagnostics.push({
      code: DiagnosticCodes.DSL054.code,
      severity: DiagnosticCodes.DSL054.severity,
      message: DiagnosticCodes.DSL054.format(name, fix),
      range: {
        start: getPositionFromOffset(sourceFile, node.getStart(sourceFile)),
        end: getPositionFromOffset(sourceFile, node.getEnd()),
      },
      source: 'flowforger',
    });
  };

  const viaCompose = (name: string, use: string): string =>
    "Compute the value in a compose first and " + use + " its output: await ctx.compose('New_" + name + "', <value>); then ctx.outputs('New_" + name + "'). " +
    'In a loop, make the loop sequential (@runtimeConfig {"concurrency":{"repetitions":1}}).';

  function visit(node: ts.Node): void {
    if (ts.isBinaryExpression(node) && ASSIGNMENT_OPERATORS.has(node.operatorToken.kind) && ts.isIdentifier(node.left)) {
      const name = node.left.text;
      const decl = variables.get(name);
      if (decl) {
        const op = node.operatorToken.kind;
        let value: ts.Expression = node.right;
        let kind: 'set' | 'add' | 'append' = op === ts.SyntaxKind.EqualsToken ? 'set' : 'add';
        if (op === ts.SyntaxKind.PlusEqualsToken && isString(decl)) kind = 'append';
        const right = outermostUnwrapped(node.right);
        if (op === ts.SyntaxKind.EqualsToken && ts.isBinaryExpression(right) && ts.isIdentifier(right.left) && right.left.text === name) {
          // The transformer turns 'x = x + n' (numbers) and 'x = x - n' into Increment / Decrement by n.
          const plus = right.operatorToken.kind === ts.SyntaxKind.PlusToken;
          const minus = right.operatorToken.kind === ts.SyntaxKind.MinusToken;
          if (minus || (plus && isNumeric(decl))) {
            value = right.right;
            kind = 'add';
          } else if (plus && !isString(decl)) {
            // the type is not known here: the IR check decides
            value = right.right;
            kind = 'add';
          }
        }
        if (reads(value, name)) {
          const stringConcat =
            kind === 'set' && isString(decl) && ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.PlusToken &&
            ts.isIdentifier(right.left) && right.left.text === name && !reads(right.right, name);
          const fix = stringConcat
            ? "To append text, write '" + name + " += <text>' (Append to string variable)."
            : kind === 'set'
              ? viaCompose(name, 'assign') + " To add one item to an array, use '" + name + ".push(item)'."
              : viaCompose(name, kind === 'append' ? 'append' : 'use');
          report(node, name, fix);
        }
      }
    }
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.name.text === 'push' &&
      ts.isIdentifier(node.expression.expression) &&
      variables.has(node.expression.expression.text) &&
      node.arguments.length > 0
    ) {
      const name = node.expression.expression.text;
      if (reads(node.arguments[0], name)) report(node, name, viaCompose(name, 'push'));
    }
    ts.forEachChild(node, visit);
  }
  visit(actionMethod.body);
  return diagnostics;
}

/** 'expr' without the parentheses and casts around it. */
function outermostUnwrapped(expr: ts.Expression): ts.Expression {
  let e = expr;
  while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isTypeAssertionExpression(e)) {
    e = e.expression;
  }
  return e;
}

