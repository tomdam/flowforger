/**
 * `replayFile` in a launch configuration: debug a flow against a cloud run that was downloaded
 * somewhere else (the web app's Pins pane export, or `flowforger run-show --json`), so nothing
 * has to be signed in. The file's pins stand in for the actions that call out, its trigger
 * outputs are the trigger payload, and safe mode is on: the debugger pauses before an external
 * action that has no pin, with the inputs it would send.
 *
 * Free of any `vscode` import, like debug-adapter-helpers, so it is unit-tested under plain node.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { FlowIR, Node } from '@flowforger/ir';
import { loopIndexes, type MockResolver, type RunContext } from '@flowforger/engine';
import {
  isExternalCall,
  pinKey,
  pinnedAt,
  pinsToMockResolver,
  readReplayFile,
  ReplayFileError,
  type ReplayFileContents,
} from '@flowforger/cloud-run';

/** A relative `replayFile` is read next to the flow, like a `triggerPayload` path. */
export function resolveReplayFilePath(replayFile: string, programPath: string): string {
  return path.isAbsolute(replayFile) ? replayFile : path.resolve(path.dirname(programPath), replayFile);
}

/** The file's parsed JSON; an unreadable or non-JSON file fails with a message naming it. */
export function readReplayJson(filePath: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8').replace(/^﻿/, ''));
  } catch (err) {
    throw new Error(`replayFile: cannot read '${filePath}': ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A replay prepared for one compile of the flow. */
export interface DebugReplay {
  contents: ReplayFileContents;
  /** `DebugSessionOptions.mocks`: a pinned action answers with the recorded result. */
  mocks: MockResolver;
  /** `DebugSessionOptions.guard`: pause before an external action that has no pin. */
  guard: (node: Node, ctx: RunContext) => 'continue' | 'pause';
  /** One line for the Debug Console saying what is pinned. */
  summary: string;
  /** What the file cannot cover in this flow. */
  warnings: string[];
}

/**
 * The file's pins classified against `ir` (called again after every recompile: an edit may
 * rename or add an action). A Pins pane export is taken as exported: a pin unchecked there is
 * not pinned here, so the debugger pauses before that action.
 */
export function prepareDebugReplay(json: unknown, ir: FlowIR, fileLabel: string): DebugReplay {
  let contents: ReplayFileContents;
  try {
    contents = readReplayFile(json, ir);
  } catch (err) {
    if (err instanceof ReplayFileError) throw new Error(`replayFile: '${fileLabel}' is ${err.message}`);
    throw err;
  }
  const { pins } = contents;

  const warnings: string[] = [];
  const notInFlow = new Set<string>();
  for (const pin of pins) {
    if (pin.available) continue;
    if (pin.unavailableReason === 'secure') {
      const where = pin.iterationPath.length ? ` (${pinKey(pin.name, pin.iterationPath)})` : '';
      warnings.push(`'${pin.name}'${where} has no replayable outputs (secure outputs are not downloadable); it is not pinned`);
    } else if (pin.unavailableReason === 'not-in-flow' && !notInFlow.has(pin.name)) {
      notInFlow.add(pin.name);
      warnings.push(`'${pin.name}' is in the cloud run but not in this flow; its recorded outputs are ignored`);
    }
  }
  for (const u of contents.unpinned) {
    warnings.push(`'${u.name}' is recorded in the file but was unpinned when it was exported${u.count > 1 ? ` (${u.count} iterations)` : ''}; the debugger pauses before it`);
  }

  const pinned = pins.filter((p) => p.pinned && p.available);
  const iterated = pinned.filter((p) => p.iterationPath.length > 0).length;
  const what = contents.runId ? `cloud run ${contents.runId}${contents.status ? ` (${contents.status})` : ''}` : 'recorded pins';
  const summary =
    `Replaying ${what} from ${fileLabel}: ${pinned.length} action${pinned.length === 1 ? '' : 's'} pinned` +
    (iterated ? ` (${iterated} inside loops, per iteration)` : '') +
    '; safe mode on: the debugger pauses before an external action that has no pin';

  return {
    contents,
    mocks: pinsToMockResolver(pins),
    guard: (node, ctx) => (isExternalCall(node) && pinnedAt(pins, node.name, loopIndexes(ctx)) === undefined ? 'pause' : 'continue'),
    summary,
    warnings,
  };
}

/**
 * Whether the launch configuration gives a trigger payload of its own. An absent, null or empty
 * one (`{}` is what the configuration snippets write) leaves the payload to the replay file.
 */
export function hasOwnTriggerPayload(triggerPayload: unknown): boolean {
  if (triggerPayload === undefined || triggerPayload === null || triggerPayload === '') return false;
  if (typeof triggerPayload === 'object' && !Array.isArray(triggerPayload)) return Object.keys(triggerPayload as object).length > 0;
  return true;
}

/** `Get_one [Each #3]`: an action with its loop iterations, numbered from 1 as a person reads them. */
export function pendingCallLabel(call: { name: string; iterationPath: Array<{ scopeName: string; itemIndex: number }> }): string {
  if (call.iterationPath.length === 0) return call.name;
  return `${call.name} [${call.iterationPath.map((i) => `${i.scopeName} #${i.itemIndex + 1}`).join(' › ')}]`;
}

/** Inputs longer than this are cut in the console (an upload's base64 body); the Variables view has them whole. */
const MAX_INPUTS_TEXT = 4000;

/** The Debug Console text for a safe-mode pause. */
export function pendingCallMessage(call: { name: string; inputs?: unknown; iterationPath: Array<{ scopeName: string; itemIndex: number }> }): string {
  let inputs = '';
  if (call.inputs !== undefined) {
    let text: string;
    try {
      text = JSON.stringify(call.inputs, null, 2) ?? String(call.inputs);
    } catch {
      text = String(call.inputs);
    }
    if (text.length > MAX_INPUTS_TEXT) text = `${text.slice(0, MAX_INPUTS_TEXT)}\n… (cut; the whole value is under Pending Call in the Variables view)`;
    inputs = `\nInputs it would be invoked with:\n${text}`;
  }
  return (
    `⏸ Safe mode: ${pendingCallLabel(call)} would call out, and the replay file has no pin for it here. ` +
    `Continue or Step runs it live (it needs a token for its connector); Stop ends the session before it.${inputs}`
  );
}
