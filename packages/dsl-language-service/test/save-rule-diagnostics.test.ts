import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getDiagnostics } from '../src/index.js';

// DSL053 (ctx.eval('@…') inside another expression), DSL054 (a variable update that reads its own
// variable), the '@' inside a ctx.eval text (DSL033) and the hint DSL017 gives for an action call
// used as a value. The cloud's verdicts for what these compile to:
// conformance/save-rules/expressions.mjs (at-*) and structure.mjs (self-*).

/** Minimal flow with the given lines injected into the @Action method body. */
function flowWith(bodyLines: string[]): string {
  return [
    `import { Flow, ManualTrigger, Action, FlowContext } from '@flowforger/dsl-native';`,
    ``,
    `@Flow({ name: 'T' })`,
    `export class T {`,
    `  @ManualTrigger()`,
    `  async onTrigger(ctx: FlowContext) {}`,
    ``,
    `  @Action()`,
    `  async run(ctx: FlowContext) {`,
    `    let acc: any[] = [];`,
    `    let n: number = 0;`,
    `    let s: string = '';`,
    `    let o: any = {};`,
    `    let flag: boolean = false;`,
    `    await ctx.compose('Items', ctx.json('["a","b"]'));`,
    ...bodyLines.map((l) => `    ${l}`),
    `  }`,
    `}`,
    ``,
  ].join('\n');
}

const EVAL = "ctx.eval(`@first(outputs('Items'))`)";
const of = (code: string, body: string[]) => getDiagnostics(flowWith(body)).filter((d) => d.code === code);
const count = (code: string, line: string) => of(code, [line]).length;

describe("DSL053 — ctx.eval('@…') inside another expression", () => {
  it('in a template literal → error on the ctx.eval call', () => {
    const line = 'await ctx.compose("Text", `Names: ${' + EVAL + '}`);';
    const d = of('DSL053', [line]);
    assert.equal(d.length, 1);
    assert.equal(d[0].severity, 'error');
    assert.match(d[0].message, /inside a template literal/);
    assert.match(d[0].message, /"@\{@if\(\.\.\.\)\}"/);
    assert.match(d[0].message, /the string character '@' at position '0' is not expected/);
    assert.match(d[0].message, /typed helpers/);
    assert.equal(d[0].range.start.line, 15);
    assert.equal(d[0].range.start.character, 4 + line.indexOf('ctx.eval'));
    assert.equal(d[0].range.end.character, 4 + line.indexOf('ctx.eval') + EVAL.length);
  });

  it('as an argument of a ctx helper, an operand, a condition of ?: → error naming the place', () => {
    assert.match(of('DSL053', [`await ctx.compose("A", ctx.concat('a', ${EVAL}));`])[0].message, /inside ctx\.concat\(\.\.\.\)/);
    assert.match(of('DSL053', [`await ctx.compose("A", 'a' + ${EVAL});`])[0].message, /inside a '\+' expression/);
    assert.match(of('DSL053', [`await ctx.compose("A", !${EVAL});`])[0].message, /inside a '!' expression/);
    assert.match(of('DSL053', [`await ctx.compose("A", ${EVAL} ? 'a' : 'b');`])[0].message, /inside a conditional/);
    assert.match(of('DSL053', [`await ctx.compose("A", ${EVAL} ?? 'b');`])[0].message, /inside a '\?\?' expression/);
    assert.match(of('DSL053', [`await ctx.compose("A", ctx.braced(${EVAL}));`])[0].message, /inside ctx\.braced\(\.\.\.\)/);
    assert.equal(count('DSL053', `do { n += 1; } while (${EVAL} > n);`), 1);
  });

  it('a property or method access on it → its own message (the value becomes "@@…" text)', () => {
    for (const access of ['.x', '?.x', "['x']", "?.['x']", '.length', ".join(', ')"]) {
      const d = of('DSL053', [`await ctx.compose("A", ${EVAL}${access});`]);
      assert.equal(d.length, 1, access);
      assert.match(d[0].message, /A property or method access on ctx\.eval\('@…'\)/);
      assert.match(d[0].message, /Put the access inside the eval text/);
    }
  });

  it('as a whole value → nothing', () => {
    for (const line of [
      `await ctx.compose("A", ${EVAL});`,
      `await ctx.compose("A", (${EVAL} as any));`,
      `await ctx.compose("A", { a: ${EVAL}, b: [${EVAL}] });`,
      `s = ${EVAL};`,
      `acc.push(${EVAL});`,
      `for (const it of ${EVAL}) { await ctx.compose("A", it); }`,
      // without the '@' the text is the inside of the expression, which is what the place needs
      "await ctx.compose(\"A\", `Names: ${ctx.eval(`first(outputs('Items'))`)}`);",
      // '@@' is an escape, not an expression
      "await ctx.compose(\"A\", `${ctx.eval('@@text')}`);",
    ]) {
      assert.equal(count('DSL053', line), 0, line);
    }
  });

  it('what the DSL generator writes for pulled flows → nothing', () => {
    // a value that is one @{...}: the transformer passes it through ctx.braced unchanged
    assert.equal(count('DSL053', "s = ctx.braced(ctx.eval(`@{concat('a', variables('s'))}`));"), 0);
    assert.equal(count('DSL053', 'await ctx.compose("A", ctx.braced(ctx.eval(`@{first(outputs(\'Items\'))} `)));'), 0);
    // an Until: the '!' of 'while (!(cond))' is taken off, not compiled
    assert.equal(count('DSL053', "do { n += 1; } while (!(ctx.eval(`@or(equals(variables('n'), 3), equals(variables('flag'), true))`)));"), 0);
    // but ctx.braced around an expression that is not one @{...} nests it
    assert.equal(count('DSL053', 'await ctx.compose("A", ctx.braced(ctx.eval(`@{first(outputs(\'Items\'))} and more`)));'), 1);
    // and a '!' anywhere else is compiled to not(...)
    assert.equal(count('DSL053', `do { n += 1; } while (!(${EVAL}) && flag);`), 1);
  });

  it("inside an 'if' condition → left to the IR check (the emitter deploys comparison operands separately)", () => {
    assert.equal(count('DSL053', `if (${EVAL} === 'a' && !flag) { await ctx.compose("A", 1); }`), 0);
    assert.equal(count('DSL053', `if (ctx.contains(${EVAL}, 'a')) { await ctx.compose("A", 1); }`), 0);
    // but not inside the branch
    assert.equal(count('DSL053', `if (flag) { await ctx.compose("A", 'a' + ${EVAL}); }`), 1);
  });
});

describe("DSL033 — an '@' inside the text of a ctx.eval", () => {
  it('before an argument → error on that @, with the cloud message', () => {
    const line = "await ctx.compose(\"A\", ctx.eval(`@concat(@first(outputs('Items')))`));";
    const d = of('DSL033', [line]);
    assert.equal(d.length, 1);
    assert.equal(d[0].severity, 'error');
    assert.match(d[0].message, /The template language expression 'concat\(@first\(outputs\('Items'\)\)\)' is not valid: the string character '@' at position '7' is not expected\./);
    assert.equal(d[0].range.start.character, 4 + line.indexOf('@first'));
    assert.equal(d[0].range.end.character, 4 + line.indexOf('@first') + 1);
  });

  it('right after @{ → error on that @', () => {
    const line = "await ctx.compose(\"A\", ctx.eval(`x @{@first(outputs('Items'))} y`));";
    const d = of('DSL033', [line]);
    assert.equal(d.length, 1);
    assert.match(d[0].message, /at position '0' is not expected/);
    assert.equal(d[0].range.start.character, 4 + line.indexOf('@first'));
  });

  it("an '@' in a string literal, '@@{' and the whole condition of an if → nothing", () => {
    assert.equal(count('DSL033', "await ctx.compose(\"A\", ctx.eval(`@concat('a@b.c', '@x')`));"), 0);
    assert.equal(count('DSL033', 'await ctx.compose("A", ctx.eval(`x @@{ y`));'), 0);
    assert.equal(count('DSL033', 'await ctx.compose("A", ctx.eval(`x @@{not an expression} y`));'), 0);
    assert.equal(count('DSL033', 'if (ctx.eval(`@not(@equals(1, 2))`)) { await ctx.compose("A", 1); }'), 0);
    // a function the emitter does not take apart keeps its '@'
    assert.equal(count('DSL033', "if (ctx.eval(`@empty(@concat('a'))`)) { await ctx.compose(\"A\", 1); }"), 1);
    // outside a condition nothing is taken apart
    assert.equal(count('DSL033', 'flag = ctx.eval(`@not(@equals(1, 2))`);'), 1);
  });
});

describe('DSL054 — a variable update whose value reads the variable', () => {
  it('Set from a ctx.eval that reads the variable → error with the compose fix', () => {
    const d = of('DSL054', ["acc = ctx.eval(`@union(variables('acc'), outputs('Items'))`);"]);
    assert.equal(d.length, 1);
    assert.equal(d[0].severity, 'error');
    assert.match(d[0].message, /'acc' is updated with a value that reads 'acc' itself/);
    assert.match(d[0].message, /Self reference is not supported when updating the value of variable 'acc'/);
    assert.match(d[0].message, /await ctx\.compose\('New_acc', <value>\); then ctx\.outputs\('New_acc'\)/);
    assert.match(d[0].message, /acc\.push\(item\)/);
    assert.equal(d[0].range.start.line, 15);
    assert.equal(d[0].range.start.character, 4);
  });

  it('every way of reading it counts, at any depth, names ignoring case', () => {
    for (const line of [
      "acc = ctx.eval(`@union(variables('ACC'), outputs('Items'))`);",
      "acc = ctx.union(acc, ctx.outputs('Items'));",
      "acc = ctx.union(ctx.variables('acc'), ctx.outputs('Items'));",
      'n = n * 2;',
      'n = 1 + n;',
      'n = ctx.add(n, 1);',
      "s = 'x' + s;",
      's = `${s}!`;',
      "s = ctx.concat(s, 'x');",
      'o = { a: { b: o } };',
      "o = ctx.setProperty(o, 'a', 1);",
      "o = ctx.eval(`x @{variables('o')} y`);",
      'flag = !flag;',
    ]) {
      assert.equal(count('DSL054', line), 1, line);
    }
  });

  it('Append, Increment and Decrement are checked too', () => {
    for (const line of ['acc.push(ctx.length(acc));', 'acc.push({ n: acc.length });', 'n += n;', 'n -= n;', 'n = n + n;', 's += s;', 's += `${s}!`;']) {
      const d = of('DSL054', [line]);
      assert.equal(d.length, 1, line);
      assert.match(d[0].message, /Compute the value in a compose first/);
    }
  });

  it("s = s + 'x' on a string → error pointing at +=", () => {
    const d = of('DSL054', ["s = s + 'x';"]);
    assert.equal(d.length, 1);
    assert.match(d[0].message, /write 's \+= <text>'/);
  });

  it('through a const alias the transformer inlines', () => {
    assert.equal(of('DSL054', ["const merged = ctx.union(acc, ctx.outputs('Items'));", 'acc = merged;']).length, 1);
  });

  it("what the transformer turns into Increment / Decrement by a value that does not read it → nothing", () => {
    for (const line of ['n = n + 1;', 'n = n - 1;', 'n += 1;', 'n -= 2;', 'n++;', "s += 'x';", "acc.push('x');"]) {
      assert.equal(count('DSL054', line), 0, line);
    }
  });

  it('values that only look like a read → nothing', () => {
    for (const line of [
      "acc = ctx.outputs('Items');",
      // a property named like the variable
      'o = { o: 1 };',
      "o = ctx.body('Items')?.o;",
      // the name inside a string literal of the expression
      "s = ctx.eval(`@concat('variables(''s'')')`);",
      "s = \"variables('s')\";",
      // another variable
      'n = ctx.length(acc);',
    ]) {
      assert.equal(count('DSL054', line), 0, line);
    }
  });

  it('the compose form that replaces it → nothing', () => {
    assert.deepEqual(
      of('DSL054', ["await ctx.compose('Merged_acc', ctx.eval(`@union(variables('acc'), outputs('Items'))`));", "acc = ctx.outputs('Merged_acc');"]),
      [],
    );
  });

  it('x = [...x, v] and x.concat(v) stay DSL029 (they do not compile to a read)', () => {
    assert.equal(count('DSL054', "acc = [...acc, 'x'];"), 0);
    assert.equal(count('DSL029', "acc = [...acc, 'x'];"), 1);
    assert.equal(count('DSL054', "acc = acc.concat(['x']);"), 0);
  });
});

describe('DSL017 — an action call used as a value inside an expression', () => {
  it("ctx.join(...) in a template literal → points at arr.join(', '), not at await", () => {
    const d = of('DSL017', ["await ctx.compose(\"A\", `Names: ${ctx.join(ctx.outputs('Items'), ', ')}`);"]);
    assert.equal(d.length, 1);
    assert.equal(d[0].severity, 'error');
    assert.match(d[0].message, /'ctx\.join\(\.\.\.\)' is an action call, so it cannot be used as a value inside an expression/);
    assert.match(d[0].message, /arr\.join\(', '\) compiles to join\(arr, ', '\)/);
    assert.doesNotMatch(d[0].message, /Add 'await'/);
  });

  it('another action as an argument → run it as its own statement', () => {
    const d = of('DSL017', ["await ctx.compose(\"A\", ctx.concat('a', ctx.compose('B', 1)));"]);
    assert.equal(d.length, 1);
    assert.match(d[0].message, /Run it as its own statement/);
  });

  it("a statement or an assigned value without await → the 'Add await' message as before", () => {
    for (const line of ["ctx.compose('B', 1);", "const r = ctx.compose('B', 1);", "ctx.join('J', ctx.outputs('Items'), ', ');"]) {
      const d = of('DSL017', [line]);
      assert.equal(d.length, 1, line);
      assert.match(d[0].message, /is missing 'await' and will be omitted from the compiled flow\. Add 'await' before the call\./);
    }
  });

  it("arr.join(', ') is the expression form → nothing", () => {
    assert.equal(count('DSL017', "await ctx.compose(\"A\", `Names: ${ctx.outputs('Items').join(', ')}`);"), 0);
  });
});
