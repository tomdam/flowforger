import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { transformCode } from '@flowforger/dsl-native';
import { emitLogicAppsJson } from '@flowforger/emitter-logicapps';
import { getDiagnostics } from '@flowforger/dsl-language-service';
import { validateFlowIR, validateLogicApps } from '@flowforger/validator';
import { run } from '@flowforger/engine';

// Three patterns that validated, compiled and ran locally (CLI 0.5.4) while Power Automate refused
// to save the flow, end to end: the DSL diagnostics, the IR check and the Logic Apps JSON check
// must each report them, and the forms that replace them must be clean on all three.
//
//   1. ctx.eval('@…') inside a template literal → "@{@if(...)}" (TemplateValidationError: "the
//      string character '@' at position '0' is not expected")
//   2. a Set variable whose value reads the variable → "Self reference is not supported when
//      updating the value of variable 'acc'"
//   3. $select on SharePoint GetItems → WorkflowOperationParametersExtraParameter
//
// The cloud's verdicts: conformance/save-rules/expressions.mjs (at-*), structure.mjs (self-*) and
// connector-params.mjs.

const flowOf = (body: string[]) =>
  [
    `@Flow({ name: "Probe" })`,
    `class Probe {`,
    `  @ManualTrigger()`,
    `  trigger() {}`,
    ``,
    `  @Action()`,
    `  async run(ctx: FlowContext) {`,
    ...body.map((l) => `    ${l}`),
    `  }`,
    ``,
    `  constructor(ctx: FlowContext) {`,
    `    ctx.flow.metadata = {`,
    `      "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",`,
    `      contentVersion: "1.0.0.0",`,
    `      schemaVersion: "1.0.0.0"`,
    `    };`,
    `    ctx.flow.parameters = {`,
    `      "$authentication": { type: "SecureObject", defaultValue: {} },`,
    `      "$connections": { type: "Object", defaultValue: {} }`,
    `    };`,
    `    ctx.flow.connectionReferences = {`,
    `      shared_sharepointonline: { runtimeSource: "embedded", connection: { connectionReferenceLogicalName: "x" }, api: { name: "shared_sharepointonline" } }`,
    `    };`,
    `  }`,
    `}`,
    ``,
  ].join('\n');

const PROBE = flowOf([
  `let acc: any[] = [];`,
  `await ctx.compose("Items", ctx.json('["a","b"]'));`,
  'await ctx.compose("Text", `Names: ${ctx.eval(`@if(empty(outputs(\'Items\')), \'-\', join(outputs(\'Items\'), \', \'))`)}`);',
  `/** @action Set_acc */`,
  'acc = ctx.eval(`@union(variables(\'acc\'), outputs(\'Items\'))`);',
  `await ctx.connectors.sharepoint.GetItems("Get_tasks", {`,
  `  dataset: "https://contoso.sharepoint.com/sites/Team",`,
  `  table: "11111111-2222-3333-4444-555555555555",`,
  `  $select: "Title,Status",`,
  `});`,
]);

const CORRECTED = flowOf([
  `let acc: any[] = [];`,
  `await ctx.compose("Items", ctx.json('["a","b"]'));`,
  'await ctx.compose("Text", `Names: ${ctx.if(ctx.empty(ctx.outputs(\'Items\')), \'-\', ctx.outputs(\'Items\').join(\', \'))}`);',
  'await ctx.compose("Merged_acc", ctx.eval(`@union(variables(\'acc\'), outputs(\'Items\'))`));',
  `/** @action Set_acc */`,
  `acc = ctx.outputs('Merged_acc');`,
  `await ctx.connectors.sharepoint.GetItems("Get_tasks", {`,
  `  dataset: "https://contoso.sharepoint.com/sites/Team",`,
  `  table: "11111111-2222-3333-4444-555555555555",`,
  `  view: "22222222-3333-4444-5555-666666666666",`,
  `});`,
]);

const errorCodes = (issues: Array<{ level: string; code: string }>) => issues.filter((i) => i.level === 'error').map((i) => i.code).sort();

describe('the three "passes locally, refused by the cloud on save" patterns', () => {
  it('the .ff.ts: one DSL error per pattern', () => {
    const errors = getDiagnostics(PROBE).filter((d) => d.severity === 'error');
    assert.deepEqual(errors.map((d) => d.code).sort(), ['DSL052', 'DSL053', 'DSL054']);
    const byCode = (code: string) => errors.find((d) => d.code === code)!;
    assert.match(byCode('DSL053').message, /inside a template literal/);
    assert.match(byCode('DSL053').message, /typed helpers/);
    assert.match(byCode('DSL054').message, /Self reference is not supported when updating the value of variable 'acc'/);
    assert.match(byCode('DSL054').message, /ctx\.compose\('New_acc'/);
    assert.match(byCode('DSL052').message, /does not define the parameter '\$select'/);
  });

  it('the IR: one error per pattern', async () => {
    const ir = await transformCode(PROBE);
    assert.deepEqual(errorCodes(validateFlowIR(ir).issues), ['CONNECTOR_PARAM_UNDEFINED', 'EXPR_NESTED_AT', 'VARIABLE_SELF_REFERENCE']);
  });

  it('the compiled Logic Apps JSON: one error per pattern', async () => {
    const json = emitLogicAppsJson(await transformCode(PROBE));
    const definition = (json as any).properties.definition;
    assert.equal(definition.actions.Text.inputs, "Names: @{@if(empty(outputs('Items')), '-', join(outputs('Items'), ', '))}");
    const issues = validateLogicApps(json).issues;
    assert.deepEqual(errorCodes(issues), ['CONNECTOR_PARAM_UNDEFINED', 'EXPR_NESTED_AT', 'VARIABLE_SELF_REFERENCE']);
    assert.match(issues.find((i) => i.code === 'EXPR_NESTED_AT')!.message, /the string character '@' at position '0' is not expected/);
  });

  it('the local run fails where the cloud would refuse the save', async () => {
    const ir = await transformCode(PROBE);
    const result = await run(ir, { input: {} });
    const text = result.trace.find((t) => t.name === 'Text')!;
    assert.equal(text.status, 'Failed');
    assert.equal(result.status, 'Failed');
  });

  it('the corrected forms are clean in the DSL, the IR and the JSON', async () => {
    assert.deepEqual(getDiagnostics(CORRECTED).filter((d) => d.severity === 'error'), []);
    const ir = await transformCode(CORRECTED);
    assert.deepEqual(errorCodes(validateFlowIR(ir).issues), []);
    const json = emitLogicAppsJson(ir);
    const actions = (json as any).properties.definition.actions;
    assert.equal(actions.Text.inputs, "Names: @{if(empty(outputs('Items')), '-', join(outputs('Items'),', '))}");
    assert.equal(actions.Set_acc.inputs.value, "@outputs('Merged_acc')");
    assert.deepEqual(errorCodes(validateLogicApps(json).issues), []);
  });

  it('the corrected Text and Set_acc run locally', async () => {
    const ir = await transformCode(CORRECTED);
    // The SharePoint action needs a connector; mock it.
    const result = await run(ir, { input: {}, mocks: { Get_tasks: { statusCode: 200, body: { value: [] } } } });
    const out = (name: string) => result.trace.find((t) => t.name === name)!;
    assert.equal(out('Text').outputs, 'Names: a, b');
    assert.deepEqual(out('Set_acc').outputs, ['a', 'b']);
    assert.equal(result.status, 'Succeeded');
  });
});
