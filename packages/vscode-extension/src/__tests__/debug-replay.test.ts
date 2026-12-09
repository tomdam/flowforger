import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { transformCode, buildSourceMapFromDsl } from '@flowforger/dsl-native';
import { DebugSession, type PausedCall } from '@flowforger/debug-core';
import { NodeDebugHost, buildConnectors } from '@flowforger/debug-node';
import {
  hasOwnTriggerPayload,
  pendingCallLabel,
  pendingCallMessage,
  prepareDebugReplay,
  readReplayJson,
  resolveReplayFilePath,
  type DebugReplay,
} from '../debug-replay.js';

/**
 * `replayFile` in a launch configuration: the debugger runs a flow against a downloaded cloud
 * run. These drive a real debug session (the same DebugSession and host the adapter uses, with
 * the options and connectors wired the way the adapter wires them) from a replay file, with no
 * token for anything.
 */

const DSL = `
@Flow('Replay Me')
class ReplayMe {
  @HttpTrigger({ method: 'POST' })
  trigger() {}

  @Action()
  async run(ctx: FlowContext) {
    await ctx.http('Get_orders', { method: 'GET', url: 'https://example.invalid/orders' });
    for (const order of ctx.body('Get_orders')?.['value']) {
      await ctx.http('Get_customer', { method: 'GET', url: ctx.concat('https://example.invalid/customers/', order?.['customer']) });
      await ctx.compose('Line', ctx.concat(order?.['id'], ':', ctx.body('Get_customer')?.['name']));
    }
    await ctx.http('Send_report', { method: 'POST', url: 'https://example.invalid/report', body: { who: ctx.triggerBody()?.['who'] } });
    await ctx.compose('Done', ctx.outputs('Send_report')?.['statusCode']);
  }
}
`;

const ir = transformCode(DSL);
const loopName = ir.nodes.find((n) => n.type === 'foreach')!.name;
const at = (index: number) => [{ scopeName: loopName, itemIndex: index }];
const ok = (body: unknown) => ({ statusCode: 200, headers: {}, body });

/** A Pins pane export of a run of the flow above (two orders). */
const pinsFile = (sendReportPinned: boolean) => ({
  version: 1,
  runId: '08584108905937548408290575254CU25',
  runStatus: 'Succeeded',
  safeMode: true,
  flowName: 'Replay Me',
  triggerOutputs: { headers: { 'Content-Type': 'application/json' }, body: { who: 'cloud' } },
  pins: [
    { name: 'Get_orders', iterationPath: [], status: 'Succeeded', outputs: ok({ value: [{ id: 'A', customer: 'c1' }, { id: 'B', customer: 'c2' }] }), pinned: true },
    { name: 'Get_customer', iterationPath: at(0), status: 'Succeeded', outputs: ok({ name: 'Contoso' }), pinned: true },
    { name: 'Get_customer', iterationPath: at(1), status: 'Succeeded', outputs: ok({ name: 'Fabrikam' }), pinned: true },
    { name: 'Send_report', iterationPath: [], status: 'Succeeded', outputs: ok({ accepted: true }), pinned: sendReportPinned },
    { name: 'Old_action', iterationPath: [], status: 'Succeeded', outputs: ok(1), pinned: true },
  ],
});

interface Session {
  outputs: string[];
  pauses: Array<{ reason: string; call: PausedCall | null }>;
  status: string;
  actions: Map<string, any>;
}

/** Run a debug session the way the adapter does: the replay's mocks and guard, no tokens. */
function debug(replay: DebugReplay, onPause: (session: DebugSession, call: PausedCall | null) => void): Promise<Session> {
  return new Promise((resolve) => {
    const outputs: string[] = [];
    const pauses: Session['pauses'] = [];
    const host = new NodeDebugHost((text) => outputs.push(text));
    const session: DebugSession = new DebugSession(
      { key: path.join(os.tmpdir(), 'replay-me.ff.ts'), ir, sourceMap: buildSourceMapFromDsl(DSL, ir), dslCode: DSL },
      host,
      // What the adapter builds with no tokens: HTTP only. Pinned actions never reach it, and the
      // URLs do not resolve, so a call that did get through would fail the run.
      buildConnectors({}),
      replay.contents.triggerOutputs,
      {},
      false,
      {
        onStopped: (reason) => {
          const call = session.getPausedCall();
          pauses.push({ reason, call });
          queueMicrotask(() => onPause(session, call));
        },
        onOutput: (text) => outputs.push(text),
        onTerminated: () => resolve({ outputs, pauses, status: session.getRunOutcome()?.status ?? 'Stopped', actions: session.getContext().actions }),
        onNodeExecuted: (node, result) => {
          if (result.mocked) outputs.push(`(pinned) ${node.name}`);
        },
      },
      undefined,
      { mocks: (n, ctx, inputs) => replay.mocks(n, ctx, inputs), guard: (n, ctx) => replay.guard(n, ctx) },
    );
    void session.start();
  });
}

describe('prepareDebugReplay', () => {
  it('replays a fully pinned export to the end without calling out: per-iteration pins, Composes recomputed', async () => {
    const replay = prepareDebugReplay(pinsFile(true), ir, 'run.replay.json');
    assert.match(replay.summary, /^Replaying cloud run 08584108905937548408290575254CU25 \(Succeeded\) from run\.replay\.json: 4 actions pinned \(2 inside loops, per iteration\); safe mode on/);
    assert.deepEqual(replay.warnings, ["'Old_action' is in the cloud run but not in this flow; its recorded outputs are ignored"]);

    const s = await debug(replay, () => assert.fail('nothing should pause'));
    assert.equal(s.status, 'Succeeded');
    assert.deepEqual(s.pauses, []);
    assert.deepEqual(s.outputs.filter((o) => o.startsWith('(pinned)')), ['(pinned) Get_orders', '(pinned) Get_customer', '(pinned) Get_customer', '(pinned) Send_report']);
    assert.equal(s.actions.get('Line')?.outputs, 'B:Fabrikam', 'the last iteration recomputed from its own pin');
    assert.equal(s.actions.get('Done')?.outputs, 200);
  });

  it('takes the trigger outputs from the file', async () => {
    const replay = prepareDebugReplay(pinsFile(true), ir, 'run.replay.json');
    const s = await debug(replay, () => {});
    assert.deepEqual(s.actions.get('Send_report')?.outputs, ok({ accepted: true }));
    assert.deepEqual(replay.contents.triggerOutputs, { headers: { 'Content-Type': 'application/json' }, body: { who: 'cloud' } });
  });

  it('safe mode: pauses before an external action the file leaves unpinned, with its resolved inputs; Stop ends the session before it', async () => {
    const replay = prepareDebugReplay(pinsFile(false), ir, 'run.replay.json');
    assert.ok(replay.warnings.some((w) => /'Send_report' is recorded in the file but was unpinned when it was exported; the debugger pauses before it/.test(w)));

    const s = await debug(replay, (session) => session.stop());
    assert.equal(s.pauses.length, 1);
    assert.equal(s.pauses[0].reason, 'guard');
    const call = s.pauses[0].call!;
    assert.equal(call.name, 'Send_report');
    assert.equal((call.inputs as any).uri, 'https://example.invalid/report');
    assert.deepEqual((call.inputs as any).body, { who: 'cloud' }, 'inputs resolved from the recorded trigger outputs');
    assert.equal(s.actions.has('Send_report'), false, 'it did not run');
    assert.equal(s.actions.has('Done'), false, 'nothing after it ran');
  });

  it('reads the output of run-show --json too, pinning every external action', async () => {
    const trace = [
      { nodeId: 't', name: ir.nodes[0].name, status: 'Succeeded', trigger: true, outputs: { headers: {}, body: { who: 'run-show' } } },
      { nodeId: 'a', name: 'Get_orders', status: 'Succeeded', outputs: ok({ value: [{ id: 'A', customer: 'c1' }] }) },
      { nodeId: 'l', name: loopName, status: 'Succeeded', iterations: [{ index: 0, status: 'Succeeded', actions: [
        { nodeId: 'b', name: 'Get_customer', status: 'Succeeded', outputs: ok({ name: 'Contoso' }) },
        { nodeId: 'c', name: 'Line', status: 'Succeeded', outputs: 'A:Contoso' },
      ] }] },
      { nodeId: 'd', name: 'Send_report', status: 'Failed', code: 'BadGateway', outputs: { statusCode: 502, headers: {}, body: { error: 'down' } } },
      { nodeId: 'e', name: 'Done', status: 'Skipped' },
    ];
    const replay = prepareDebugReplay({ runId: 'r1', status: 'Failed', trace }, ir, 'run.json');
    assert.equal(replay.contents.kind, 'run');
    assert.deepEqual(replay.warnings, []);
    const s = await debug(replay, () => assert.fail('nothing should pause'));
    assert.equal(s.status, 'Failed', 'the recorded failure replays as a failure');
    assert.equal(s.actions.get('Send_report')?.outputs.statusCode, 502);
  });

  it('refuses a file that is not a replay file, naming it', () => {
    assert.throws(() => prepareDebugReplay({ name: 'F', nodes: [] }, ir, 'flow.ir.json'), /replayFile: 'flow\.ir\.json' is not a replay file .*Pins pane.*run-show --json/);
  });
});

describe('replay file paths and reading', () => {
  it('reads a relative replayFile next to the program', () => {
    const program = path.join(os.tmpdir(), 'flows', 'a.ff.ts');
    assert.equal(resolveReplayFilePath('runs/x.replay.json', program), path.join(os.tmpdir(), 'flows', 'runs', 'x.replay.json'));
    const absolute = path.join(os.tmpdir(), 'x.replay.json');
    assert.equal(resolveReplayFilePath(absolute, program), absolute);
  });

  it('parses the file (a UTF-8 BOM is fine) and names it when it cannot be read', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff-replay-'));
    try {
      const file = path.join(dir, 'run.replay.json');
      fs.writeFileSync(file, '﻿' + JSON.stringify(pinsFile(true)), 'utf-8');
      assert.equal((readReplayJson(file) as any).version, 1);
      fs.writeFileSync(file, 'not json', 'utf-8');
      assert.throws(() => readReplayJson(file), /replayFile: cannot read '.*run\.replay\.json'/);
      assert.throws(() => readReplayJson(path.join(dir, 'missing.json')), /replayFile: cannot read '.*missing\.json': ENOENT/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('hasOwnTriggerPayload', () => {
  it('leaves the payload to the replay file unless the configuration gives a real one', () => {
    for (const none of [undefined, null, '', {}]) assert.equal(hasOwnTriggerPayload(none), false, JSON.stringify(none));
    for (const own of [{ a: 1 }, 'payload.json', [], 0, false]) assert.equal(hasOwnTriggerPayload(own), true, JSON.stringify(own));
  });
});

describe('pending call text', () => {
  it('labels the call with its iterations numbered from 1, and prints the inputs', () => {
    const call = { name: 'Get_customer', inputs: { uri: 'https://x' }, iterationPath: [{ scopeName: 'Each', itemIndex: 2 }, { scopeName: 'Inner', itemIndex: 0 }] };
    assert.equal(pendingCallLabel(call), 'Get_customer [Each #3 › Inner #1]');
    assert.equal(pendingCallLabel({ name: 'Send', iterationPath: [] }), 'Send');
    const text = pendingCallMessage(call);
    assert.match(text, /Safe mode: Get_customer \[Each #3 › Inner #1\] would call out/);
    assert.match(text, /"uri": "https:\/\/x"/);
    assert.doesNotMatch(pendingCallMessage({ name: 'Send', iterationPath: [] }), /Inputs/);
  });

  it('cuts very long inputs in the console', () => {
    const text = pendingCallMessage({ name: 'Upload', inputs: { body: 'x'.repeat(20000) }, iterationPath: [] });
    assert.ok(text.length < 5000);
    assert.match(text, /Pending Call in the Variables view/);
  });
});
