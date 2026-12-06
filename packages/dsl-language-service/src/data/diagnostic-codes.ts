/**
 * DSL Diagnostic Codes and Messages.
 * These codes are used for error reporting in the editor.
 */

/**
 * Diagnostic severity levels.
 */
export type DiagnosticSeverity = 'error' | 'warning' | 'info' | 'hint';

/**
 * Diagnostic code definition.
 */
export interface DiagnosticCode {
  code: string;
  severity: DiagnosticSeverity;
  message: string;
  /** Function to format the message with parameters */
  format?: (...args: string[]) => string;
}

/**
 * All DSL diagnostic codes.
 */
export const DiagnosticCodes = {
  // Flow Structure Errors (DSL001-DSL003)
  DSL001: {
    code: 'DSL001',
    severity: 'error' as DiagnosticSeverity,
    message: 'Missing @Flow decorator on class',
    format: () => 'Class must have @Flow decorator to be a valid flow definition',
  },
  DSL002: {
    code: 'DSL002',
    severity: 'error' as DiagnosticSeverity,
    message: 'Missing trigger method',
    format: () =>
      'Flow must have a trigger method decorated with @HttpTrigger, @ManualTrigger, @RecurrenceTrigger, or @ConnectorTrigger',
  },
  DSL003: {
    code: 'DSL003',
    severity: 'error' as DiagnosticSeverity,
    message: 'Missing @Action decorator',
    format: () => 'Flow must have a method decorated with @Action()',
  },

  // Reference Errors (DSL004-DSL005)
  DSL004: {
    code: 'DSL004',
    severity: 'error' as DiagnosticSeverity,
    message: "Invalid action reference: '{0}'",
    format: (name: string) => `Action '${name}' is not declared before this reference`,
  },
  DSL005: {
    code: 'DSL005',
    severity: 'error' as DiagnosticSeverity,
    message: "Invalid variable reference: '{0}'",
    format: (name: string) => `Variable '${name}' is not declared before this reference`,
  },

  // Unused Symbols (DSL007)
  DSL007: {
    code: 'DSL007',
    severity: 'warning' as DiagnosticSeverity,
    message: "Unused variable: '{0}'",
    format: (name: string) => `Variable '${name}' is declared but never used`,
  },

  // Duplicate Declarations (DSL008)
  DSL008: {
    code: 'DSL008',
    severity: 'error' as DiagnosticSeverity,
    message: "Duplicate action name: '{0}'",
    format: (name: string, line: string) =>
      `Action '${name}' is already declared at line ${line}. Action names must be unique.`,
  },

  // Best Practices (DSL009)
  DSL009: {
    code: 'DSL009',
    severity: 'info' as DiagnosticSeverity,
    message: 'Consider using typed connector syntax',
    format: (connector: string, operation: string) =>
      `Consider using ctx.connectors.${connector}.${operation}() for better type safety`,
  },

  // Validation Errors (DSL010)
  DSL010: {
    code: 'DSL010',
    severity: 'error' as DiagnosticSeverity,
    message: 'FlowIR validation error',
    format: (message: string) => `FlowIR validation failed: ${message}`,
  },

  // Loop Errors (DSL011-DSL012)
  DSL011: {
    code: 'DSL011',
    severity: 'error' as DiagnosticSeverity,
    message: "Invalid loop reference: '{0}'",
    format: (name: string) => `Loop '${name}' does not exist`,
  },
  DSL012: {
    code: 'DSL012',
    severity: 'warning' as DiagnosticSeverity,
    message: 'item() used outside of loop',
    format: () => 'ctx.item() should only be used inside a for...of loop',
  },

  // Parameter Errors (DSL013)
  DSL013: {
    code: 'DSL013',
    severity: 'error' as DiagnosticSeverity,
    message: "Missing required parameter: '{0}'",
    format: (param: string, method: string) =>
      `Method '${method}' requires parameter '${param}'`,
  },

  // Variable Initialization Errors (DSL014)
  DSL014: {
    code: 'DSL014',
    severity: 'error' as DiagnosticSeverity,
    message: 'Variable initialization inside control structure',
    format: (name: string) =>
      `Variable '${name}' cannot be initialized inside a control structure (if, for, scope). Move the variable declaration to the root level of the action method.`,
  },

  // Undefined Parameter Reference (DSL015)
  DSL015: {
    code: 'DSL015',
    // A warning: Power Automate saves a flow that reads an undefined parameter (conformance/save-rules/structure.mjs).
    severity: 'warning' as DiagnosticSeverity,
    message: "Undefined parameter: '{0}'",
    format: (name: string, defined?: string) =>
      defined
        ? `Parameter '${name}' is not defined. Defined parameters: ${defined}`
        : `Parameter '${name}' is not defined. Add it to ctx.flow.parameters in the constructor.`,
  },

  // Undefined Connection Reference (DSL016)
  DSL016: {
    code: 'DSL016',
    severity: 'error' as DiagnosticSeverity,
    message: "Undefined connection reference: '{0}'",
    format: (name: string, defined?: string) =>
      defined
        ? `Connection reference '${name}' is not defined. Defined references: ${defined}`
        : `Connection reference '${name}' is not defined. Add it to ctx.flow.connectionReferences in the constructor.`,
  },

  // Missing Await on Action Call (DSL017)
  DSL017: {
    code: 'DSL017',
    severity: 'error' as DiagnosticSeverity,
    message: "Missing 'await' on action call",
    // `expressionForm`: the call sits inside another expression, where 'await' is not the fix.
    format: (callText: string, expressionForm?: string) =>
      expressionForm
        ? `'${callText}' is an action call, so it cannot be used as a value inside an expression. ${expressionForm}`
        : `Action call '${callText}' is missing 'await' and will be omitted from the compiled flow. Add 'await' before the call.`,
  },

  // Return Statement in Action Method (DSL018)
  DSL018: {
    code: 'DSL018',
    severity: 'error' as DiagnosticSeverity,
    message: "'return' statement has no effect in flow",
    format: () =>
      `'return' statements are ignored in the flow — subsequent actions will still execute. Use 'await ctx.terminate()' to end the flow.`,
  },

  // Multiple @Action Methods (DSL019)
  DSL019: {
    code: 'DSL019',
    severity: 'error' as DiagnosticSeverity,
    message: 'Multiple @Action methods found',
    format: (firstName: string) =>
      `Only the first @Action method ('${firstName}') is compiled. Additional @Action methods are silently ignored. Merge all action logic into a single @Action method.`,
  },

  // Unsupported Statement Types (DSL020)
  DSL020: {
    code: 'DSL020',
    severity: 'warning' as DiagnosticSeverity,
    message: 'Unsupported statement in flow',
    format: (statementType: string) =>
      `'${statementType}' statements have no Logic Apps equivalent and will be ignored in the compiled flow.`,
  },

  // Invalid @runAfter Status (DSL021)
  DSL021: {
    code: 'DSL021',
    severity: 'error' as DiagnosticSeverity,
    message: "Invalid @runAfter status: '{0}'",
    format: (status: string) =>
      `'${status}' is not a valid runAfter status. Valid values: Succeeded, Failed, Skipped, TimedOut.`,
  },

  // @runAfter References Non-Existent Action (DSL022)
  DSL022: {
    code: 'DSL022',
    severity: 'error' as DiagnosticSeverity,
    message: "Invalid @runAfter action reference: '{0}'",
    format: (name: string) =>
      `Action '${name}' referenced in @runAfter is not declared in this flow.`,
  },

  // Empty @Flow Name (DSL023)
  DSL023: {
    code: 'DSL023',
    severity: 'error' as DiagnosticSeverity,
    message: 'Empty flow name',
    format: () =>
      `@Flow name must not be empty. Provide a non-empty string as the flow name.`,
  },

  // Invalid @type JSDoc Value (DSL024)
  DSL024: {
    code: 'DSL024',
    severity: 'warning' as DiagnosticSeverity,
    message: "Invalid @type value: '{0}'",
    format: (value: string) =>
      `'${value}' is not a valid @type value. Valid values: scope, if, foreach, switch, until, dountil, case.`,
  },

  // const Variable Won't Generate InitializeVariable (DSL025)
  DSL025: {
    code: 'DSL025',
    severity: 'warning' as DiagnosticSeverity,
    message: "'const' variable will not generate InitializeVariable",
    format: (name: string) =>
      `Variable '${name}' declared with 'const' will not generate an InitializeVariable action. Use 'let' to create a Logic Apps variable.`,
  },

  // Unknown ctx Method (DSL026)
  DSL026: {
    code: 'DSL026',
    severity: 'info' as DiagnosticSeverity,
    message: "Unknown ctx method: '{0}'",
    format: (methodName: string) =>
      `'ctx.${methodName}()' is not a recognized FlowContext method. It will be passed through as '@${methodName}()'. Check for typos.`,
  },

  // Malformed JSDoc JSON Annotation (DSL027)
  DSL027: {
    code: 'DSL027',
    severity: 'warning' as DiagnosticSeverity,
    message: "Malformed JSON in @{0}",
    format: (annotation: string) =>
      `@${annotation} contains invalid JSON and will be ignored. Check the JSON syntax.`,
  },

  // Quoted Spread Operator (DSL028)
  DSL028: {
    code: 'DSL028',
    severity: 'error' as DiagnosticSeverity,
    message: "Quoted spread operator: '...{0}'",
    format: (name: string) =>
      `'"...${name}"' is a string literal, not a spread of the variable. Did you mean '...${name}' (unquoted) or '${name}.push(value)' to append?`,
  },

  // Self-Referential Array Reassignment (DSL029)
  DSL029: {
    code: 'DSL029',
    severity: 'warning' as DiagnosticSeverity,
    message: "Self-referential reassignment of '{0}' — use .push()",
    format: (name: string) =>
      `Reassigning '${name}' to an array that references itself generates SetVariable, not AppendToArrayVariable. Use '${name}.push(value)' to append instead.`,
  },

  // Duplicate Variable Declaration (DSL030)
  DSL030: {
    code: 'DSL030',
    severity: 'error' as DiagnosticSeverity,
    message: "Duplicate variable declaration: '{0}'",
    format: (name: string, line: string) =>
      `Variable '${name}' is already declared at line ${line}. FlowForger variables map to Power Automate InitializeVariable actions, which must be unique per variable name.`,
  },

  // DSL031 (description exceeds 255 characters) is retired: the Logic Apps emitter now
  // emits long descriptions as a 256-char excerpt with the full comment preserved in
  // action metadata (flowforgerDescription), so long comments are no longer an error.
  // Do not reuse the DSL031 code number.

  // Action Result Assigned to a Variable (DSL032)
  DSL032: {
    code: 'DSL032',
    severity: 'error' as DiagnosticSeverity,
    message: 'Action result cannot be assigned to a variable',
    format: (name: string) =>
      `Action call result cannot be captured in variable '${name}' — the binding is dropped and '${name}' compiles to a broken '@${name}' reference. Call the action as a statement (e.g. await ctx.http('MyAction', ...)) and reference its output with ctx.body('MyAction') or ctx.outputs('MyAction').`,
  },
  // Invalid Power Automate Expression in ctx.eval (DSL033)
  DSL033: {
    code: 'DSL033',
    severity: 'error' as DiagnosticSeverity,
    message: 'Invalid Power Automate expression',
    format: (detail: string) => `Invalid Power Automate expression: ${detail}`,
  },

  // Unknown Expression Function in ctx.eval (DSL034)
  DSL034: {
    code: 'DSL034',
    severity: 'warning' as DiagnosticSeverity,
    message: "Unknown expression function: '{0}'",
    format: (name: string) =>
      `'${name}' is not a known expression function (engine or cloud). Check for typos.`,
  },

  // @action tag value that Power Automate refuses as an action name (DSL035)
  DSL035: {
    code: 'DSL035',
    severity: 'error' as DiagnosticSeverity,
    message: "Invalid action name in @action: '{0}'",
    format: (name: string, parts: string) =>
      `@action name '${name}' contains ${parts}. Power Automate rejects an action name with "@{", a control character ` +
      `or any of < > % & \\ ? / on save. The name is the rest of the @action line, so a note written after it becomes ` +
      `part of the name: put the note on its own line or in a // comment above.`,
  },

  // DSL036 (comment starting with "@") is retired, like DSL035's old meaning ("@{...}" in any
  // comment): the cloud saves a description with "@{...}" or a leading "@" as is
  // (conformance/save-rules/descriptions.mjs). Do not reuse the DSL036 code number.

  // Response / Terminate inside a loop (DSL037)
  DSL037: {
    code: 'DSL037',
    severity: 'error' as DiagnosticSeverity,
    message: "'{0}' cannot be inside a loop",
    format: (method: string, loop: string) =>
      `ctx.${method}() cannot be inside a ${loop}. Power Automate rejects the flow on save ` +
      `("... has type '${method === 'response' ? 'Response' : 'Terminate'}' that could not be nested under an action of type 'foreach'"): ` +
      `Response and Terminate are not allowed inside foreach or until loops at any depth. ` +
      (method === 'response'
        ? `Collect the result in a variable inside the loop and call ctx.response() once after the loop.`
        : `Set a flag variable inside the loop and call ctx.terminate() after it, or filter the items before the loop.`),
  },

  // Response with a trigger that runs on a recurrence (DSL038)
  DSL038: {
    code: 'DSL038',
    severity: 'error' as DiagnosticSeverity,
    message: 'ctx.response() cannot be used with a recurring trigger',
    format: (trigger: string) =>
      `ctx.response() cannot be used with ${trigger === 'ConnectorTrigger' ? 'a polling @ConnectorTrigger (one with a recurrence)' : `@${trigger}`}. ` +
      `Power Automate rejects the flow on save ("The workflow with 'Response' action type should not have triggers with 'recurrence' property defined"). ` +
      `Remove the response (there is no caller to respond to) or use @HttpTrigger, @ManualTrigger or a webhook trigger.`,
  },

  // Definition limits (DSL039-DSL042) — learn.microsoft.com/power-automate/limits-and-config
  DSL039: {
    code: 'DSL039',
    severity: 'error' as DiagnosticSeverity,
    message: 'Action name exceeds 80 characters',
    format: (name: string, length: string) =>
      `Action name '${name}' is ${length} characters; Power Automate limits trigger and action names to 80 characters.`,
  },
  DSL040: {
    code: 'DSL040',
    severity: 'error' as DiagnosticSeverity,
    message: 'Flow exceeds 500 actions',
    format: (count: string) =>
      `Flow declares ${count} actions; Power Automate limits a flow to 500 actions. Move part of the logic into a child flow.`,
  },
  DSL041: {
    code: 'DSL041',
    severity: 'error' as DiagnosticSeverity,
    message: 'Switch exceeds 25 cases',
    format: (count: string) =>
      `Switch has ${count} cases; Power Automate limits a Switch to 25 cases. Split it into nested switches or use a lookup object.`,
  },
  DSL042: {
    code: 'DSL042',
    severity: 'error' as DiagnosticSeverity,
    message: 'Flow exceeds 250 variables',
    format: (count: string) =>
      `Flow declares ${count} variables; Power Automate limits a flow to 250 variables. Group related values into one object variable.`,
  },

  // Invalid value inside a JSDoc annotation (DSL043)
  DSL043: {
    code: 'DSL043',
    severity: 'error' as DiagnosticSeverity,
    message: 'Invalid @{0} value',
    format: (annotation: string, detail: string) => `Invalid @${annotation} value: ${detail}`,
  },

  // Response kind does not match the trigger (DSL044)
  DSL044: {
    code: 'DSL044',
    severity: 'warning' as DiagnosticSeverity,
    message: "Response kind '{0}' does not match the trigger",
    format: (kind: string, expected: string, actual: string) =>
      `ctx.response() with kind '${kind}' pairs with ${expected}, but this flow uses ${actual}. The maker portal will not offer this combination.`,
  },

  // @RecurrenceTrigger options (DSL045) and schedule (DSL046)
  DSL045: {
    code: 'DSL045',
    severity: 'error' as DiagnosticSeverity,
    message: 'Invalid @RecurrenceTrigger option',
    format: (detail: string) => `Invalid @RecurrenceTrigger option: ${detail}`,
  },
  DSL046: {
    code: 'DSL046',
    severity: 'error' as DiagnosticSeverity,
    message: 'Invalid @RecurrenceTrigger schedule',
    format: (detail: string) => `Invalid @RecurrenceTrigger schedule: ${detail} Power Automate rejects the flow on save.`,
  },

  // Flow variable changed inside a foreach that runs in parallel in the cloud (DSL047)
  DSL047: {
    code: 'DSL047',
    severity: 'warning' as DiagnosticSeverity,
    message: "Variable '{0}' is changed inside a parallel loop",
    format: (variable: string, loop: string, change: string) =>
      `'${variable}' is ${change} inside '${loop}', which Power Automate runs in parallel (up to 20 items at a time) ` +
      `while a local run takes one item at a time, so the result can differ after deploy. ` +
      `Add @runtimeConfig {"concurrency":{"repetitions":1}} to the loop to run it one item at a time, ` +
      `or build the result with ctx.select() / ctx.filterArray() instead of a variable.`,
  },

  // Reads an action that is not on its runAfter path (DSL048)
  DSL048: {
    code: 'DSL048',
    severity: 'error' as DiagnosticSeverity,
    message: "'{0}' is not on the runAfter path of '{1}'",
    format: (reader: string, read: string, why: string, fix: string) =>
      reader === read
        ? `'${reader}' reads its own outputs. Power Automate rejects the flow on save ("The action cannot reference itself").`
        : `${reader} reads '${read}', but ${why}. Power Automate rejects the flow on save ` +
          `("Action '${read}' must either be in 'runAfter' path or within a scope action on the 'runAfter' path"): ` +
          `an action can read only actions that finish before it on its @runAfter chain, or on the chain of a block enclosing it, ` +
          `including anything nested inside them. ${fix}`,
  },

  // A reference function without a usable name in ctx.eval (DSL049)
  DSL049: {
    code: 'DSL049',
    severity: 'error' as DiagnosticSeverity,
    message: "'{0}' needs the name of an action, loop or variable",
    format: (cloudMessage: string) =>
      `${cloudMessage} Power Automate rejects the flow on save: pass the name as text, e.g. body('Get_items').`,
  },

  // A call with a number of arguments the function does not take, in ctx.eval (DSL050)
  DSL050: {
    code: 'DSL050',
    severity: 'warning' as DiagnosticSeverity,
    message: "'{0}' is called with the wrong number of arguments",
    format: (cloudMessage: string) => `${cloudMessage} Power Automate saves the flow, but this fails when it runs.`,
  },

  // TypeScript syntax (DSL051)
  DSL051: {
    code: 'DSL051',
    severity: 'error' as DiagnosticSeverity,
    message: 'TypeScript syntax error: {0}',
    format: (tsMessage: string) => `TypeScript syntax error: ${tsMessage}`,
  },

  // A connector parameter the cloud operation does not define (DSL052)
  DSL052: {
    code: 'DSL052',
    severity: 'error' as DiagnosticSeverity,
    message: "The cloud operation does not define the parameter '{0}'",
    format: (cloudMessage: string) => cloudMessage,
  },

  // ctx.eval('@…') inside another expression (DSL053)
  DSL053: {
    code: 'DSL053',
    severity: 'error' as DiagnosticSeverity,
    message: "ctx.eval('@…') inside {0}",
    format: (where: string, access?: string) =>
      access
        ? `A property or method access on ctx.eval('@…') compiles to a broken value: "@@body('X')?['a']", which Power Automate saves as that literal text and never evaluates, ` +
          `or "@length(@body('X'))", which it refuses to save. ctx.eval returns its text as written, so it is only for a whole value. ` +
          `Put the access inside the eval text (ctx.eval(\`@body('X')?['a']\`)) or use typed helpers (ctx.body('X')?.a).`
        : `ctx.eval('@…') inside ${where} puts an '@' inside the compiled expression (for example "@{@if(...)}" or "@concat(@length(...))"), ` +
          `which Power Automate refuses to save ("the string character '@' at position '0' is not expected"). ` +
          `ctx.eval returns its text as written, so it is only for a whole value. Inside another expression use typed helpers, ` +
          `for example \`\${ctx.if(ctx.empty(x), '-', x.join(', '))}\`, or write the whole value as one ctx.eval.`,
  },

  // A variable update whose value reads the variable itself (DSL054)
  DSL054: {
    code: 'DSL054',
    severity: 'error' as DiagnosticSeverity,
    message: "'{0}' is updated with a value that reads '{0}'",
    format: (name: string, fix: string) =>
      `'${name}' is updated with a value that reads '${name}' itself. Power Automate refuses to save the flow ` +
      `("Self reference is not supported when updating the value of variable '${name}'"). ${fix}`,
  },

  // A flow description over 1024 characters (DSL055)
  DSL055: {
    code: 'DSL055',
    severity: 'warning' as DiagnosticSeverity,
    message: 'The flow description is longer than 1024 characters',
    format: (irMessage: string) => irMessage,
  },
} as const;

/**
 * Get a diagnostic code by its ID.
 */
export function getDiagnosticCode(code: keyof typeof DiagnosticCodes): DiagnosticCode {
  return DiagnosticCodes[code];
}

/**
 * Format a diagnostic message with parameters.
 */
export function formatDiagnosticMessage(
  code: keyof typeof DiagnosticCodes,
  ...args: string[]
): string {
  const diagnostic = DiagnosticCodes[code];
  if (diagnostic.format) {
    // Apply the format function with the provided arguments
    return (diagnostic.format as (...args: string[]) => string)(...args);
  }
  return diagnostic.message;
}

/**
 * Get all diagnostic codes as an array.
 */
export function getAllDiagnosticCodes(): DiagnosticCode[] {
  return Object.values(DiagnosticCodes);
}
