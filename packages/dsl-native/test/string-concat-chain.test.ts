/**
 * A `+` chain that is a string concatenation compiles to one flat `concat(...)` (FF-9).
 *
 * `isLikelyStringExpression` did not look inside a `+` sub-chain, so in `'a' + 'b' + x` the node
 * `('a' + 'b') + x` had neither a string literal nor a string method on either side. It compiled
 * to `add(concat('a', 'b'), x)`, which fails in the cloud for strings, and `collectConcatParts`
 * stopped flattening there and transformed the whole sub-chain again, on top of the operands
 * `transformBinaryExpression` had already transformed. The work multiplied at every such node: a
 * pulled flow with a 56-term chain (`RCS_flow.ff.ts`) never finished compiling.
 */
import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { transformCode } from '../src/transformer/index.js';
import { resetIdCounter } from '../src/utils/id-generator.js';

const flow = (expr: string) => `
  @Flow('Concat')
  class Concat {
    @HttpTrigger({ method: 'POST' })
    trigger() {}
    @Action()
    async run(ctx: FlowContext) {
      await ctx.compose('Out', ${expr});
    }
    constructor(ctx: FlowContext) { ctx.flow.parameters = {}; }
  }
`;

const compiled = (expr: string): unknown => {
  const ir = transformCode(flow(expr), 'concat.ff.ts') as any;
  const out = ir.nodes.find((n: any) => n.name === 'Out');
  return out.inputs?.value ?? out.inputs;
};

/** `'a<i>' + 'b<i>' + ctx.body('X')?.['v<i>']`, `groups` times, then `+ 'z'`: the RCS_flow.ff.ts shape. */
const chain = (groups: number): string => {
  const parts: string[] = [];
  for (let i = 0; i < groups; i++) parts.push(`'a${i}'`, `'b${i}'`, `ctx.body('X')?.['v${i}']`);
  parts.push(`'z'`);
  return parts.join(' + ');
};

beforeEach(() => resetIdCounter());

describe('string + chains', () => {
  it('a value after two string literals is concatenated, not added', () => {
    assert.equal(compiled(chain(1)), "@concat('a0', 'b0', body('X')?['v0'], 'z')");
  });

  it('two values in a row after a string are concatenated', () => {
    assert.equal(
      compiled(`'Name: ' + ctx.body('U')?.['first'] + ctx.body('U')?.['last'] + '.'`),
      "@concat('Name: ', body('U')?['first'], body('U')?['last'], '.')",
    );
  });

  it('a parenthesised string sub-chain counts as a string', () => {
    assert.equal(
      compiled(`('x' + ctx.body('U')?.['a']) + ctx.body('U')?.['b']`),
      "@concat('x', body('U')?['a'], body('U')?['b'])",
    );
  });

  it('numbers added before the first string stay an add, as in JavaScript', () => {
    assert.equal(compiled(`(1 + 2) + 'a'`), "@concat(add(1, 2), 'a')");
  });

  it('two values with no string anywhere stay an add', () => {
    assert.equal(compiled(`ctx.body('A')?.['n'] + ctx.body('B')?.['n']`), "@add(body('A')?['n'], body('B')?['n'])");
  });

  it('a long chain compiles in linear time', () => {
    // 61 groups = 184 terms. Before the fix 12 groups took 2.5 s and every group tripled it.
    const t0 = performance.now();
    const out = compiled(chain(61)) as string;
    const ms = performance.now() - t0;
    assert.ok(out.startsWith("@concat('a0', 'b0', body('X')?['v0'], 'a1'"), out.slice(0, 80));
    assert.ok(!out.includes('add('), 'no add() inside a string chain');
    assert.ok(ms < 5000, `took ${ms.toFixed(0)} ms`);
  });
});
