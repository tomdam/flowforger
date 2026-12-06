import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getDiagnostics } from '../src/index.js';

// DSL055: a flow description over 1024 characters. The flow deploys with it, but the Power
// Automate designer then refuses to save the flow ("WorkflowDescriptionTooLong … maximum '1024'").
// The description is read where the transformer reads it: @Flow({ description }), else the JSDoc
// above the class, else the file's first JSDoc comment.

const BODY = [
  `export class T {`,
  `  @ManualTrigger()`,
  `  async onTrigger(ctx: FlowContext) {}`,
  ``,
  `  @Action()`,
  `  async run(ctx: FlowContext) {`,
  `    await ctx.compose('C', 1);`,
  `  }`,
  `}`,
  ``,
];
const IMPORT = `import { Flow, ManualTrigger, Action, FlowContext } from '@flowforger/dsl-native';`;
/** A JSDoc comment whose text, as the transformer reads it, is `n` characters long. */
const jsDoc = (n: number) => ['/**', ` * ${'a'.repeat(100)}`, ` * ${'b'.repeat(n - 101)}`, ' */'];
const dsl055 = (lines: string[]) => getDiagnostics(lines.join('\n')).filter((d) => d.code === 'DSL055');

describe('DSL055 — flow description over 1024 characters', () => {
  it('JSDoc above the class: 1024 is fine, 1025 warns at the comment', () => {
    assert.deepEqual(dsl055([IMPORT, '', ...jsDoc(1024), `@Flow({ name: 'T' })`, ...BODY]), []);
    const d = dsl055([IMPORT, '', ...jsDoc(1025), `@Flow({ name: 'T' })`, ...BODY]);
    assert.equal(d.length, 1);
    assert.equal(d[0].severity, 'warning');
    assert.match(d[0].message, /is 1025 characters; Power Automate allows 1024/);
    assert.match(d[0].message, /maximum '1024' and actual '1025'/);
    assert.deepEqual(d[0].range, { start: { line: 2, character: 0 }, end: { line: 2, character: 3 } });
  });

  it('description in the @Flow decorator wins over the JSDoc', () => {
    const long = `@Flow({ name: 'T', description: '${'a'.repeat(1025)}' })`;
    const d = dsl055([IMPORT, '', '/** short */', long, ...BODY]);
    assert.equal(d.length, 1);
    assert.equal(d[0].range.start.line, 3);
    assert.equal(d[0].range.start.character, long.indexOf(`'a`));
    // A short decorator description hides a long JSDoc, as in the transformer
    assert.deepEqual(dsl055([IMPORT, '', ...jsDoc(2000), `@Flow({ name: 'T', description: 'short' })`, ...BODY]), []);
  });

  it('a JSDoc at the top of the file is the description when the class has none', () => {
    const d = dsl055([...jsDoc(2604), IMPORT, '', `@Flow({ name: 'T' })`, ...BODY]);
    assert.equal(d.length, 1);
    assert.match(d[0].message, /is 2604 characters/);
    assert.equal(d[0].range.start.line, 0);
  });

  it('a long plain comment is not a description', () => {
    assert.deepEqual(dsl055([`// ${'a'.repeat(2000)}`, IMPORT, '', `@Flow({ name: 'T' })`, ...BODY]), []);
  });

  it('can be turned off', () => {
    const code = [IMPORT, '', ...jsDoc(1025), `@Flow({ name: 'T' })`, ...BODY].join('\n');
    assert.deepEqual(getDiagnostics(code, { checkFlowDescriptionLength: false }).filter((d) => d.code === 'DSL055'), []);
  });
});
