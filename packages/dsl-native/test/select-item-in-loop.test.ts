/**
 * `item()` in a Select map or a table column is the ROW of that action, also when the action
 * sits inside a loop; only elsewhere in a loop body is `item()` the loop's current item. The
 * generator used to write every `item()` inside a loop as the loop variable, so a flow saved
 * from generated DSL had `items('Loop')?['startDate']` where `item()?['startDate']` stood, and
 * the Select failed in the cloud: "property 'startDate' cannot be selected. Property selection
 * is not supported on values of type 'String'."
 */

import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { transformCode } from '../src/transformer/index.js';
import { resetIdCounter } from '../src/utils/id-generator.js';
import { generateNativeDslFromIR } from '../src/generator.js';

const flow = (body: string) => `
@Flow('SelectInLoop')
class SelectInLoop {
  @HttpTrigger({ method: 'POST' })
  trigger() {}

  @Action()
  async run(ctx: FlowContext) {
${body}
  }
}`;

function find(ir: any, name: string): any {
  const walk = (nodes: any[]): any => {
    for (const n of nodes) {
      if (n.name === name) return n;
      for (const key of ['actions', 'elseActions']) {
        if (Array.isArray(n[key])) {
          const hit = walk(n[key]);
          if (hit) return hit;
        }
      }
    }
    return undefined;
  };
  return walk(ir.nodes);
}

/** DSL -> IR -> generated DSL -> IR, as the web app does when a saved flow is opened and saved again. */
async function roundTrip(body: string) {
  const first = await transformCode(flow(body));
  const dsl = generateNativeDslFromIR(first);
  resetIdCounter();
  const second = await transformCode(dsl);
  return { first, dsl, second };
}

const LOOP = (inner: string) => `
      /** @action Each_project */
      for (const project of ctx.triggerBody()?.['projects']) {
${inner}
      }`;

describe('item() in a Select or table inside a loop', () => {
  beforeEach(() => resetIdCounter());

  it('compiles ctx.item() in a Select map inside a loop to item()', async () => {
    const ir = await transformCode(flow(LOOP(`await ctx.select('Start_dates', ctx.triggerBody()?.['rows'], ctx.item()?.['startDate']);`)));
    assert.equal(find(ir, 'Start_dates').inputs.select, "@item()?['startDate']");
  });

  it('keeps the row of a text-mode Select map through generated DSL', async () => {
    const { first, dsl, second } = await roundTrip(LOOP(`await ctx.select('Start_dates', ctx.triggerBody()?.['rows'], ctx.item()?.['startDate']);`));
    assert.match(dsl, /ctx\.item\(\)\?\.\['startDate'\]/, dsl);
    assert.equal(find(second, 'Start_dates').inputs.select, "@item()?['startDate']");
    assert.deepEqual(find(second, 'Start_dates').inputs, find(first, 'Start_dates').inputs);
  });

  it('keeps the row of an object Select map through generated DSL', async () => {
    const { first, second } = await roundTrip(LOOP(`await ctx.select('Members', ctx.triggerBody()?.['rows'], {
          userId: ctx.item()?.['userId'],
          role: ctx.eval(\`@if(equals(item()?['role'], 'assignment manager'), 'AM', 'Team')\`)
        });`));
    // The generator writes if() as a conditional, which compiles without spaces after the commas.
    const spaceless = (inputs: any) => JSON.parse(JSON.stringify(inputs).replace(/, /g, ','));
    assert.deepEqual(spaceless(find(second, 'Members').inputs.select), {
      userId: "@item()?['userId']",
      role: "@if(equals(item()?['role'],'assignment manager'),'AM','Team')",
    });
    assert.deepEqual(spaceless(find(second, 'Members').inputs), spaceless(find(first, 'Members').inputs));
  });

  it('still writes the loop item in a Select map as the loop variable', async () => {
    const { first, dsl, second } = await roundTrip(LOOP(`await ctx.select('Labels', ctx.triggerBody()?.['rows'], ctx.concat(project?.['number'], ': ', ctx.item()?.['name']));`));
    assert.equal(find(first, 'Labels').inputs.select, "@concat(items('Each_project')?['number'], ': ', item()?['name'])");
    assert.match(dsl, /ctx\.concat\(\w+\?\.\['number'\], ': ', ctx\.item\(\)\?\.\['name'\]\)/, dsl);
    assert.deepEqual(find(second, 'Labels').inputs, find(first, 'Labels').inputs);
  });

  it('keeps the row of table columns through generated DSL', async () => {
    const body = LOOP(`await ctx.createHtmlTable('Table', ctx.triggerBody()?.['rows'], [{ header: 'Name', value: ctx.item()?.['name'] }]);
        await ctx.createCsvTable('Csv', ctx.triggerBody()?.['rows'], [{ header: 'Name', value: ctx.item()?.['name'] }]);`);
    const { first, second } = await roundTrip(body);
    assert.deepEqual(find(first, 'Table').inputs.columns, [{ header: 'Name', value: "@item()?['name']" }]);
    assert.deepEqual(find(second, 'Table').inputs, find(first, 'Table').inputs);
    assert.deepEqual(find(second, 'Csv').inputs, find(first, 'Csv').inputs);
  });

  it('still reads the loop item in the "from" of a Select inside a loop', async () => {
    const { first, second } = await roundTrip(LOOP(`await ctx.select('Names', project?.['people'], ctx.item()?.['name']);`));
    assert.equal(find(first, 'Names').inputs.from, "@items('Each_project')?['people']");
    assert.deepEqual(find(second, 'Names').inputs, find(first, 'Names').inputs);
  });
});
