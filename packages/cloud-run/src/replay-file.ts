/**
 * A replay file: a cloud run downloaded somewhere else, replayed where nothing is signed in.
 * Two shapes are read — the web app's Pins pane export (`ReplayFile`, saved pins) and a whole
 * run as `flowforger run-show --json` prints it — and both end as pins classified against the
 * flow they will be applied to. Hosts: `flowforger run --replay-file` and the VS Code debugger's
 * `replayFile` launch option.
 */
import type { FlowIR } from '@flowforger/ir';
import type { CloudTraceEntry } from './cloud-trace.js';
import { cloudRunToPins, type CloudPin } from './pins.js';
import { deserializePins, isSavedPins } from './saved-pins.js';

/** The pins a replay starts from, whichever way they were obtained. */
export interface ReplayPins {
  triggerOutputs?: unknown;
  pins: CloudPin[];
}

/** A replay file's contents, classified against the local flow. */
export interface ReplayFileContents extends ReplayPins {
  /** `run`: a whole run in the trace shape (`run-show --json`). `pins`: a Pins pane export. */
  kind: 'run' | 'pins';
  runId?: string;
  status?: string;
  /**
   * External actions with recorded outputs that the file leaves unpinned (unchecked in the Pins
   * pane before the export), by name with the number of iterations. Safe mode stops before them.
   */
  unpinned: Array<{ name: string; count: number }>;
}

/** Thrown for a file that is not a replay file; the message says what was expected. */
export class ReplayFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReplayFileError';
  }
}

const EXPECTED = "expected a file exported from the web app's Pins pane (\"Export\"), or the output of 'flowforger run-show --json'";

function isTraceEntry(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const entry = e as CloudTraceEntry;
  if (typeof entry.name !== 'string' || typeof entry.status !== 'string') return false;
  if (entry.children !== undefined && !(Array.isArray(entry.children) && entry.children.every(isTraceEntry))) return false;
  if (entry.iterations !== undefined) {
    if (!Array.isArray(entry.iterations)) return false;
    for (const it of entry.iterations) {
      if (!it || typeof it !== 'object' || !Number.isInteger(it.index) || !Array.isArray(it.actions) || !it.actions.every(isTraceEntry)) return false;
    }
  }
  return true;
}

/**
 * Read a replay file's parsed JSON: either a Pins pane export (saved pins, taken as exported —
 * a pin unchecked there stays unpinned here) or a whole run as `run-show --json` prints it
 * (every external action pinned, as `--replay-run` does). Both are classified against `localIr`.
 */
export function readReplayFile(json: unknown, localIr: FlowIR): ReplayFileContents {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new ReplayFileError(`not a replay file: ${EXPECTED}`);
  const obj = json as Record<string, unknown>;

  if (Array.isArray(obj.trace)) {
    if (!obj.trace.every(isTraceEntry)) throw new ReplayFileError(`the 'trace' is not a run trace: ${EXPECTED}`);
    const { triggerOutputs, pins } = cloudRunToPins(obj.trace as CloudTraceEntry[], localIr);
    return {
      kind: 'run',
      ...(typeof obj.runId === 'string' ? { runId: obj.runId } : {}),
      ...(typeof obj.status === 'string' ? { status: obj.status } : {}),
      ...(triggerOutputs !== undefined ? { triggerOutputs } : {}),
      pins,
      unpinned: [],
    };
  }

  if (isSavedPins(obj)) {
    const state = deserializePins(obj, localIr);
    if (!state) throw new ReplayFileError(`the 'pins' list is malformed (every pin needs a name and an iterationPath): ${EXPECTED}`);
    const counts = new Map<string, number>();
    for (const p of state.pins) {
      if (p.external && p.available && !p.pinned) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
    }
    return {
      kind: 'pins',
      ...(state.runId !== undefined ? { runId: state.runId } : {}),
      ...(state.runStatus !== undefined ? { status: state.runStatus } : {}),
      ...(state.triggerOutputs !== undefined ? { triggerOutputs: state.triggerOutputs } : {}),
      pins: state.pins,
      unpinned: [...counts].map(([name, count]) => ({ name, count })),
    };
  }

  throw new ReplayFileError(`not a replay file (no 'trace' and no 'pins'): ${EXPECTED}`);
}
