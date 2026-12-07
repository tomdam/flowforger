/**
 * JSON form of the errors a run records.
 *
 * A failed action's trace entry (and its `ctx.actions` record) keeps the thrown Error itself, so a
 * host can show its stack. But an Error's `message` and `stack` are not enumerable, and
 * `JSON.stringify` writes only enumerable own properties: a plain Error came out as `{}` and a
 * subclass as `{ name }`, so `flowforger run --json` and the MCP debug views lost the reason for
 * every failure that was not an HTTP status (FF-6). Anything written as JSON goes through these.
 */

/**
 * An Error as `{ message, name?, ...its own fields }` (`name` left out when it is plain 'Error',
 * the stack always left out); any other value as it is.
 */
export function errorToJson(err: unknown): unknown {
  if (!(err instanceof Error)) return err;
  const out: Record<string, unknown> = { message: err.message };
  if (err.name && err.name !== 'Error') out.name = err.name;
  for (const [key, value] of Object.entries(err)) {
    if (!(key in out)) out[key] = value;
  }
  return out;
}

/** A `JSON.stringify` replacer writing every Error in the value with `errorToJson`. */
export function jsonErrorReplacer(_key: string, value: unknown): unknown {
  return errorToJson(value);
}
