/**
 * Pins as JSON: the shape a host saves and another host loads. The web app stores it with a
 * test scenario and exports it from the Pins pane; `flowforger run --replay-file` reads it.
 * It holds everything a replay needs and nothing a host has to be signed in for: the trigger's
 * recorded outputs and, per action and loop iteration, the recorded outputs or failure.
 *
 * A pin's `external`/`available` are not saved: they depend on the flow the pins are loaded
 * into, so `deserializePins` recomputes them (`reclassifyPins`).
 */
import type { FlowIR } from '@flowforger/ir';
import type { LoopIndex } from '@flowforger/engine';
import { reclassifyPins, type CloudPin } from './pins.js';

export interface SavedPin {
  name: string;
  iterationPath: LoopIndex[];
  status: string;
  outputs?: unknown;
  /** Saved before the outputs were downloaded; such a pin restores as `not-downloaded`. */
  outputsDeferred?: true;
  error?: unknown;
  code?: string;
  pinned: boolean;
}

export interface SavedPins {
  version: 1;
  runId?: string;
  runStatus?: string;
  triggerOutputs?: unknown;
  safeMode: boolean;
  pins: SavedPin[];
}

/** What is saved of a replay, and what loading gives back. */
export interface SavedPinsState {
  /** The cloud run the pins were taken from (absent for pins that never came from one). */
  runId?: string;
  runStatus?: string;
  /** The trigger's recorded outputs (`{ headers, body }`), used whole as the run input. */
  triggerOutputs?: unknown;
  pins: CloudPin[];
  safeMode: boolean;
}

export function serializePins(state: SavedPinsState): SavedPins {
  return {
    version: 1,
    ...(state.runId !== undefined ? { runId: state.runId } : {}),
    ...(state.runStatus !== undefined ? { runStatus: state.runStatus } : {}),
    ...(state.triggerOutputs !== undefined ? { triggerOutputs: state.triggerOutputs } : {}),
    safeMode: state.safeMode,
    pins: state.pins.map((p) => ({
      name: p.name,
      iterationPath: p.iterationPath,
      status: p.status,
      ...(p.outputs !== undefined ? { outputs: p.outputs } : {}),
      ...(p.outputsDeferred ? { outputsDeferred: true as const } : {}),
      ...(p.error !== undefined ? { error: p.error } : {}),
      ...(p.code !== undefined ? { code: p.code } : {}),
      pinned: p.pinned,
    })),
  };
}

const isLoopIndex = (i: unknown): i is LoopIndex =>
  !!i && typeof i === 'object' && typeof (i as LoopIndex).scopeName === 'string' && Number.isInteger((i as LoopIndex).itemIndex);

/** Whether `value` looks like saved pins (the version and a pin list), without checking each pin. */
export function isSavedPins(value: unknown): value is SavedPins {
  return !!value && typeof value === 'object' && (value as SavedPins).version === 1 && Array.isArray((value as SavedPins).pins);
}

/**
 * Restore saved pins into the flow they are loaded into (re-classified: an action that is gone
 * is "not in this flow"). Null for anything that is not a well-formed pin set.
 */
export function deserializePins(saved: unknown, ir: FlowIR): SavedPinsState | null {
  if (!isSavedPins(saved)) return null;
  const pins: CloudPin[] = [];
  for (const p of saved.pins) {
    if (!p || typeof p !== 'object' || typeof p.name !== 'string' || !Array.isArray(p.iterationPath) || !p.iterationPath.every(isLoopIndex)) return null;
    pins.push({
      name: p.name,
      iterationPath: p.iterationPath,
      status: typeof p.status === 'string' ? p.status : 'Succeeded',
      ...(p.outputs !== undefined ? { outputs: p.outputs } : {}),
      ...(p.outputsDeferred ? { outputsDeferred: true as const } : {}),
      ...(p.error !== undefined ? { error: p.error } : {}),
      ...(p.code !== undefined ? { code: p.code } : {}),
      external: false,
      available: true,
      pinned: !!p.pinned,
    });
  }
  return {
    ...(saved.runId !== undefined ? { runId: saved.runId } : {}),
    ...(saved.runStatus !== undefined ? { runStatus: saved.runStatus } : {}),
    ...(saved.triggerOutputs !== undefined ? { triggerOutputs: saved.triggerOutputs } : {}),
    safeMode: saved.safeMode !== false,
    pins: reclassifyPins(pins, ir),
  };
}

/**
 * The file the Pins pane exports for `flowforger run --replay-file`: saved pins plus where they
 * came from. Pins whose outputs were never downloaded are left out — there is nothing in them
 * to replay, and a loop's local actions would otherwise add one empty entry per iteration.
 */
export interface ReplayFile extends SavedPins {
  /** The flow the pins were exported from (for the reader; not checked). */
  flowName?: string;
  exportedAt?: string;
}

export function toReplayFile(state: SavedPinsState, meta: { flowName?: string; exportedAt?: string } = {}): ReplayFile {
  const saved = serializePins(state);
  return {
    ...saved,
    ...(meta.flowName ? { flowName: meta.flowName } : {}),
    ...(meta.exportedAt ? { exportedAt: meta.exportedAt } : {}),
    pins: saved.pins.filter((p) => !p.outputsDeferred),
  };
}
