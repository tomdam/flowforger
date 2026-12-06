import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateFlowIR, validateLogicApps, type ValidationIssue } from '../index.js';
import type { FlowIR } from '@flowforger/ir';

// Two things the cloud refuses to save that the validator used to pass:
//
//   VARIABLE_SELF_REFERENCE — Set / Append to array / Append to string / Increment / Decrement
//     variable whose value reads the variable it changes ("Self reference is not supported when
//     updating the value of variable 'x'."); conformance/save-rules/structure.mjs, the self-* cases.
//   EXPR_NESTED_AT — an '@' inside an expression ("The template language expression '…' is not
//     valid: the string character '@' at position 'N' is not expected.");
//     conformance/save-rules/expressions.mjs, the at-* cases.
//
// save-rules.test.ts replays the cloud's verdicts on Logic Apps JSON; these tests cover the Flow IR
// shape, the messages, and the IR If condition, which is not deployed as written.

const TRIGGER = { id: 'trg_1', type: 'trigger', name: 'manual', kind: 'manual', inputs: {} };
const irFlow = (...nodes: any[]): FlowIR => ({ name: 'T', nodes: [TRIGGER, ...nodes] }) as unknown as FlowIR;
const init = (name: string, type: string, value: unknown) => ({ id: `act_init_${name}`, type: 'action', kind: 'initializevariable', name: `Initialize_${name}`, inputs: { variableName: name, variableType: type, value } });
const varAction = (kind: string, name: string, variable: string, value: unknown) => ({ id: `act_${name}`, type: 'action', kind, name, inputs: { name: variable, value } });
const compose = (name: string, value: unknown) => ({ id: `act_${name}`, type: 'action', kind: 'compose', name, inputs: { value } });

function laFlow(actions: Record<string, unknown>) {
  return {
    properties: {
      connectionReferences: {},
      definition: {
        $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
        contentVersion: '1.0.0.0',
        parameters: { $connections: { type: 'Object', defaultValue: {} }, $authentication: { type: 'SecureObject', defaultValue: {} } },
        triggers: { manual: { type: 'Request', kind: 'Button', inputs: { schema: { type: 'object', properties: {}, required: [] } } } },
        actions,
      },
    },
  };
}

const only = (issues: ValidationIssue[], code: string) => issues.filter((i) => i.code === code);
const errors = (issues: ValidationIssue[]) => issues.filter((i) => i.level === 'error').map((i) => i.code);

describe('VARIABLE_SELF_REFERENCE — a variable update that reads its own variable', () => {
  it('IR: Set acc to union(acc, …) → error naming the cloud message and the compose fix', () => {
    const issues = validateFlowIR(
      irFlow(init('acc', 'array', []), compose('Items', "@json('[1]')"), varAction('setvariable', 'Set_acc', 'acc', "@union(variables('acc'), outputs('Items'))")),
    ).issues;
    const found = only(issues, 'VARIABLE_SELF_REFERENCE');
    assert.equal(found.length, 1);
    assert.equal(found[0].level, 'error');
    assert.match(found[0].message, /'Set_acc' updates variable 'acc' with a value that reads variables\('acc'\)/);
    assert.match(found[0].message, /Self reference is not supported when updating the value of variable 'acc'/);
    assert.match(found[0].message, /Compute the new value in a Compose action first/);
    assert.match(found[0].message, /x\.push\(item\)/);
    assert.deepEqual(errors(issues), ['VARIABLE_SELF_REFERENCE']);
  });

  it('IR: Append to array / string, Increment and Decrement are refused too', () => {
    for (const [kind, type, value] of [
      ['appendtoarrayvariable', 'array', "@length(variables('v'))"],
      ['appendtoarrayvariable', 'array', { n: "@length(variables('v'))" }],
      ['appendtostringvariable', 'string', "@{variables('v')}!"],
      ['incrementvariable', 'integer', "@variables('v')"],
      ['decrementvariable', 'integer', "@variables('v')"],
    ] as const) {
      const issues = validateFlowIR(irFlow(init('v', type, type === 'integer' ? 1 : type === 'array' ? [] : ''), varAction(kind, 'Update', 'v', value))).issues;
      assert.deepEqual(errors(issues), ['VARIABLE_SELF_REFERENCE'], `${kind} ${JSON.stringify(value)}`);
      assert.match(only(issues, 'VARIABLE_SELF_REFERENCE')[0].message, /in a Compose action first/);
    }
  });

  it('IR: the reference counts at any depth and names ignore case', () => {
    for (const value of [
      { a: { b: "@variables('v')" } },
      [{ n: "@length(variables('v'))" }],
      "@createArray(1, 2)[length(variables('v'))]",
      "text @{variables('V')} text",
    ]) {
      const issues = validateFlowIR(irFlow(init('v', 'array', []), varAction('setvariable', 'Set_v', 'V', value))).issues;
      assert.deepEqual(errors(issues), ['VARIABLE_SELF_REFERENCE'], JSON.stringify(value));
    }
  });

  it('IR: one issue per action, however often the value reads the variable', () => {
    const issues = validateFlowIR(irFlow(init('v', 'integer', 1), varAction('setvariable', 'Set_v', 'v', "@add(variables('v'), variables('v'))"))).issues;
    assert.equal(only(issues, 'VARIABLE_SELF_REFERENCE').length, 1);
  });

  it('IR: what the cloud saves → no issue', () => {
    const clean = [
      // another variable
      irFlow(init('v', 'array', []), init('w', 'array', []), varAction('setvariable', 'Set_v', 'v', "@variables('w')")),
      // the name only inside a string literal, as plain text, or escaped
      irFlow(init('v', 'string', ''), varAction('setvariable', 'Set_v', 'v', "@concat('variables(''v'')')")),
      irFlow(init('v', 'string', ''), varAction('setvariable', 'Set_v', 'v', "variables('v')")),
      irFlow(init('v', 'string', ''), varAction('setvariable', 'Set_v', 'v', "@@variables('v')")),
      // the fix: a Compose computes the value, the variable takes its output
      irFlow(init('v', 'array', []), compose('Merged', "@union(variables('v'), createArray(1))"), varAction('setvariable', 'Set_v', 'v', "@outputs('Merged')")),
      // Initialize variable is not checked by the cloud
      irFlow(init('v', 'integer', "@variables('v')")),
      // a plain increment
      irFlow(init('v', 'integer', 0), varAction('incrementvariable', 'Inc', 'v', 1)),
    ];
    for (const flow of clean) assert.deepEqual(errors(validateFlowIR(flow).issues), [], JSON.stringify(flow.nodes.at(-1)));
  });

  it('Logic Apps JSON: the same rule, with the path of the value', () => {
    const issues = validateLogicApps(
      laFlow({
        Init: { type: 'InitializeVariable', inputs: { variables: [{ name: 'acc', type: 'array', value: [] }] }, runAfter: {} },
        Set_acc: { type: 'SetVariable', inputs: { name: 'acc', value: "@union(variables('acc'), createArray(1))" }, runAfter: { Init: ['Succeeded'] } },
      }),
    ).issues;
    assert.deepEqual(errors(issues), ['VARIABLE_SELF_REFERENCE']);
    assert.equal(only(issues, 'VARIABLE_SELF_REFERENCE')[0].path, 'definition.actions.Set_acc.inputs.value');
  });
});

describe("EXPR_NESTED_AT — an '@' inside an expression", () => {
  it('IR: @{@…} from ctx.eval in a template literal → error with the cloud message and the fix', () => {
    const issues = validateFlowIR(irFlow(compose('Items', "@json('[1]')"), compose('Text', "Names: @{@if(empty(outputs('Items')), '-', join(outputs('Items'), ', '))}"))).issues;
    const found = only(issues, 'EXPR_NESTED_AT');
    assert.equal(found.length, 1);
    assert.equal(found[0].level, 'error');
    assert.match(found[0].message, /an '@' starts an expression and cannot appear inside one/);
    assert.match(found[0].message, /The template language expression '@if\(empty\(outputs\('Items'\)\), '-', join\(outputs\('Items'\), ', '\)\)' is not valid: the string character '@' at position '0' is not expected\./);
    assert.match(found[0].message, /ctx\.eval\('@…'\) inside a template literal or a ctx helper; use typed helpers/);
    assert.deepEqual(errors(issues), ['EXPR_NESTED_AT']);
  });

  it("IR: an '@' before an argument or an index, in any value", () => {
    for (const value of ["@concat('a', @length(createArray(1)))", "@concat(@'a', 'b')", '@createArray(1, 2)[@add(0, 1)]', "x @{concat(@concat('a'))} y", "x @{ @concat('a')} y", { a: ["@concat(@concat('a'))"] }]) {
      assert.deepEqual(errors(validateFlowIR(irFlow(compose('A', value))).issues), ['EXPR_NESTED_AT'], JSON.stringify(value));
    }
  });

  it('IR: one issue per expression', () => {
    const issues = validateFlowIR(irFlow(compose('A', "@concat(@concat('a'), @concat('b'))"))).issues;
    assert.equal(only(issues, 'EXPR_NESTED_AT').length, 1);
  });

  it("IR: an '@' that is text, or the forms the cloud accepts → no issue", () => {
    for (const value of ["@concat('a@b.c', '@x')", "x @{concat('@concat(1)')} y", "@ concat('a')", "@'text'", '@@concat(@x)', "x @@{concat('a')} y", 'x @@{ y', 'x @@{not an expression} y', 'someone@example.com']) {
      assert.deepEqual(errors(validateFlowIR(irFlow(compose('A', value))).issues), [], value);
    }
  });

  it('IR: an If condition may start an operand with @ — the emitter deploys the operands separately', () => {
    const ifNode = (condition: string) => ({ id: 'if_1', type: 'if', name: 'Check', condition, actions: [compose('Yes', 1)], elseActions: [] });
    const flow = (condition: string) => irFlow(compose('Items', "@json('[1]')"), ifNode(condition));
    for (const condition of [
      "@greater(@length(outputs('Items')), 1)",
      "@or(equals(@first(outputs('Items')), 'a'), @empty(outputs('Items')))",
      "@not(@equals(@length(outputs('Items')), 2))",
      "@contains(@outputs('Items'), 'a')",
    ]) {
      assert.deepEqual(errors(validateFlowIR(flow(condition)).issues), [], condition);
    }
    for (const condition of [
      // below an operand
      "@greater(length(@outputs('Items')), 1)",
      // a function the emitter keeps as one expression string
      "@empty(@outputs('Items'))",
    ]) {
      assert.deepEqual(errors(validateFlowIR(flow(condition)).issues), ['EXPR_NESTED_AT'], condition);
    }
  });

  it('IR: an Until condition is deployed as written, so nothing is allowed there', () => {
    const issues = validateFlowIR(
      irFlow(init('n', 'integer', 0), {
        id: 'du_1',
        type: 'dountil',
        name: 'Loop',
        condition: "@greater(@length(createArray(1)), variables('n'))",
        limit: { count: 5, timeout: 'PT1H' },
        actions: [varAction('incrementvariable', 'Inc', 'n', 1)],
      }),
    ).issues;
    assert.deepEqual(errors(issues), ['EXPR_NESTED_AT']);
  });

  it('Logic Apps JSON: an If expression string is deployed as written', () => {
    const issues = validateLogicApps(
      laFlow({
        Check: { type: 'If', expression: '@greater(@length(createArray(1)), 1)', actions: {}, else: { actions: {} }, runAfter: {} },
      }),
    ).issues;
    assert.deepEqual(errors(issues), ['EXPR_NESTED_AT']);
  });
});
