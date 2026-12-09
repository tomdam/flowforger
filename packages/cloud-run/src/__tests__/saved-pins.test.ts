import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { FlowIR } from '@flowforger/ir';
import { deserializePins, isSavedPins, serializePins, toReplayFile, type CloudPin } from '../index.js';

/**
 * Pins as JSON: what the web app saves with a scenario and exports from the Pins pane, and
 * what `flowforger run --replay-file` reads.
 */

const flow = {
  name: 'F',
  nodes: [
    { id: 'trg_1', type: 'trigger', name: 'manual', kind: 'http', inputs: {} },
    { id: 'con_1', type: 'connector', name: 'Get_items', connector: 'sharepoint', operation: 'GetItems', params: {} },
    {
      id: 'fe_1', type: 'foreach', name: 'Each', itemsExpression: "@body('Get_items')?['value']",
      actions: [
        { id: 'con_2', type: 'connector', name: 'Get_one', connector: 'sharepoint', operation: 'GetItem', params: {} },
        { id: 'act_1', type: 'action', name: 'Title', kind: 'compose', inputs: { value: 1 } },
      ],
    },
  ],
} as unknown as FlowIR;

const pin = (name: string, index: number | undefined, extra: Partial<CloudPin> = {}): CloudPin => ({
  name,
  iterationPath: index === undefined ? [] : [{ scopeName: 'Each', itemIndex: index }],
  status: 'Succeeded',
  external: name !== 'Title',
  available: true,
  pinned: name !== 'Title',
  ...extra,
});

const state = () => ({
  runId: 'run-1',
  runStatus: 'Failed',
  triggerOutputs: { headers: {}, body: { id: 7 } },
  safeMode: true,
  pins: [
    pin('Get_items', undefined, { outputs: { statusCode: 200, body: { value: [1, 2] } }, code: 'OK' }),
    pin('Get_one', 0, { outputs: { statusCode: 200, body: { Title: 'a' } } }),
    pin('Title', 0, { outputsDeferred: true }),
    pin('Get_one', 1, { status: 'Failed', code: 'NotFound', error: { code: 'NotFound', message: 'gone' }, outputs: { statusCode: 404, body: {} } }),
    pin('Title', 1, { status: 'Skipped', available: false, unavailableReason: 'skipped', pinned: false }),
  ],
});

describe('serializePins / deserializePins', () => {
  it('round-trips through JSON, recomputing external/available against the flow', () => {
    const saved = JSON.parse(JSON.stringify(serializePins(state())));
    assert.equal(isSavedPins(saved), true);
    assert.equal('external' in saved.pins[0], false, 'classification is not saved');
    const restored = deserializePins(saved, flow)!;
    assert.equal(restored.runId, 'run-1');
    assert.equal(restored.runStatus, 'Failed');
    assert.deepEqual(restored.triggerOutputs, { headers: {}, body: { id: 7 } });
    assert.deepEqual(restored.pins.map((p) => [p.name, p.external, p.available, p.unavailableReason, p.pinned]), [
      ['Get_items', true, true, undefined, true],
      ['Get_one', true, true, undefined, true],
      ['Title', false, false, 'not-downloaded', false],
      ['Get_one', true, true, undefined, true],
      ['Title', false, false, 'skipped', false],
    ]);
    const failed = restored.pins[3];
    assert.deepEqual([failed.status, failed.code, failed.error], ['Failed', 'NotFound', { code: 'NotFound', message: 'gone' }]);
  });

  it('rejects what is not a pin set, including a malformed iteration path', () => {
    for (const bad of [null, 'x', {}, { version: 2, pins: [] }, { version: 1, pins: 'x' }, { version: 1, pins: [{ name: 1, iterationPath: [] }] }, { version: 1, pins: [{ name: 'X', iterationPath: [{ scopeName: 'Each' }] }] }]) {
      assert.equal(deserializePins(bad, flow), null, JSON.stringify(bad));
    }
  });
});

describe('toReplayFile', () => {
  it('is the saved pins plus where they came from, without the pins that were never downloaded', () => {
    const file = toReplayFile(state(), { flowName: 'F', exportedAt: '2026-12-09T10:00:00Z' });
    assert.equal(file.version, 1);
    assert.equal(file.flowName, 'F');
    assert.equal(file.exportedAt, '2026-12-09T10:00:00Z');
    assert.deepEqual(file.pins.map((p) => [p.name, p.iterationPath[0]?.itemIndex]), [['Get_items', undefined], ['Get_one', 0], ['Get_one', 1], ['Title', 1]]);
    assert.notEqual(deserializePins(JSON.parse(JSON.stringify(file)), flow), null, 'the extra fields do not stop it loading');
  });
});
