/**
 * A ctx action call with a required argument left out (`ctx.compose('X', )`, `ctx.select('S')`)
 * fails the transform with the call's position and text (FF-10). The argument helpers of the
 * action collector read `args[1]` without checking it, so every such call crashed with
 * "TypeError: Cannot read properties of undefined (reading 'getKind')", which named neither the
 * call nor the line. Optional arguments (Response's status code) are checked before the helpers
 * are called and keep working.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { transformCode } from '../src/transformer/index.js';
import { resetIdCounter } from '../src/utils/id-generator.js';

const flow = (body: string) => `
  @Flow('Missing')
  class Missing {
    @HttpTrigger({ method: 'POST' })
    trigger() {}
    @Action()
    async run(ctx: FlowContext) {
      ${body}
    }
    constructor(ctx: FlowContext) { ctx.flow.parameters = {}; }
  }
`;

const transformError = (body: string): Error => {
  try {
    transformCode(flow(body), 'missing.ff.ts');
  } catch (e) {
    return e as Error;
  }
  assert.fail(`expected the transform to fail for: ${body}`);
};

beforeEach(() => resetIdCounter());

describe('a ctx action call with a missing argument', () => {
  const calls = [
    `await ctx.compose('X', );`,
    `await ctx.compose('X');`,
    `await ctx.terminate('Stop');`,
    `await ctx.parseJson('P');`,
    `await ctx.select('S');`,
    `await ctx.filter('F');`,
    `await ctx.join('J');`,
    `await ctx.http('H');`,
    `await ctx.callWorkflow('C');`,
    `await ctx.connectors.sharepoint.GetItems('G');`,
  ];
  for (const call of calls) {
    it(`fails with the call's position and text: ${call}`, () => {
      const err = transformError(call);
      assert.ok(!(err instanceof TypeError), `a TypeError: ${err.message}`);
      assert.match(err.message, /missing\.ff\.ts:\d+:\d+/, 'names the position');
      assert.match(err.message, /is missing an argument/);
      assert.ok(err.message.includes(call.replace(/^await /, '').replace(/;$/, '')), `quotes the call: ${err.message}`);
    });
  }

  it('the position is the line of the call', () => {
    const err = transformError(`await ctx.compose('A', 1);\n      await ctx.compose('X', );`);
    // Line 1 of the source is empty (the template starts with a newline), the call is on line 9.
    assert.match(err.message, /missing\.ff\.ts:9:\d+/);
  });

  it('an optional argument left out still compiles (Response status code)', () => {
    const ir = transformCode(flow(`await ctx.response('R');`), 'missing.ff.ts') as any;
    assert.equal(ir.nodes.find((n: any) => n.name === 'R').inputs.statusCode, 200);
  });
});
