import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getCloudOperations, cloudParameterNames, findUndefinedCloudParameters } from '@flowforger/connectors-shared';
import { emitLogicAppsJson, sharePointParameterAliases } from '../index.js';
import type { FlowIR } from '@flowforger/ir';

// The cloud parameter catalog (@flowforger/connectors-shared, cloud-operations.ts) repeats, for
// the operations it lists, the local names this emitter rewrites. The validator and the editor
// check a flow's parameters against the catalog before anything is emitted, so the two must
// agree: a rename only the emitter knew would be reported as an undefined parameter.

function emitAction(connector: string, operation: string, params: Record<string, unknown>) {
  const flow = {
    name: 'TestFlow',
    nodes: [
      { id: 'trg_1', type: 'trigger', kind: 'manual', name: 'manual', inputs: {} },
      { id: 'con_1', type: 'connector', name: 'TheAction', connector, operation, params },
    ],
  } as unknown as FlowIR;
  const json: any = emitLogicAppsJson(flow);
  return json.properties.definition.actions.TheAction.inputs;
}

describe('the cloud parameter catalog agrees with the emitter', () => {
  for (const op of getCloudOperations()) {
    describe(`${op.connector} ${op.operationId}`, () => {
      it('every local operation name is emitted as the cloud operationId', () => {
        for (const name of [op.operationId, ...op.localNames]) {
          assert.equal(emitAction(op.connector, name, {}).host.operationId, op.operationId, name);
        }
      });

      if (op.connector === 'sharepoint') {
        it('lists exactly the parameter renames the emitter applies', () => {
          assert.deepEqual(op.localParameterNames, sharePointParameterAliases(op.operationId));
        });
      }

      it('every local parameter name is emitted as the key the catalog says', () => {
        for (const [local, cloudKey] of Object.entries(op.localParameterNames)) {
          const emitted = emitAction(op.connector, op.operationId, { [local]: 'x' }).parameters;
          assert.deepEqual(Object.keys(emitted), [cloudKey], local);
        }
      });

      it('a defined parameter is emitted unchanged', () => {
        for (const key of cloudParameterNames(op)) {
          const emitted = emitAction(op.connector, op.operationId, { [key]: 'x' }).parameters;
          assert.deepEqual(Object.keys(emitted), [key]);
        }
      });

      it('what the IR check accepts is what the emitted JSON check accepts', () => {
        const local = { ...Object.fromEntries(Object.keys(op.localParameterNames).map((k) => [k, 'x'])), extra: 1 };
        for (const name of [op.operationId, ...op.localNames]) {
          const fromIr = findUndefinedCloudParameters(op.connector, name, Object.keys(local))!.undefined.map((p) => p.cloudName).sort();
          const inputs = emitAction(op.connector, name, local);
          const fromJson = findUndefinedCloudParameters(op.connector, inputs.host.operationId, Object.keys(inputs.parameters), { emitted: true })!
            .undefined.map((p) => p.cloudName).sort();
          assert.deepEqual(fromIr, fromJson, name);
        }
      });
    });
  }
});
