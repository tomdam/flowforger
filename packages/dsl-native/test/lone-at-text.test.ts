/**
 * A lone `@` is text, not an expression: the cloud saves `"inputs": "@"` and the run gives "@"
 * (measured, `conformance/save-rules/expressions.mjs`; the engine agrees). The generator treated
 * every string starting with `@` as an expression, so `"@"` came out as `ctx.compose('X', true)`
 * and a flow round-tripped through the DSL deployed `true` instead (FF-10; an older generator
 * wrote `ctx.compose('X', )`, which crashed the transformer).
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { parseLogicAppsToIR, resetParserIdCounter } from '../src/parser-logicapps.js';
import { generateNativeDslFromIR } from '../src/generator.js';
import { transformCode } from '../src/transformer/index.js';
import { resetIdCounter } from '../src/utils/id-generator.js';

const definitionWith = (inputs: unknown) => ({
  properties: {
    definition: {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
      triggers: { manual: { type: 'Request', kind: 'Button', inputs: { schema: {} } } },
      actions: { Out: { type: 'Compose', inputs, runAfter: {} } },
    },
  },
});

const roundTrip = (inputs: unknown) => {
  const ir = parseLogicAppsToIR(definitionWith(inputs) as any, { flowName: 'LoneAt' } as any);
  const dsl = generateNativeDslFromIR(ir as any);
  const line = dsl.split(/\r?\n/).find((l) => l.includes('ctx.compose(')) ?? '';
  const back = transformCode(dsl, 'lone-at.ff.ts') as any;
  return { line: line.trim(), value: back.nodes.find((n: any) => n.name === 'Out').inputs.value };
};

beforeEach(() => {
  resetIdCounter();
  resetParserIdCounter();
});

describe('a lone @ in generated DSL', () => {
  it('is written as the text "@" and compiles back to "@"', () => {
    const { line, value } = roundTrip('@');
    assert.equal(line, 'await ctx.compose("Out", "@");');
    assert.equal(value, '@');
  });

  it('an expression after the @ is still an expression', () => {
    const { value } = roundTrip("@concat('a', 'b')");
    assert.equal(value, "@concat('a', 'b')");
  });

  it('an escaped @@ is still text', () => {
    const { value } = roundTrip('@@x');
    assert.equal(value, '@@x');
  });
});
