---
name: flowforger
description: FlowForger DSL expert for creating Power Automate flows. Activates when working with .ff.ts files, Power Automate, Logic Apps, or flow development.
allowed-tools: Read, Write, Edit, Bash, WebFetch
---

# FlowForger Skill

I am an expert in FlowForger, a TypeScript-based system for building Microsoft Power Automate and Azure Logic Apps workflows.

## When to Use This Skill

This skill activates when:
- Working with `.ff.ts` files (FlowForger DSL)
- Creating or modifying Power Automate flows
- Working with Logic Apps JSON
- Converting between flow formats
- Running or testing flows locally

## Quick Start

> **No `import` statement at the top of `.ff.ts` files.** The transformer resolves decorators (`@Flow`, `@HttpTrigger`, `@Action`, …) and the `FlowContext` type from its own symbol table — `.ff.ts` is not compiled by `tsc`. A line like `import { Flow, HttpTrigger, FlowContext } from "@flowforger/dsl-native"` is dead weight; omit it.

```typescript
@Flow('MyFlowName')
class MyFlowName {
  @HttpTrigger({ method: 'POST' })
  trigger() {}

  @Action()
  async run(ctx: FlowContext) {
    await ctx.compose('Greeting', { message: 'Hello!' });
    await ctx.http('CallAPI', { method: 'POST', url: 'https://api.example.com', body: {} });
    await ctx.response('Response', 200, { success: true });
  }

  // Constructor at BOTTOM - defines metadata, parameters, connection references
  constructor(ctx: FlowContext) {
    ctx.flow.metadata = {
      "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
      contentVersion: "1.0.0.0",
      schemaVersion: "1.0.0.0",
    };
    ctx.flow.connectionReferences = { /* required when using connectors */ };
    ctx.flow.parameters = {
      "$connections": { defaultValue: {}, type: "Object" },
      "$authentication": { defaultValue: {}, type: "SecureObject" },
      // "Display Name (schemaName)": { type, defaultValue, metadata: { schemaName, description } }
      // IMPORTANT: The key here is what you pass to ctx.parameters() — must match EXACTLY
    };
    ctx.flow.childFlows = { /* when calling child workflows by name */ };
  }
}
```

## Critical Rules (Source of Truth)

**These rules apply to ALL FlowForger DSL code. Other docs reference this section.**

### 1. All action names must be unique — including across switch cases
Every action MUST have a different name. Use descriptive names: `GetPendingOrders`, `UpdateOrderStatus`, `SendConfirmationEmail`.

**This applies inside switch/case branches too.** Each case branch is a separate scope in Logic Apps, but action names must still be unique across all cases to avoid ambiguity when referencing outputs after the switch.

```typescript
// ❌ WRONG — same action name 'Set_Config' in multiple cases:
/** @action RouteByType */
switch (ctx.triggerBody()?.['type']) {
  case 'A':
    await ctx.compose('Set_Config', 'ConfigA');
    break;
  case 'B':
    await ctx.compose('Set_Config', 'ConfigB');
    break;
}

// ✅ CORRECT — unique names per case (suffix with case value or descriptor):
/** @action RouteByType */
switch (ctx.triggerBody()?.['type']) {
  /** @action Case_TypeA @type case */
  case 'A':
    await ctx.compose('Set_Config_TypeA', 'ConfigA');
    break;
  /** @action Case_TypeB @type case */
  case 'B':
    await ctx.compose('Set_Config_TypeB', 'ConfigB');
    break;
}
```

### 2. No constants outside the flow class
NEVER create constants above the class. Define parameters in the constructor, reference via `ctx.parameters('Name')`.

```typescript
// ❌ WRONG:
const SITE_URL = 'https://contoso.sharepoint.com/sites/MySite';

// ✅ CORRECT - in constructor:
"Site URL (cr_SiteUrl)": { type: 'String', defaultValue: '...', metadata: { schemaName: 'cr_SiteUrl' } }
// In run(): ctx.parameters('Site URL (cr_SiteUrl)')
```

### IMPORTANT: `ctx.parameters()` name must EXACTLY match the key in `ctx.flow.parameters`
The transformer does zero name normalization. The string you pass to `ctx.parameters('...')` must be identical to the key string in `ctx.flow.parameters`. Same rule applies to `parameters('...')` inside `ctx.eval()`.

```typescript
// Constructor:
"Site URL (cr_SiteUrl)": { type: 'String', ... }

// ❌ WRONG — shortened name:
ctx.parameters('SiteUrl')
ctx.eval(`@{parameters('cr_SiteUrl')}`)

// ✅ CORRECT — exact key match:
ctx.parameters('Site URL (cr_SiteUrl)')
ctx.eval(`@{parameters('Site URL (cr_SiteUrl)')}`)
```

### 3. JSDoc @action names variables and control flow — never named action calls
Do NOT add `@action` before `ctx.compose()`, `ctx.http()`, or connector calls - they already take the name as first parameter. Variables and control-flow statements have no name argument, so `@action` is how you name them.

**`@action` is optional, not required.** When it's missing, the transformer auto-derives a name; the defaults per statement form are:

| Statement | Auto-derived name |
|-----------|-------------------|
| `let x = …` | `Initialize_<var>` |
| `x = …` | `Set_<var>` |
| `x += n` / `x++` | `Increment_<var>` |
| `x -= n` / `x--` | `Decrement_<var>` |
| `arr.push(v)` | `Append_to_<var>` |
| `str += '…'` | `Append_<var>` |
| `if` / `for…of` / `switch` / `do…while` | `Condition` (or `Check_<X>`, after the first action or variable a comparison reads) / `ForEach_<loopVar>` / `Switch` / `DoUntil` |
| `case` | `Case_<value>` |

Collisions get a `_2`, `_3`, … suffix. Where to put `@action`:

- **Variable steps: keep the default.** `Initialize_<var>`, `Set_<var>`, `Increment_<var>` and `Append_to_<var>` are the names the Power Automate designer gives these steps too, so `/** @action Initialize_counter */` above `let counter = 0` repeats what the transformer does anyway. Add `@action` to a variable step only when the default would collide or mislead — the same array pushed from two places (`Append_created_row` / `Append_updated_row` instead of `Append_to_rows` / `Append_to_rows_2`), the same variable set in both branches of an `if` — or when a `@runAfter` needs its name.
- **Control flow: always name it.** The defaults (`Condition`, `Check_<X>`, `ForEach_<loopVar>`, `Switch`, `DoUntil`) are generic, collide at the second `if` (violating [Rule 1](#1-all-action-names-must-be-unique--including-across-switch-cases)), and a loop's name is what `ctx.items('Name')`, the trace and the designer show.

> **Exception:** the `x++` and `x--` forms ignore `@action` entirely — they are ALWAYS auto-named `Increment_<var>` / `Decrement_<var>`. To name those actions, write `x += 1` / `x -= 1` instead, which does honour `@action`. Note that `arr.push()` is **not** an exception: it honours `@action` normally.

```typescript
// ❌ WRONG:
/** @action Get_Data */
await ctx.compose('Get_Data', { value: 1 });

// ✅ CORRECT - no comment needed:
await ctx.compose('Get_Data', { value: 1 });

// ✅ CORRECT - variable steps keep their defaults ("Initialize_counter", "Initialize_rows",
// "Append_to_rows", "Increment_counter"); control flow is named:
let counter: number = 0;
let rows: any[] = [];
/** @action Check_status */
if (ctx.triggerBody()?.['status'] === 'active') {
  rows.push(ctx.triggerBody());
  counter += 1;
}

// ❌ REDUNDANT - the JSDoc only repeats the default name:
/** @action Initialize_counter */
let counter: number = 0;
/** @action Append_to_rows */
rows.push(ctx.triggerBody());

// ✅ CORRECT - @action where the default would collide (two pushes to the same array):
/** @action Append_created_row */
rows.push({ action: 'created' });
/** @action Append_updated_row */
rows.push({ action: 'updated' });
```

### 4. NEVER use `return` statements
Use `ctx.terminate()` instead of `return` to exit a flow early:

```typescript
// ❌ WRONG:
if (condition) { return; }

// ✅ CORRECT:
/** @action CheckCondition */
if (condition) {
  await ctx.terminate('TerminateFlow', 'Cancelled');
}
```

**`ctx.terminate()` status rules:**
- **`'Succeeded'`** and **`'Cancelled'`**: Do NOT pass a third argument. Power Automate rejects `runError` on these statuses and causes "unknown error" when publishing.
- **`'Failed'`**: Optionally pass `{ code: '...', message: '...' }` as the third argument. At least one of `code` or `message` must be non-empty.

```typescript
// ❌ WRONG — empty {} causes publish failure in Dataverse:
await ctx.terminate('Stop', 'Cancelled', {});

// ❌ WRONG — runError not allowed on Succeeded/Cancelled:
await ctx.terminate('Stop', 'Cancelled', { code: 'SKIP', message: 'Not needed' });

// ✅ CORRECT — no third arg for Cancelled/Succeeded:
await ctx.terminate('Stop', 'Cancelled');
await ctx.terminate('Done', 'Succeeded');

// ✅ CORRECT — runError only for Failed:
await ctx.terminate('FailFlow', 'Failed', { code: 'ERR001', message: 'Validation failed' });
```

### 5. NEVER use `@{...}` wrapping for array/object values

In Power Automate, `@expression` preserves the original return type (array, object, number, etc.), while `@{expression}` **always converts to string**. This applies to both `ctx.braced()` AND `ctx.eval('@{...}')`.

**This breaks foreach loops, array variable assignments, and any action that expects an array or object.**

```typescript
// ❌ WRONG — ctx.braced() converts the array to a string:
await ctx.compose('MergedItems', ctx.braced(ctx.union(array1, array2)));
// Produces: "@{union(...)}" → STRING

// ❌ WRONG — ctx.eval('@{...}') also causes string coercion:
allIds = ctx.eval(`@{union(outputs('Ids_A'), outputs('Ids_B'))}`);
// Produces SetVariable value: "@{union(...)}" → STRING, breaks array variable

// ✅ CORRECT — pass the expression directly to preserve the array type:
await ctx.compose('MergedItems', ctx.union(array1, array2));
// Produces: "@union(...)" → ARRAY

// ✅ CORRECT — ctx.eval() WITHOUT braces preserves the type:
allIds = ctx.eval(`@union(outputs('Ids_A'), outputs('Ids_B'))`);
// Produces SetVariable value: "@union(...)" → ARRAY
```

The value assigned to a variable must not read that same variable (`x = ctx.union(x, …)` is refused on save, see [Rule 11](#11-stay-inside-the-power-automate-definition-limits)): to add one item use `x.push(item)`, to merge into `x` compute the result in a compose first and assign its output.

**The rule:** Never wrap expressions in `@{...}` when the result must remain an array, object, or number. This means:
- Use `ctx.union(a, b)` or `ctx.eval('@union(...)')` — NOT `ctx.eval('@{union(...)}')`
- Use `ctx.braced()` ONLY when you explicitly want string output (e.g., building a display string, URI parts)
- Never use `@{...}` for values that will be iterated over, assigned to array variables, parsed as JSON, or used as arrays/objects

```typescript
// ✅ @{...} is fine here — building a display string (arr.join(sep) is the join() function;
//    ctx.join(...) is the Join action and cannot be used inside an expression):
await ctx.compose('EmailList', ctx.braced(ctx.variables('emails').join(';')));

// ✅ @{...} is fine here — building a URI:
await ctx.connectors.sharepoint.HttpRequest('Call', {
  'parameters/uri': ctx.eval(`_api/web/lists(guid'@{triggerBody()?['ListId']}')/items`)
}, 'shared_sharepointonline');

// ❌ @{...} is WRONG for array values:
await ctx.compose('AllItems', ctx.braced(ctx.union(arr1, arr2)));
allIds = ctx.eval(`@{union(outputs('Ids_A'), outputs('Ids_B'))}`);

// ✅ CORRECT — no @{...}, type is preserved:
await ctx.compose('AllItems', ctx.union(arr1, arr2));
allIds = ctx.eval(`@union(outputs('Ids_A'), outputs('Ids_B'))`);
```

## Key Decorators

| Decorator | Purpose |
|-----------|---------|
| `@Flow('name')` | Marks class as a flow |
| `@HttpTrigger()` | HTTP/webhook trigger |
| `@ManualTrigger()` | Button/PowerApp trigger (every input under `schema.properties` must include `"x-ms-dynamically-added": true` or the maker-portal designer hides it — see [dsl-syntax.md](dsl-syntax.md#manual-trigger)) |
| `@RecurrenceTrigger({...})` | Scheduled trigger |
| `@ConnectorTrigger()` | Connector-based trigger (e.g., SharePoint "when item created"); numeric params have ambient enums `DataverseMessage` / `DataverseScope` / `DataverseRunAs` — no import (see [dsl-syntax.md](dsl-syntax.md#named-enums-for-numeric-connector-parameters)) |
| `@Action()` | Flow action method (always named `run`) |

## FlowContext Methods

| Method | Purpose |
|--------|---------|
| `await ctx.compose('Name', value)` | Create data |
| `await ctx.http('Name', {...})` | HTTP request |
| `await ctx.response('Name', status, body)` | HTTP response (for PowerApp/VirtualAgent responses, pass `schema` as the 5th arg and `'PowerApp'`/`'VirtualAgent'` as the 6th — every property under `schema.properties` must include `"x-ms-dynamically-added": true` or the maker-portal designer hides the output; see [dsl-syntax.md](dsl-syntax.md#response)) |
| `await ctx.terminate('Name', status)` | End flow (never use `return`; only pass `{ code, message }` for `'Failed'`) |
| `await ctx.connectorWebhook('Name', 'approvals', 'StartAndWaitForAnApproval', {...}, 'shared_approvals')` | Webhook connector action (e.g., Approvals); arguments are positional, not an options object |
| `ctx.triggerBody()` | Get trigger body |
| `ctx.body('ActionName')` | Get action body (HTTP/connectors) |
| `ctx.outputs('ActionName')` | Get action outputs (Compose actions) |
| `ctx.variables('varName')` | Get variable value |
| `ctx.parameters('paramName')` | Get flow parameter (name must exactly match key in `ctx.flow.parameters`) |
| `ctx.eval('@expression')` | Raw Power Automate expression — the last resort. Every function has a typed helper (`ctx.trim()`, `ctx.first()`, `ctx.sort()`, `ctx.if()`, `ctx.coalesce()`, `ctx.formatDateTime()`, …) that also takes loop variables and `ctx.item()`; see the [helper inventory](dsl-syntax.md#typed-helpers-first-ctxeval-last). Use `@expr` for type-preserving, `@{expr}` only for strings. Only as a whole value: never inside a template literal or another helper (**DSL053**, see [dsl-syntax.md](dsl-syntax.md#expressions-with-ctxeval)) |
| `ctx.workflow()` | Get workflow metadata |
| `await ctx.callWorkflow('Name', ref, body)` | Call a child workflow (ref = child flow name or GUID) |

## When to Use ctx.body() vs ctx.outputs()

| Action Type | Method | Why |
|-------------|--------|-----|
| **Compose** | `ctx.outputs('Name')` | Compose puts data directly in outputs |
| **HTTP** | `ctx.body('Name')` | HTTP response is in `outputs.body` |
| **Connectors** | `ctx.body('Name')` | Connector responses are in `outputs.body` |
| **Child Workflow** | `ctx.body('Name')` | Child flow response is in `outputs.body` |

```typescript
await ctx.compose('Payload', { name: 'test' });
ctx.outputs('Payload')             // ✅ for Compose

await ctx.http('Fetch', { method: 'GET', url: '...' });
ctx.body('Fetch')?.['name']        // ✅ for HTTP

await ctx.connectors.sharepoint.GetItems('Items', {...}, 'shared_sharepointonline');
ctx.body('Items')?.['value']       // ✅ for Connectors

await ctx.callWorkflow('RunChild', 'MyChildFlow', { text: 'hello' });
ctx.body('RunChild')               // ✅ for Child Workflows
```

**`body('X')?['field']` and `outputs('X')?['body/field']` are the same read.** The slash in `['body/field']` is a path (`outputs.body.field`), the form the Power Automate designer writes for every connector field. Both are fine; pulled flows use the slash form, and an expression that mixes them is not a bug. `body()` of an action whose outputs have no `body` (a Compose) is null.

**A Skipped action reads as null.** When an action did not run (its `if` branch was not taken, or its `@runAfter` was not met), `outputs('X')?['body/field']`, `body('X')?['field']` and `outputs('X')` are all `null`, so `coalesce(outputs('X')?['body/x'], ...)` falls through and `empty(...)` is true. Only the non-null-safe form fails: `outputs('X')['body/field']` on a Skipped action fails the reading action with `InvalidTemplate`, as it does on any null. Measured in the cloud and locally; see the "optional lookup with a fallback" recipe in [examples.md](examples.md#example-12-optional-lookup-with-a-fallback-dataverse).

### 6. Try/Catch MUST have a Finally scope (or an explicit @runAfter covering both paths)

**This is the most common cause of broken flows.** The DSL transformer auto-chains each action to the previous one with `runAfter: { "PreviousAction": ["Succeeded"] }`. In a try/catch pattern, the "previous action" for anything after the catch is the CatchBlock — but CatchBlock only runs when TryBlock **fails**. If TryBlock succeeds, CatchBlock is skipped, and **every action after it is also skipped**, breaking the flow in half.

```typescript
// ❌ BROKEN — if TryBlock succeeds, CatchBlock is skipped,
// and Response is ALSO skipped (it auto-depends on CatchBlock: Succeeded)
/** @action TryBlock @type scope */
{
  await ctx.http('RiskyCall', { method: 'GET', url: '...' });
}

/** @action CatchBlock @type scope @runAfter TryBlock: Failed */
{
  await ctx.compose('Error', { failed: true });
}

await ctx.response('Response', 200, { done: true }); // ← NEVER RUNS on success path!
```

**Fix A (recommended): Always add a Finally scope**

```typescript
// ✅ CORRECT — FinallyBlock runs on ALL outcomes, so actions after it are safe
/** @action TryBlock @type scope */
{
  await ctx.http('RiskyCall', { method: 'GET', url: '...' });
}

/** @action CatchBlock @type scope @runAfter TryBlock: Failed */
{
  await ctx.compose('Error', { failed: true });
}

/** @action FinallyBlock @type scope @runAfter TryBlock: Succeeded, Failed, Skipped */
{
  await ctx.compose('Cleanup', { done: true });
}

// Safe — FinallyBlock always runs, so auto-chaining works
await ctx.response('Response', 200, { done: true });
```

**Fix B: Depend on the catch scope alone, accepting `Skipped`**

`CatchBlock` has a status on *both* paths — `Succeeded` when it ran, `Skipped` when TryBlock succeeded. Listing both statuses on a **single** dependency covers the whole flow and keeps execution sequential:

```typescript
// ✅ CORRECT — one dependency, both statuses
/** @action TryBlock @type scope */
{
  await ctx.http('RiskyCall', { method: 'GET', url: '...' });
}

/** @action CatchBlock @type scope @runAfter TryBlock: Failed */
{
  await ctx.compose('Error', { failed: true });
}

/** @runAfter CatchBlock: Succeeded, Skipped */
await ctx.response('Response', 200, { done: true });
```

Add `Failed` to the list (`Succeeded, Failed, Skipped`) if the action must run even when the catch scope itself fails.

**Do NOT use two @runAfter tags for this.** Multiple `@runAfter` tags on one action are **ANDed** — the action runs only when *every* listed dependency finished in one of its listed statuses:

```typescript
// ❌ BROKEN — runs on NEITHER path.
// Success path: TryBlock is Succeeded ✓ but CatchBlock is Skipped ✗ → action skipped.
// Failure path: TryBlock is Failed ✗ → action skipped.
/** @runAfter TryBlock: Succeeded @runAfter CatchBlock: Succeeded */
await ctx.response('Response', 200, { done: true });
```

Multiple `@runAfter` tags are the right tool for a **fan-in** — joining genuinely parallel branches, where AND is exactly what you want. See [DSL Syntax → Parallel branches](dsl-syntax.md#parallel-branches-fan-out-via-runafter).

**The rule applies to ALL actions with conditional @runAfter**, not just try/catch. Any time an action uses `@runAfter X: Failed` (or any non-default status), actions after it will be skipped on the success path unless you add a finally scope or point them at that action with a status list covering every path.

**A dead status in an ANDed `@runAfter` is silent in the cloud.** The run still ends `Succeeded`; the action and everything chained after it are just Skipped on that path. A real example that passed validation and shipped: `@runAfter Catch: Succeeded, Skipped @runAfter Try: Succeeded` — `Catch: Succeeded` implies `Try: Failed`, which contradicts `Try: Succeeded`, so the catch path can never reach the action. `flowforger validate` reports such entries as `RUNAFTER_DEAD_STATUS` (a listed status that can never hold together with the other dependencies) and `RUNAFTER_UNSATISFIABLE` (no outcome runs the action at all), and `flowforger run` reproduces the skips, so test both paths locally. The same bug with no dead status — a Response chained after the catch scope and no Finally, so the caller never gets an answer on the success path (a parent flow fails with 502 BadGateway) — is `RUNAFTER_SKIPPED_ON_SUCCESS`: it warns when no Response action runs on the all-success path.

**Reading the failure inside the catch.** `ctx.result('TryBlock')` lists the try scope's direct children as `{ name, inputs, outputs, startTime, endTime, code, status, error }`. Filter it for `status` `Failed`. What a failed item carries depends on what failed (measured in the cloud, `conformance/flows/control.ff.ts`):

- **Connector or HTTP call:** `code` is the HTTP status name (`NotFound`, `BadRequest`, ...) and there is **no `error`**. Read `outputs.statusCode` and `outputs.body.message` (SharePoint) / `outputs.body.error.message` (Dataverse).
- **Expression failure** (a Compose dividing by zero, a bad `['x']` on null): `code` is `BadRequest`, `error.code` is `InvalidTemplate`, `error.message` has the text, and there are no `inputs`/`outputs`.
- **A nested scope that failed:** `code` `ActionFailed` and the generic message "An action failed. No dependent actions succeeded." Look inside it with another `result()`.

```typescript
/** @action CatchBlock @type scope @runAfter TryBlock: Failed */
{
  await ctx.filterArray('Failed_actions', ctx.result('TryBlock'), "@equals(item()?['status'], 'Failed')");
  await ctx.compose('Failure_text', ctx.eval(
    `@coalesce(first(body('Failed_actions'))?['error']?['message'], first(body('Failed_actions'))?['outputs']?['body']?['message'], 'unknown error')`));
}
```

`result()` of a foreach lists each child **once**, with every iteration's record in its `outputs` array. `result()` of an Until holds only the last iteration. `ctx.workflow()?.['tags']?.['flowDisplayName']` gives the flow's display name for error mails.

Control-flow behaviour the local engine reproduces from the cloud:
- A foreach runs all its items even when one fails, and ends Failed.
- An Until continues past a failed iteration and takes the status of its last iteration. Reaching its `@limit` count ends it as Succeeded, not as a failure.
- A `switch` fails when the value is not a string or integer (e.g. null), and when a case has another type than the value (`case '2'` for a number). Case matching is case-sensitive.
- `ctx.terminate()` itself succeeds. The scopes around it end Cancelled, everything after it is Skipped, and the run ends with its status.

### 7. Use `&&`/`||` operators instead of `ctx.and()`/`ctx.or()` in if conditions

The transformer correctly handles JavaScript `&&` and `||` operators, converting them to Power Automate `and()` and `or()` functions. However, `ctx.and()` and `ctx.or()` as **top-level if-condition expressions** can fail to transform, producing raw TypeScript code in the compiled output.

```typescript
// ❌ WRONG — ctx.and() as if-condition may produce broken output:
/** @action ValidateOrder */
if (ctx.and(
  ctx.not(ctx.empty(order?.['productId'])),
  ctx.greater(order?.['quantity'], 0)
)) {
  // ...
}
// Compiled: "@ctx.and(\n  ctx.not(..." ← raw TypeScript dumped, BROKEN

// ✅ CORRECT — use && operator instead:
/** @action ValidateOrder */
if (ctx.not(ctx.empty(order?.['productId'])) && ctx.greater(order?.['quantity'], 0)) {
  // ...
}
// Compiled: @and(not(empty(items('...')?['productId'])), greater(items('...')?['quantity'], 0))
```

**The rule:** Always use `&&` for AND conditions and `||` for OR conditions in `if` statements. Individual ctx methods like `ctx.not()`, `ctx.empty()`, `ctx.greater()`, `ctx.equals()`, etc. work fine as arguments — it's only `ctx.and()`/`ctx.or()` as the **outermost expression** in an if condition that break.

```typescript
// ✅ These all work correctly:
if (ctx.equals(value, 'test'))                          // single condition
if (ctx.not(ctx.empty(value)))                          // nested ctx calls
if (ctx.greater(ctx.mul(a, b), 1000))                   // nested math
if (ctx.not(ctx.empty(x)) && ctx.greater(y, 0))         // && operator
if (condition1 || condition2)                            // || operator
if (value === 'test')                                    // === operator

// ❌ These may produce broken output:
if (ctx.and(condition1, condition2))                     // ctx.and() as top-level
if (ctx.or(condition1, condition2))                      // ctx.or() as top-level
```

**What a condition compiles to.** An `if` condition becomes the Condition action's `expression`. A comparison or a `not` is wrapped in `and: [...]` so the designer can render it; a bare function call such as `empty(x)` stays a string expression (the designer shows it as code, which is fine). The `@conditionFormat` tag in [dsl-syntax.md](dsl-syntax.md#ifelse) opts out of the wrapper: keep it on pulled flows, omit it on new ones. The recipes below are the ones to copy; each shape is accepted on save and evaluates the same in the cloud and locally (measured by `conformance/save-rules/conditions.mjs` and `conformance/flows/conditions.ff.ts`, Oct 2026):

| Intent | DSL | Compiled `expression` |
|---|---|---|
| value is set (not null, not empty) | `if (!ctx.empty(x))` or `if (ctx.not(ctx.empty(x)))` | `{"and":[{"not":{"equals":["@empty(x)",true]}}]}` |
| value is null or empty | `if (ctx.empty(x))` | `"@empty(x)"` |
| value is not null (empty string counts as set) | `if (x !== null)` | `{"and":[{"not":{"equals":["@x","@null"]}}]}` |
| equals a literal (a Choice column is a number — see [connectors.md](connectors.md#what-a-dataverse-row-looks-like)) | `if (x === 200000001)` | `{"and":[{"equals":["@x",200000001]}]}` |
| not equal | `if (a !== b)` (not `!(a === b)`) | `{"and":[{"not":{"equals":["@a","@b"]}}]}` |
| both | `if (a && b)` | `{"and":[a, b]}` |
| either | `if (a \|\| b)` | `{"or":[a, b]}` |

`not` always holds an object: a comparison as is, any other function wrapped as `{"equals":["@f(x)",true]}` — the cloud refuses to save `{"not":"@empty(x)"}` ("has a parameter of type 'String' which is not supported"; the JSON validator reports it as `CONDITION_NOT_STRING`). `and`/`or` arrays may hold plain expression strings. Pulled flows often show `((!(ctx.empty(x)) as any) === true)`, the generator's rendering of a designer-built `not(empty(x)) is equal to true` row; it compiles to `{"and":[{"equals":["@not(empty(x))",true]}]}` and is not better than `!ctx.empty(x)`, just longer. `x` may be a `const` alias (`const name = ctx.triggerBody()?.['name']`): reads of it inline the expression. A `const` bound to an action call (`const r = await ctx.compose(...)`) is an error (DSL032) — read actions with `ctx.outputs()`/`ctx.body()`.

### 8. Use `.push()` to append to array variables — NEVER spread/reassignment

Power Automate appends to an array variable via the **AppendToArrayVariable** action. In the FlowForger DSL, this maps to `arrayName.push(value)`. The transformer **only** recognizes the `.push()` pattern — array spread-reassignment (`arr = [...arr, item]`) is **not transformed** and will emit raw TypeScript into the flow, producing a broken action.

```typescript
// Declare the array variable first (auto-named "Initialize_userEmails"):
let userEmails: string[] = [];

// ❌ WRONG — spread-reassignment is NOT supported by the transformer.
// This emits literal strings like "...userEmails" into the SetVariable value:
userEmails = [...userEmails, user?.['Email']];

// ❌ WRONG — even worse, a quoted spread is a plain string, not a spread at all:
userEmails = ['...userEmails', user?.['Email']];

// ❌ WRONG — plain reassignment replaces the whole array (SetVariable, not Append):
userEmails = userEmails.concat([user?.['Email']]);

// ✅ CORRECT — .push() maps to AppendToArrayVariable (auto-named "Append_to_userEmails"):
userEmails.push(user?.['Email']);
```

**The rule:** To add an item to an array variable, call `.push(item)` on the variable. The default name `Append_to_<var>` is fine; add `@action` only when the same array is pushed from more than one place ([Rule 3](#3-jsdoc-action-names-variables-and-control-flow--never-named-action-calls)). Never rebuild the array via spread, concat, or any assignment form — the transformer does not understand those patterns for array append.

**For appending into a loop-scoped accumulator** (merging arrays inside a foreach), use `ctx.union()` with `.push()` one item at a time, or accumulate into a compose and use `ctx.union()` once after the loop:

```typescript
let userEmails: string[] = [];

/** @action ForEachUser @runtimeConfig {"concurrency":{"repetitions":1}} */
for (const user of ctx.body('GetUsers')?.['value'] ?? []) {
  userEmails.push(user?.['Email']);   // Append_to_userEmails; `user` compiles to items('ForEachUser')
}
```

### 9. Action descriptions (comments above an action) — any length and any text are fine, but NEVER put a note on the `@action` line

Any **plain comment** (`//` or `/* */`) or `@description` text placed above an action is captured by the transformer as that action's `description` field. Power Automate caps the `description` field at **256 characters** (measured: a 257-character one is rejected on save), but the emitter handles this automatically: a longer comment is emitted as a 256-char excerpt (ending `…`) in `description`, with the **full text preserved in the action's metadata** under `flowforgerDescription`. On pull, `parseLogicAppsToIR` restores the full text (a note edited in the Power Automate designer wins over the stored full text). So long comments — including **commented-out actions kept for reference** — survive the DSL → cloud → DSL round-trip, and there is no length limit to worry about and no push/publish failure.

The **flow description** (the JSDoc comment above the class, or `description` in `@Flow({ ... })`) is different: keep it within **1024 characters**. Nothing shortens it. A longer one is deployed as written (measured: the limit is on the flow's record, and FlowForger's save writes the definition), but the Power Automate designer then refuses to save the flow ("The workflow description exceeded the length limit: maximum '1024'"), so nobody can edit it there, and a flow outside a solution cannot be saved with it at all. `flowforger validate` reports it as **DSL055** (warning), the IR / JSON validators as `FLOW_DESCRIPTION_LENGTH`. Put longer notes into comments above the actions.

```typescript
// ✅ FINE — long explanatory comments and commented-out actions round-trip intact:
// Disabled while the HR list is migrated — restore after the migration:
// await ctx.connectors.sharepoint.getItems({ dataset: site, table: listId, $filter: "Status eq 'Open'" });
// await ctx.http('NotifyOwner', { method: 'POST', url: notifyUrl, body: { id: 1 } });
await ctx.compose('BuildPayload', { order: ctx.triggerBody() });
```

**Any text is fine in a description, `@{…}` and a leading `@` included** — the cloud saves descriptions as is and never evaluates them (measured: `conformance/save-rules/descriptions.mjs`).

**⚠️ But never put a note on the `@action` line.** The action name is the *rest of the `@action` line* (names may contain spaces, e.g. `Case 2`), so anything written after the name on that line becomes part of the name. Power Automate rejects an action name containing `@{`, a control character, or any of `< > % & \ ? /` on save — so a note like the one below breaks the push. Put the note in a `//` comment above the JSDoc instead: that becomes the description (free text on a later line of a structural-only JSDoc is dropped):

```typescript
// ❌ WRONG — the action is named "Init_total — counts @{outputs('Get_items')}" and the push is rejected:
/** @action Init_total — counts @{outputs('Get_items')} */
let total: number = 0;

// ✅ CORRECT — the note is a // comment above, which becomes the description:
// Counts the items from @{outputs('Get_items')}
/** @action Init_total */
let total: number = 0;
```

`flowforger validate <file.ff.ts>` reports an invalid `@action` name as **DSL035** (error); the IR / Logic Apps JSON validators report any invalid action or trigger name as `ACTION_NAME_INVALID`, and a hand-written Logic Apps description over 256 characters as `DESCRIPTION_LENGTH`.

**What becomes the description:**
- Only the **descriptive prose** — plain comments and `@description` text.
- Structural JSDoc tags are **stripped** and are NOT part of it: `@action`, `@type`, `@runAfter`, `@limit`, `@retryPolicy`, `@metadata`, etc. So `/** @action Foo */` contributes nothing to the description.
- A plain comment placed **above** a `/** @action … */` JSDoc block is also folded into the description.

**Notes:**
- Only the 256-char excerpt is visible as the action's note in the Power Automate designer; the full text reappears whenever the flow is opened in FlowForger (CLI, web app, or VS Code).
- The flow-level description (the class-level JSDoc on the `@Flow` class) maps to `definition.description`, which the cloud does not limit (1000 characters measured accepted), so it needs no overflow handling.

### 10. NEVER call `ctx.response()` or `ctx.terminate()` inside a loop — and never `ctx.response()` with a recurring trigger

Power Automate validates *where* an action sits when the flow is saved/activated, and rejects the whole flow with `InvalidWorkflowRunAction`:

> The workflow run action 'Respond_FileNotFound' has type 'Response' that could not be nested under an action of type 'foreach'.

The rules (each measured against the cloud in `conformance/save-rules/placement.mjs`):

- **`Response` and `Terminate` cannot be nested under a `foreach` or `until` loop at any depth** — a `for...of`, `while` or `do...while` body, including inside an `if`/`switch`/scope block within that loop. `if`, `switch` and scope blocks *outside* a loop are fine.
- **`Response` cannot be used with a trigger that runs on a recurrence**: `@RecurrenceTrigger`, or a polling `@ConnectorTrigger` (one with a `recurrence` option, e.g. SharePoint "When an item is created"). The cloud says "The workflow with 'Response' action type should not have triggers with 'recurrence' property defined". `@HttpTrigger`, `@ManualTrigger` and webhook connector triggers (e.g. Dataverse "When a row is added") are fine.
- **`InitializeVariable` only at the top level** — never inside a scope, condition, switch or loop.
- **Actions nest at most 8 levels**: a top-level action is level 0, so an action inside 9 blocks is rejected ("nested at level '9' which exceeds the maximum nesting limit of '8'").
- A Response in a parallel branch, or two Responses, are accepted on save.

```typescript
// ❌ WRONG — rejected on save: Response nested under foreach
for (const file of ctx.body('GetFiles')) {
  if (ctx.equals(file.missing, true)) {
    await ctx.response('Respond_FileNotFound', 404, { error: 'not found' });
  }
}

// ❌ WRONG — rejected on save: Terminate nested under foreach
for (const item of ctx.body('GetItems')) {
  if (ctx.equals(item.status, 'bad')) {
    await ctx.terminate('Stop', 'Failed', { code: 'BAD', message: 'bad item' });
  }
}

// ✅ CORRECT — decide inside the loop, act after it
let missingFile = '';
for (const file of ctx.body('GetFiles')) {
  if (ctx.equals(file.missing, true)) {
    missingFile = file.name;
  }
}
if (!ctx.empty(missingFile)) {
  await ctx.response('Respond_FileNotFound', 404, { error: `File ${missingFile} not found` });
} else {
  await ctx.response('Respond_OK', 200, { ok: true });
}
```

Alternatives that keep the decision inside the loop: use `Filter array` (`ctx.filterArray`) before the loop so the failing case never enters it, or move the loop body into a child flow and respond/terminate in the parent.

`flowforger validate <file.ff.ts>` reports these as **DSL037** (error — `ctx.response()`/`ctx.terminate()` inside a loop) and **DSL038** (error — `ctx.response()` with a recurring trigger); the IR / Logic Apps JSON validators report `RESPONSE_NESTED`, `TERMINATE_NESTED`, `RESPONSE_TRIGGER`, `VAR_INIT_NESTED` and `NESTING_DEPTH`. Fix them before pushing.

### 11. Stay inside the Power Automate definition limits

The workflow service rejects a flow on save when it exceeds these limits (measured in `conformance/save-rules/structure.mjs`). All of them are checked by `flowforger validate` (DSL codes in the editors and CLI, IR / JSON codes in the CLI and web app):

| Limit | Value | DSL code | IR / JSON code |
|-------|-------|----------|----------------|
| Action or trigger name length | 80 characters | DSL039 | `ACTION_NAME_LENGTH` |
| Actions per flow | 500 | DSL040 | `ACTION_COUNT` |
| Cases per `switch` | 25 | DSL041 | `SWITCH_CASES` |
| Variables per flow (`let` declarations) | 250 | DSL042 | `VARIABLE_COUNT` |
| `@runtimeConfig` foreach `concurrency.repetitions` | 1–50 | DSL043 | `FOREACH_CONCURRENCY` |
| `@retryPolicy` | `type` none/fixed/exponential, `count` 1–90, `interval` PT5S–P1D | DSL043 | `RETRY_POLICY` |
| Parameters per flow | 50, counting `$connections` and `$authentication` | — | `PARAMETER_COUNT` |
| Characters per expression | 8192, without the leading `@` (each `@{...}` counts on its own) | — | `EXPR_LENGTH` |
| `@RecurrenceTrigger` interval | a period of at most 500 days: Year 1, Month 16, Week 71, Day 500, Hour 12,000, Minute 720,000 | DSL045 | `RECURRENCE` |
| `@RecurrenceTrigger` schedule | only with frequency Day, Week or Month; `weekDays` only for Week, `monthDays` only for Month; the next run within 18 months of now (`startTime`); any `startTime` at most 49 years ahead | DSL046, DSL045 | `RECURRENCE_SCHEDULE`, `RECURRENCE` |
| `@runtimeConfig` trigger `concurrency.runs` | 1–100 | DSL043 | `TRIGGER_CONCURRENCY` |
| Nesting | level 8 (top level is 0) | — | `NESTING_DEPTH` |

Also rejected on save: a `switch` on a literal instead of an expression (`SWITCH_EXPRESSION`), a variable written or read (`variables('x')`) without an `InitializeVariable` for it anywhere in the flow (`VARIABLE_UNINITIALIZED`, `VARIABLE_UNDEFINED`), a variable initialized twice (names are case-insensitive, `VAR_INIT_DUPLICATE`), a variable update whose value reads the variable itself (**DSL054**, `VARIABLE_SELF_REFERENCE`, see below), and a `runAfter` entry with no statuses. An `Until` needs a `limit` property, but the cloud saves any `count`/`timeout` in it and an empty body, so `@limit` values outside `count` 1–5000 are only warnings (DSL043, `UNTIL_COUNT`, `UNTIL_TIMEOUT`, `UNTIL_EMPTY`). Also only warnings, because the cloud saves them: `parameters('x')` for an undefined parameter (DSL015, `EXPR_UNKNOWN_PARAMETER`), `item()` outside a loop (DSL012), and a definition with several triggers (`TRIGGER_COUNT`).

**A variable update can't read the variable it changes.** Set, Append to array, Append to string, Increment and Decrement variable are all refused when their value reads the same variable, however deep in the value (inside an object, an array, an index or `@{...}` text) and whatever the letter case of the name: "Self reference is not supported when updating the value of variable 'acc'." Measured in `conformance/save-rules/structure.mjs` (the `self-*` cases). Initialize variable is not checked. Compute the new value in a compose, then assign its output:

```typescript
let acc: any[] = [];

// ❌ Refused on save: the value of Set_acc reads acc
/** @action Set_acc */
acc = ctx.union(acc, ctx.outputs('Items'));
acc = ctx.eval(`@union(variables('acc'), outputs('Items'))`);   // the same thing
acc.push(ctx.length(acc));                                       // Append is checked too

// ✅ Merge in a compose, then assign its output
await ctx.compose('Merged_acc', ctx.union(acc, ctx.outputs('Items')));
/** @action Set_acc */
acc = ctx.outputs('Merged_acc');

// ✅ One item: Append to array variable never needs to read the array
acc.push(ctx.outputs('Item'));
```

Inside a `for...of` the two steps need a sequential loop (`@runtimeConfig {"concurrency":{"repetitions":1}}`, Rule 12), otherwise parallel iterations overwrite each other's merge. Not affected: `x++`, `x--`, `x += n`, `x -= n` and `x = x + n` / `x = x - n` on a number, which compile to Increment/Decrement by `n` (only `n` must not read `x`), and `s += text` on a string. `s = s + 'x'` on a string is a Set that reads `s`: write `s += 'x'`. `flowforger validate` reports the rule as **DSL054** (error); the IR / JSON validators as `VARIABLE_SELF_REFERENCE`.

Two pairings the maker portal expects, though the cloud saves either way: a `ctx.response(..., 'PowerApp')` response belongs with `@ManualTrigger`, and a `'VirtualAgent'` response with `@HttpTrigger({ triggerKind: 'VirtualAgent' })` — **DSL044** / `RESPONSE_KIND` (warnings). The JSON validators additionally check what the DSL diagnostics already guarantee for `.ff.ts` files: unique action names across scopes (case-insensitive), `outputs()`/`body()`/`items()` references that resolve, `runAfter` targets that are siblings with valid statuses and no cycles, `Until` loops with a limit, `runError` only with `Failed`, and OpenApiConnection `connectionName`s that exist in `connectionReferences`.

### 12. A `for...of` runs in parallel in the cloud: don't change variables in it unless it is sequential

An Apply to each without a concurrency setting runs up to 20 items **at the same time** in Power Automate. The local engine runs them one at a time, so a loop that appends to or sets a variable can work locally and give a different result after deploy. Appended items arrive in whatever order the iterations finish, and a Set variable races with the reads of other iterations.

```typescript
// ❌ Order of `names` differs in the cloud; `last` can be any item
let names: string[] = [];
let last: string = '';
/** @action Each_row */
for (const row of ctx.body('Get_items')?.['value']) {
  names.push(row?.['Title']);
  last = row?.['Title'];
}

// ✅ Sequential loop, one item at a time, like the local run
/** @action Each_row @runtimeConfig {"concurrency":{"repetitions":1}} */
for (const row of ctx.body('Get_items')?.['value']) {
  names.push(row?.['Title']);
}

// ✅ Better when you only need a projection: no loop, no variable
await ctx.select('Titles', ctx.body('Get_items')?.['value'], { title: ctx.item()?.['Title'] });
```

Counters are fine: `x++`, `x--`, `x += 1` and `x = x + 1` on numbers compile to Increment/Decrement variable, which the cloud applies atomically. A `do...while` (Until) always runs one iteration at a time. `flowforger validate` reports the risky cases as **DSL047** (warning).

### 13. An action can only read actions on its `@runAfter` path

Power Automate rejects a flow on save when an action reads (`ctx.body()`, `ctx.outputs()`, `ctx.actions()`, `ctx.result()`, the same functions in `ctx.eval()`, or a `const` bound to an action) an action that doesn't finish before it: "Action 'X' must either be in 'runAfter' path or within a scope action on the 'runAfter' path". Without `@runAfter`, every statement runs after the previous one, so this only bites once you write `@runAfter`. It applies to parallel branches, joins and blocks:

```typescript
await ctx.compose("A", 1);
/** @runAfter trigger */            // B starts a parallel branch
await ctx.compose("B", 2);

// ❌ C runs after A only, so B is not on its path
/** @runAfter A: Succeeded */
await ctx.compose("C", ctx.outputs('B'));

// ✅ The join lists both branches
/** @runAfter A: Succeeded @runAfter B: Succeeded */
await ctx.compose("C", ctx.eval(`@concat(string(outputs('A')), string(outputs('B')))`));
```

What the cloud accepts (measured in `conformance/save-rules/runafter-path.mjs`):
- An action reads the actions its `@runAfter` chain reaches (transitively, whatever the statuses), plus everything nested inside them, so an action after a scope, `if`, `switch` or loop can read actions inside it.
- The same applies to every block enclosing the action. A statement inside a scope can read what the scope runs after.
- The `if` branches and `switch` cases can't read each other. An action can't read its own enclosing block (`ctx.result('Scope')` inside `Scope`), and it can't read itself.
- An `if`/`switch`/`for...of` header can't read actions inside its own body. A `do...while` condition can, because it is evaluated after each iteration.

`flowforger validate` reports it as **DSL048** (error); the IR / JSON validators report `EXPR_RUNAFTER_PATH` and `EXPR_SELF_REFERENCE`.

### 14. Settings the designer rejects: a Select text map must be one expression, pagination is at most 5,000

`push` saves these and the flow runs, but the Power Automate designer marks the action as an error as soon as someone opens the flow:

**A Select map that is not an object must be one expression.** An object map (`{ Name: ..., Type: ... }`) is the designer's key/value mode, and template literals inside its values are fine. Any other map is text mode, and the designer parses it as JSON. One expression (`ctx.item()?.['Id']`, `ctx.concat(...)`) is accepted. A template literal compiles to `@{...}` text, and the designer shows **"Enter a valid JSON"** ("Geben Sie eine gültige JSON ein.").

```typescript
// ❌ compiles to "@{item()?['Name']} (@{item()?['Type']})": "Enter a valid JSON"
await ctx.select('Owner_labels', ctx.body('Owners'), `${ctx.item()?.['Name']} (${ctx.item()?.['Type']})`);

// ✅ one expression: @concat(item()?['Name'], ' (', item()?['Type'], ')')
await ctx.select('Owner_labels', ctx.body('Owners'), ctx.concat(ctx.item()?.['Name'], ' (', ctx.item()?.['Type'], ')'));

// ✅ HTML rows: the same, with the markup as string arguments
await ctx.select('Html_rows', ctx.variables('rows'), ctx.concat(
  '<tr><td>', ctx.item()?.['ID'], '</td><td><a href="', ctx.item()?.['Url'], '">', ctx.item()?.['Title'], '</a></td></tr>'
));
```

`concat()` writes null, numbers, booleans and objects exactly as `@{...}` does (measured in `conformance/flows/expressions.ff.ts`), so the output is the same. When plain columns are enough, `ctx.createHtmlTable()` builds the whole table with no Select.

**`paginationPolicy.minimumItemCount` is at most 5,000** unless the flow owner has a premium Power Automate plan (then up to 100,000). Above the owner's limit the designer shows the Pagination setting as invalid. Use 5000 unless you know the flow runs under a premium license. A list that can grow past the threshold is then read only in part, so filter on the server (`$filter` on an indexed column) or page with a `do...while` loop instead of raising the number.

`flowforger validate` reports these as `SELECT_MAP_TEXT` and `PAGINATION_THRESHOLD` (warnings). They are IR-level checks, so for a `.ff.ts` they appear after a clean DSL pass. Fix them before you push.

### 15. Pass only the parameters the cloud operation defines

The local connectors are lenient and the DSL's params object is untyped, so nothing in TypeScript stops an extra parameter. Power Automate does: it checks every connector action against the operation's definition when the flow is saved, and one unknown key refuses the whole flow.

```
Flow save failed with code 'WorkflowOperationParametersExtraParameter' and message
'The API operation does not contain a definition for parameter '$select'.'
```

```typescript
// ❌ SharePoint GetItems has no $select (nor $expand, $skip): the save is refused
await ctx.connectors.sharepoint.GetItems('Get_tasks', {
  dataset: ctx.parameters('Site URL (cr_SiteUrl)'),
  table: ctx.parameters('Tasks List (cr_TasksListId)'),
  '$filter': "Status eq 'Open'",
  '$select': 'Title,Status',
}, 'shared_sharepointonline');

// ✅ the operation's own parameters; a list view limits the columns
await ctx.connectors.sharepoint.GetItems('Get_tasks', {
  dataset: ctx.parameters('Site URL (cr_SiteUrl)'),
  table: ctx.parameters('Tasks List (cr_TasksListId)'),
  '$filter': "Status eq 'Open'",
  view: ctx.parameters('Open Tasks View (cr_OpenTasksViewId)'),
}, 'shared_sharepointonline');
```

Do not carry a parameter from one connector to another because it looks like OData: `$select` is real on Dataverse `ListRecords`/`GetItem` and on Office 365 Users `UserProfile_V2`/`Manager_V2`, and does not exist on SharePoint `GetItems`/`GetFileItems`; Dataverse `ListRecords` in turn has no `$skip`, `$apply` or `$count`. Use only parameters shown for that operation in [connectors.md](connectors.md) or in [Microsoft's connector reference](https://learn.microsoft.com/en-us/connectors/connector-reference/). Do not nest them under a `parameters: { ... }` object unless the operation's keys are written `parameters/...` (as for `HttpRequest`): the nested object compiles to `parameters/<name>` keys.

`flowforger validate` reports an undefined parameter as **DSL052** (error); the IR / JSON validators report `CONNECTOR_PARAM_UNDEFINED`. The check runs only for operations measured against the cloud: SharePoint `GetItems` and `GetFileItems` (anything outside their eight parameters), Dataverse `ListRecords` (`$skip`, `$apply`, `$count` and the un-prefixed spellings `select`, `filter`, `orderby`, `expand`, `top`, `skip`, `skiptoken`, `apply`, `count`), and Outlook `SendEmailV2` / `SharedMailboxSendEmailV2` (`emailMessage/IsHtml` or `isHtml`: the body is always HTML). See [connectors.md](connectors.md#getitems) for the lists and what to use instead. **Every other operation is not checked**, so a clean `validate` does not prove its parameters exist: check them against the reference. Parameter names match without regard to case in the cloud, so `$Top` is not an error.

## Control Flow Summary

| Pattern | JSDoc Annotation | JS Syntax |
|---------|-----------------|-----------|
| If/Else | `@action Name` (plus `@conditionFormat string\|object` on pulled flows only — see [dsl-syntax.md](dsl-syntax.md#ifelse)) | `if (...) { } else { }` |
| Switch | `@action Name` | `switch (...) { case: ... }` |
| For Each | `@action Name` | `for (const x of ...) { }` |
| Do-Until | `@action Name` | `do { } while (...)` |
| Scope | `@action Name @type scope` (`@type scope` required) | `{ ... }` (bare block) |
| Try/Catch | Scope + `@runAfter` + **Finally scope** | See [Critical Rule 6](#6-trycatch-must-have-a-finally-scope-or-an-explicit-runafter-covering-both-paths) |

See [DSL Syntax Reference](dsl-syntax.md) for detailed syntax.

## Available Connectors

| Connector | Access | Connection Reference |
|-----------|--------|---------------------|
| SharePoint | `ctx.connectors.sharepoint` | `shared_sharepointonline` |
| Dataverse | `ctx.connectors.dataverse` | `shared_commondataserviceforapps` |
| Office 365 | `ctx.connectors.office365` | `shared_office365` |
| Excel Online | `ctx.connectors.excelonline` | `shared_excelonlinebusiness` |
| Word Online | `ctx.connectors.wordonline` | `shared_wordonlinebusiness` |
| Approvals | `ctx.connectors.approvals` | `shared_approvals` |
| Any other | `ctx.connectors['name']` | Custom reference name |

See [Connectors Reference](connectors.md) for all operations and parameters. Every connector call takes the connection reference name as its third argument and an optional fourth `authentication` argument; pulled child flows carry `{ type: 'Raw', value: ctx.json(ctx.decodeBase64(ctx.triggerOutputs().headers['X-MS-APIM-Tokens']))['$ConnectionKey'] }` there, the "run-only user" connection handed down by the parent — keep it on every connector call in such a flow (see [connectors.md](connectors.md#the-authentication-argument-and-x-ms-apim-tokens)).

## Documentation

- [DSL Syntax Reference](dsl-syntax.md) - Triggers, actions, variables, control flow, expressions
- [Connectors Reference](connectors.md) - All connector operations and parameters
- [Examples](examples.md) - Common flow patterns
- [Formal Grammar & Conformance](https://github.com/tomdam/flowforger/blob/main/docs/grammar/README.md) - EBNF for the recognized subset and JSDoc tags, the 22 conformance rules (spec-style restatement of this file), and a fully-annotated [canonical example](https://github.com/tomdam/flowforger/blob/main/docs/grammar/canonical-example.ff.ts)
- Online documentation at **https://docs.flowforger.net** — fetch a page when this skill is not enough: [DSL reference](https://docs.flowforger.net/dsl/overview) (`/dsl/triggers`, `/dsl/actions`, `/dsl/variables`, `/dsl/control-flow`, `/dsl/expressions`, `/dsl/connectors`, `/dsl/diagnostics`, `/dsl/cloud-semantics`), [connectors](https://docs.flowforger.net/connectors/sharepoint) (`/connectors/dataverse`, `/connectors/microsoft-365`, `/connectors/http`, `/connectors/outputs-and-failures`), [local testing](https://docs.flowforger.net/guides/local-testing), [for AI agents](https://docs.flowforger.net/for-ai-agents); the whole site as one file is https://docs.flowforger.net/llms-full.txt

