import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../index.js';
import { evalExpression, evaluateParams } from '../expressions.js';
import { makeExprContext } from './expr-fixtures.js';
import type { FlowIR, Node } from '@flowforger/ir';

// An '@' starts an expression and is not part of one. The cloud refuses to save a flow with an
// '@' before an argument or anywhere inside @{...} ("The template language expression '…' is not
// valid: the string character '@' at position 'N' is not expected."; measured by
// conformance/save-rules/expressions.mjs, the at-* cases). The engine used to read past it, so a
// flow with `${ctx.eval('@…')}` in a template literal ran locally and then failed to save.

const ctx = makeExprContext();
const TRIGGER = { id: 'trg_1', name: 'manual', type: 'trigger', kind: 'manual', inputs: {} } as any;
const flow = (nodes: Node[]): FlowIR => ({ name: 'nested-at', nodes: [TRIGGER, ...nodes] });
const compose = (name: string, value: any, extra: object = {}): Node =>
  ({ id: `act_${name}`, name, type: 'action', kind: 'compose', inputs: { value }, ...extra }) as any;

describe("an '@' inside an expression fails like the cloud's save", () => {
  it('@{@call} inside text', () => {
    assert.throws(
      () => evaluateParams("Names: @{@concat('a', 'b')}", ctx),
      /The template language expression '@concat\('a', 'b'\)' is not valid: the string character '@' at position '0' is not expected\./,
    );
  });

  it('@{@call} as the whole value, and with a space before the @', () => {
    assert.throws(() => evaluateParams("@{@concat('a')}", ctx), /at position '0' is not expected/);
    assert.throws(() => evaluateParams("x @{ @concat('a')} y", ctx), /' @concat\('a'\)' is not valid: the string character '@' at position '1'/);
  });

  it("an '@' before an argument or an index", () => {
    assert.throws(
      () => evalExpression("@concat(@concat('a'), 'b')", ctx),
      /The template language expression 'concat\(@concat\('a'\), 'b'\)' is not valid: the string character '@' at position '7' is not expected\./,
    );
    assert.throws(() => evalExpression("@concat(@'a', 'b')", ctx), /at position '7' is not expected/);
    assert.throws(() => evalExpression('@createArray(1, 2)[@add(0, 1)]', ctx), /at position '18' is not expected/);
  });

  it("an '@' inside a string literal is text", () => {
    assert.equal(evalExpression("@concat('a@b.c', ' @x')", ctx), 'a@b.c @x');
    assert.equal(evaluateParams("to @{concat('@concat(1)')}", ctx), 'to @concat(1)');
  });

  it("the '@' forms the cloud accepts still evaluate", () => {
    assert.equal(evalExpression("@ concat('a')", ctx), 'a');
    assert.equal(evalExpression("@'text'", ctx), 'text');
    assert.equal(evaluateParams('a@@{b}', ctx), 'a@{b}');
    assert.equal(evaluateParams('x @@{ y', ctx), 'x @{ y');
    assert.equal(evaluateParams('@@notAnExpression', ctx), '@notAnExpression');
  });

  it("an If condition may start an operand with '@': the emitter deploys the operands separately", () => {
    assert.equal(evalExpression('@not(@equals(1, 2))', ctx, 'condition'), true);
    assert.equal(evalExpression('@greater(@length(createArray(1, 2)), 1)', ctx, 'condition'), true);
    assert.equal(evalExpression("@or(equals(@first(createArray('a')), 'a'), @empty(''))", ctx, 'condition'), true);
    // below an operand the '@' is deployed as written
    assert.throws(() => evalExpression('@greater(length(@createArray(1, 2)), 1)', ctx, 'condition'), /at position '15' is not expected/);
    // a function the emitter does not take apart keeps its arguments as written
    assert.throws(() => evalExpression("@empty(@concat('a'))", ctx, 'condition'), /at position '6' is not expected/);
    // and outside a condition nothing is taken apart
    assert.throws(() => evalExpression('@not(@equals(1, 2))', ctx), /at position '4' is not expected/);
  });

  it('a Compose with @{@…} fails BadRequest / InvalidTemplate; an If with @-led operands runs', async () => {
    const result = await run(
      flow([
        compose('Items', "@json('[\"a\",\"b\"]')"),
        {
          id: 'if_1',
          name: 'Many',
          type: 'if',
          condition: "@greater(@length(outputs('Items')), 1)",
          actions: [compose('Yes', 1)],
          elseActions: [],
        } as any,
        compose('Text', "Names: @{@join(outputs('Items'), ', ')}"),
        compose('Probe', "@actions('Text')", { runAfter: { Text: ['Failed'] } }),
      ]),
      { input: {} },
    );
    const byName = (name: string) => result.trace.find((t) => t.name === name)!;
    assert.equal(byName('Many').status, 'Succeeded');
    assert.equal(byName('Text').status, 'Failed');
    const record = byName('Probe').outputs;
    assert.equal(record.code, 'BadRequest');
    assert.equal(record.error.code, 'InvalidTemplate');
    assert.match(record.error.message, /the string character '@' at position '0' is not expected/);
  });
});
