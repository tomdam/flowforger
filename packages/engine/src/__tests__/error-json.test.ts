import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { run, errorToJson, jsonErrorReplacer, type BaseConnector, type RunContext } from '../index.js';
import type { FlowIR } from '@flowforger/ir';

/**
 * A failed action's trace entry holds the thrown Error itself (hosts such as the web app show its
 * stack). An Error's `message` and `stack` are not enumerable, so `JSON.stringify` wrote it as `{}`
 * (or `{ name }` for the classes that set one), and `flowforger run --json` lost every reason a
 * connector or expression gave. `errorToJson` / `jsonErrorReplacer` are what JSON output goes through.
 */

class HttpError extends Error {
  constructor(message: string, public readonly status: number, public readonly response?: unknown) {
    super(message);
    this.name = 'HttpError';
  }
}

class ThrowingConnector implements BaseConnector {
  constructor(private readonly err: unknown) {}
  async invoke(_operation: string, _inputs: any, _ctx: RunContext): Promise<any> {
    throw this.err;
  }
}

const TRIGGER = { id: 'trg_1', name: 'manual', type: 'trigger', inputs: { method: 'POST' } } as any;
const getItems = (name: string) => ({
  id: `con_${name}`, name, type: 'connector', connector: 'sharepoint', operation: 'GetItems',
  params: { dataset: 'https://contoso.sharepoint.com/sites/A', table: 'list-guid' },
});
const roundTrip = (value: unknown) => JSON.parse(JSON.stringify(value, jsonErrorReplacer));

describe('errorToJson', () => {
  it('keeps the message of a plain Error', () => {
    assert.deepEqual(errorToJson(new Error('boom')), { message: 'boom' });
  });

  it("keeps a subclass's name and its own fields next to the message", () => {
    const err = new HttpError('Not Found', 404, { error: 'missing' });
    assert.deepEqual(errorToJson(err), { message: 'Not Found', name: 'HttpError', status: 404, response: { error: 'missing' } });
  });

  it('leaves anything that is not an Error as it is', () => {
    const cloud = { code: 'BadRequest', message: 'already plain' };
    assert.equal(errorToJson(cloud), cloud);
    assert.equal(errorToJson('text'), 'text');
    assert.equal(errorToJson(undefined), undefined);
  });

  it('does not include the stack', () => {
    assert.equal('stack' in (errorToJson(new Error('boom')) as object), false);
  });
});

describe('run() result through jsonErrorReplacer', () => {
  it('keeps the message of a connector that throws', async () => {
    const sharepoint = new ThrowingConnector(new Error("SharePoint GetItems does not define the parameter '$select'."));
    const flow: FlowIR = { name: 'f', nodes: [TRIGGER, getItems('Get_items')] } as any;
    const r = await run(flow, { connectors: { sharepoint } });

    const entry = roundTrip(r).trace.find((t: any) => t.name === 'Get_items');
    assert.equal(entry.status, 'Failed');
    assert.deepEqual(entry.error, { message: "SharePoint GetItems does not define the parameter '$select'." });
    assert.ok(r.trace.find((t) => t.name === 'Get_items')!.error instanceof Error, 'the in-memory trace still holds the Error');
  });

  it('keeps the message of an expression failure', async () => {
    const flow: FlowIR = {
      name: 'f',
      nodes: [TRIGGER, { id: 'act_Bad', name: 'Bad', type: 'action', kind: 'compose', inputs: { value: "@int('abc')" } }],
    } as any;
    const r = await run(flow, {});

    const entry = roundTrip(r).trace.find((t: any) => t.name === 'Bad');
    assert.equal(entry.status, 'Failed');
    assert.equal(entry.error.name, 'ExpressionError');
    assert.equal(typeof entry.error.message, 'string');
    assert.ok(entry.error.message.length > 0, 'the expression failure says why');
  });

  it('keeps the message of a failure inside a scope', async () => {
    const sharepoint = new ThrowingConnector(new Error('inner failure'));
    const flow: FlowIR = {
      name: 'f',
      nodes: [TRIGGER, { id: 'scp_Try', name: 'Try', type: 'scope', actions: [getItems('Get_items')] }],
    } as any;
    const r = await run(flow, { connectors: { sharepoint } });

    const scope = roundTrip(r).trace.find((t: any) => t.name === 'Try');
    const child = scope.children.find((t: any) => t.name === 'Get_items');
    assert.deepEqual(child.error, { message: 'inner failure' });
  });

  it('leaves the outputs of an HTTP failure as they are and adds the message', async () => {
    const sharepoint = new ThrowingConnector(new HttpError('List not found', 404, { status: 404, message: 'List not found' }));
    const flow: FlowIR = { name: 'f', nodes: [TRIGGER, getItems('Get_items')] } as any;
    const r = await run(flow, { connectors: { sharepoint } });

    const entry = roundTrip(r).trace.find((t: any) => t.name === 'Get_items');
    assert.deepEqual(entry.outputs, { statusCode: 404, body: { status: 404, message: 'List not found' } });
    assert.equal(entry.error.message, 'List not found');
    assert.equal(entry.error.status, 404);
  });
});
