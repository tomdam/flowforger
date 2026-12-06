# FlowForger DSL — Conformance Rules

These are the constraints a **context-free grammar cannot express** — they depend on
cross-statement context (name uniqueness), control-flow semantics (try/catch wiring), or
downstream limits (Dataverse field sizes). A `.ff.ts` file can be perfectly valid TypeScript,
match the [recognized subset](./flowforger-dsl.ebnf), and still be a non-conformant flow if it
violates any rule below.

Each rule lists **where it is enforced or originates** so the spec can be kept honest. The
canonical authoring rules live in [`skills/flowforger/SKILL.md`](../../skills/flowforger/SKILL.md);
this document is the spec-style restatement. To see every rule applied in one coherent flow,
read [`canonical-example.ff.ts`](./canonical-example.ff.ts).

Severity legend:
- 🔴 **Hard** — produces a broken or unpublishable flow.
- 🟠 **Soft** — produces incorrect IR / silently wrong behavior.

---

## R1 — Action names must be globally unique 🔴

Every action, trigger, and control node must have a unique `name`, **including across switch
cases** (each case is a separate Logic Apps scope, but output references after the switch are
ambiguous if names collide).

```ts
// ❌ 'Set_Config' reused across cases
case 'A': await ctx.compose('Set_Config', 'A'); break;
case 'B': await ctx.compose('Set_Config', 'B'); break;

// ✅ unique per case
case 'A': await ctx.compose('Set_Config_TypeA', 'A'); break;
case 'B': await ctx.compose('Set_Config_TypeB', 'B'); break;
```

*Origin:* Logic Apps action-name namespace. *Enforce at:* `@flowforger/validator`.

---

## R2 — No declarations outside the flow class 🔴

No top-level `const`/`let`/`function` above the class. Externalize values as flow parameters in
the constructor and read them with `ctx.parameters('<exact key>')`.

```ts
// ❌
const SITE_URL = 'https://contoso.sharepoint.com/sites/x';

// ✅ constructor
ctx.flow.parameters = {
  "Site URL (cr_SiteUrl)": { type: 'String', defaultValue: '...', metadata: { schemaName: 'cr_SiteUrl' } }
};
// run()
ctx.parameters('Site URL (cr_SiteUrl)')
```

*Origin:* only the `@Flow` class is walked (`findFlowClass`). Top-level statements never reach IR.

---

## R3 — `ctx.parameters('X')` must match the parameter key EXACTLY 🟠

The transformer does **zero** name normalization. The string passed to `ctx.parameters(...)`
(and `parameters('...')` inside `ctx.eval`) must be byte-identical to the key in
`ctx.flow.parameters`.

```ts
// key: "Site URL (cr_SiteUrl)"
ctx.parameters('SiteUrl')                 // ❌ won't resolve
ctx.parameters('Site URL (cr_SiteUrl)')   // ✅
```

*Origin:* expression-transformer passes the literal through unchanged.

---

## R4 — `@action` is the *only* way to name variables/control flow, but it is optional 🟠

Two separate facts:

1. **Never put `@action` on a named action call.** `ctx.compose()` / `ctx.http()` / connector
   calls take their name as the first argument; an `@action` above them is wrong (ignored at
   best). Variable declarations and control-flow statements have no name argument, so `@action`
   is the *only* way to name them.
2. **`@action` is optional, not required.** When it is absent the transformer auto-derives a
   name — `Initialize_<var>` (`let x = …`), `Set_<var>` (`x = …`), `Increment_<var>`
   (`x += n`, `x++`), `Decrement_<var>` (`x -= n`, `x--`), `Append_to_<var>` (`arr.push(v)`),
   `Append_<var>` (`str += '…'`) for variables; `Condition` / `ForEach_<loopVar>` / `Switch` /
   `DoUntil` / `Case_<value>` for control flow, with a `_2`, `_3`, … suffix on collision.
   Providing one is *recommended*, because the defaults are generic and collide
   easily (two un-annotated `if`s both become `Condition`, violating R1 above),
   and a descriptive name is what later `ctx.outputs()`/`ctx.body()` references depend on.

The `x++` and `x--` forms **ignore** `@action` entirely — they are always auto-named
`Increment_<var>` / `Decrement_<var>`. Use `x += 1` / `x -= 1` to name them, or rename the
variable. `arr.push()` is not affected: it honours `@action` like any other statement.

```ts
await ctx.compose('Get_Data', { value: 1 });   // ✅ no JSDoc (the name is the first arg)

let counter: number = 0;                         // ✅ valid — auto-named "Initialize_counter"

/** @action Initialize_counter */
let counter2: number = 0;                        // ✅ valid — @action overrides the default name

if (cond) { /* ... */ }                          // ✅ valid — auto-named "Condition"
/** @action CheckStatus */
if (cond) { /* ... */ }                          // ✅ recommended — explicit, unique name
```

**`@type` follows a different rule:** it is **required only for `scope`** (a bare `{ }` block
becomes a Scope only with `@type scope`; without it the block is flattened and its actions
inlined). `if` / `foreach` / `switch` / `until` are recognized **structurally** by their
TypeScript statement kind, so omit `@type` on them — it is accepted but ignored, and the DSL
generator no longer emits it.

*Origin:* `action-collector.ts` (named actions) vs `variable-tracker.ts` /
`control-flow-analyzer.ts` (auto-named fallbacks); `transformer/index.ts` dispatches control flow
by statement kind and gates Scope on `@type scope`.

---

## R5 — Never use `return`; use `ctx.terminate()` 🔴

`return` is not lowered. Exit early with `ctx.terminate('Name', status)`.

```ts
// ❌
if (cond) { return; }

// ✅
/** @action Stop */
if (cond) { await ctx.terminate('Stop', 'Cancelled'); }
```

`terminate` status sub-rules:
- `'Succeeded'` / `'Cancelled'` → **do not** pass a third `runError` argument (Power Automate
  rejects it → "unknown error" on publish).
- `'Failed'` → may pass `{ code, message }`; at least one must be non-empty.

*Origin:* no IR mapping for `ReturnStatement`; Dataverse publish validation.

---

## R6 — Try/Catch must have a Finally scope (or explicit multi-status `@runAfter`) 🔴

The transformer auto-chains each action `runAfter` the previous one with `["Succeeded"]`. A
catch scope (`@runAfter Try: Failed`) only runs on failure, so anything after it is skipped on
the **success** path — silently breaking the flow in half.

```ts
/** @action TryBlock @type scope */
{ await ctx.http('RiskyCall', { method: 'GET', url: '...' }); }

/** @action CatchBlock @type scope @runAfter TryBlock: Failed */
{ await ctx.compose('Error', { failed: true }); }

// ✅ FinallyBlock runs on ALL outcomes, so auto-chaining after it is safe
/** @action FinallyBlock @type scope @runAfter TryBlock: Succeeded, Failed, Skipped */
{ await ctx.compose('Cleanup', { done: true }); }

await ctx.response('Response', 200, { done: true });
```

Generalization: **any** action whose `@runAfter` uses a non-default status leaves the success
path dangling; add a finally scope or an explicit multi-status `@runAfter` on the next action.

*Origin:* auto-`runAfter` chaining in the transformer.

---

## R7 — Use `&&` / `||` in if-conditions, not top-level `ctx.and()` / `ctx.or()` 🔴

`&&`/`||` are lowered to PA `and()`/`or()`. But `ctx.and(...)`/`ctx.or(...)` as the **outermost**
if-condition can fail to transform and dump raw TypeScript into the output. Nested `ctx.*`
helpers (`ctx.not`, `ctx.empty`, `ctx.greater`, …) are fine **as arguments**.

```ts
// ❌ outermost ctx.and
if (ctx.and(ctx.not(ctx.empty(x)), ctx.greater(y, 0))) { }

// ✅ && with ctx.* helpers as operands
if (ctx.not(ctx.empty(x)) && ctx.greater(y, 0)) { }
```

*Origin:* `transformCondition` handles binary `&&`/`||`; top-level `ctx.and`/`ctx.or` calls are
not special-cased.

---

## R8 — Append to array variables with `.push()` only 🟠

`AppendToArrayVariable` maps **only** from `arr.push(item)`. Spread-reassignment, `concat`, and
plain reassignment are not recognized and emit raw TypeScript or replace the whole array.

```ts
/** @action Initialize_userEmails */
let userEmails: string[] = [];

userEmails = [...userEmails, x];      // ❌ raw "...userEmails" string
userEmails = userEmails.concat([x]);  // ❌ becomes SetVariable, not append
userEmails.push(x);                   // ✅ AppendToArrayVariable
```

*Origin:* `variable-tracker.ts` recognizes the `.push()` call pattern only.

---

## R9 — Action/trigger descriptions over 256 characters overflow into metadata 🔴

**Action/trigger descriptions have no length limit.** Any plain comment (`//` or `/* */`) or
`@description` text above an action becomes the IR `description`. Power Automate caps the
Logic Apps `description` field of actions and triggers at **256 characters** (a 257-character one
is rejected on save), but the emitter handles overflow
automatically: a longer description is emitted as a 256-char excerpt (ending `…`) with the
full text preserved in the action's metadata under `flowforgerDescription`, and
`parseLogicAppsToIR` restores it on pull — so long comments (including commented-out code)
round-trip through the cloud intact.

The **flow description** (class JSDoc or `@Flow({ description })`) has no such overflow and is
limited to **1024 characters** (measured by `conformance/harness/flow-description-probe.mjs`: the
limit is on the workflow row's `description` column). A longer one deploys as written, but the
Power Automate designer then refuses to save the flow ("The workflow description exceeded the
length limit: maximum '1024'"). Warned by `DSL055` / `FLOW_DESCRIPTION_LENGTH`.

- Structural tags (`@action`, `@type`, `@runAfter`, `@limit`, `@metadata`, …) are stripped and
  are **not** part of the description.
- A plain comment placed above a `/** @action … */` block is folded into the description.

The **flow-level description** (the class-level JSDoc on the `@Flow` class) maps to
`definition.description`, which the cloud does not limit (1000 characters measured accepted).

*Origin:* `parseDescriptionFromJSDoc` / `getLeadingPlainCommentText`; overflow handling in
`@flowforger/emitter-logicapps` (`applyDescriptionAndMetadata`) and
`@flowforger/dsl-native` (`applyParsedDescription`).

---

## R10 — Don't `@{...}`-wrap values that must stay arrays/objects/numbers 🟠

In Power Automate `@expr` preserves type; `@{expr}` coerces to **string**. Wrapping a value that
must remain an array/object/number (foreach sources, array-variable assignments, JSON) in
`@{...}` — via `ctx.braced(...)` or `ctx.eval('@{...}')` — breaks it.

```ts
await ctx.compose('AllItems', ctx.union(a, b));                    // ✅ array preserved
allIds = ctx.eval(`@union(outputs('Ids_A'), outputs('Ids_B'))`);   // ✅ array preserved

await ctx.compose('AllItems', ctx.braced(ctx.union(a, b)));        // ❌ stringified
allIds = ctx.eval(`@{union(...)}`);                                // ❌ stringified
```

Use `@{...}` / `ctx.braced()` **only** for intentional string output (display strings, URI parts).

*Origin:* Power Automate expression evaluation semantics.

---

## R11 — Exactly one trigger and one action method 🔴

A conformant flow class has exactly one trigger member (`@HttpTrigger` / `@ManualTrigger` /
`@RecurrenceTrigger` / `@ConnectorTrigger`) and exactly one `@Action` method (conventionally
`run`). Missing either is a transform error.

Inside a `@ConnectorTrigger` return object, a value may be a member access on one of the
ambient connector enums (`DataverseMessage.*`, `DataverseScope.*`, `DataverseRunAs.*`, defined
in `@flowforger/ir` `connector-enums.ts`). The transformer resolves these statically to their
numeric value; the generator emits the member name for registered
(connector, operation, param) triples and the raw number otherwise. No import is required —
the names are ambient globals in the DSL type surface.

*Origin:* `findTriggerMethod` / `findActionMethod` throw when absent.

---

## R12 — Read results with the right accessor: `body()` vs `outputs()` 🟠

The accessor must match how Power Automate nests the action's result, or the reference
resolves to `null` at runtime (it compiles fine — there is no static error).

| Action kind | Accessor | Why |
|-------------|----------|-----|
| **Compose** | `ctx.outputs('Name')` | Compose puts the value directly in `outputs`. |
| **HTTP** | `ctx.body('Name')` | The response payload is under `outputs.body`. |
| **Connector** | `ctx.body('Name')` | Connector responses are under `outputs.body`. |
| **Child workflow** | `ctx.body('Name')` | The child's response is under `outputs.body`. |

```ts
await ctx.compose('Payload', { name: 'test' });
ctx.outputs('Payload')?.['name']               // ✅ Compose → outputs()

await ctx.http('Fetch', { method: 'GET', url: '...' });
ctx.body('Fetch')?.['name']                    // ✅ HTTP → body()

await ctx.connectors.sharepoint.GetItems('Items', {/*...*/}, 'shared_sharepointonline');
ctx.body('Items')?.['value']                   // ✅ Connector → body()
```

`ctx.outputs('Name')?.['body/...']` also works for any action (it walks the full outputs
path), but the table above is the idiomatic form.

*Origin:* Logic Apps result envelope shape (`outputs` vs `outputs.body`).

---

## R13 — `@ManualTrigger` inputs need `"x-ms-dynamically-added": true` 🔴

Every property under a `@ManualTrigger` `schema.properties` MUST include
`"x-ms-dynamically-added": true`. Without it the new Power Automate maker-portal designer
silently **hides** the input — the flow still runs, but makers cannot see or edit the
parameter. Also set `"x-ms-content-hint"` (e.g. `"TEXT"`, `"EMAIL"`, `"FILE"`) and a
`title` + `description` so the designer renders a proper label.

```ts
@ManualTrigger()
trigger(ctx: FlowContext) {
  return {
    schema: {
      type: 'object',
      properties: {
        recordId: {
          title: 'Record Id',
          type: 'string',
          description: 'Record Id',
          'x-ms-dynamically-added': true,   // ✅ required for designer visibility
          'x-ms-content-hint': 'TEXT',
        },
      },
      required: ['recordId'],
    },
  };
}
```

*Origin:* maker-portal designer input-discovery contract. *See:* [dsl-syntax.md](../../skills/flowforger/dsl-syntax.md#manual-trigger).

---

## R14 — `ctx.response` PowerApp / VirtualAgent outputs need a schema with `"x-ms-dynamically-added": true` 🔴

When a response is consumed by Power Apps or a Virtual Agent (e.g. "Respond to a PowerApp
or flow"), pass a `schema` as the **5th** argument and `'PowerApp'` (or `'VirtualAgent'`)
as the **6th**. The 4th argument is `headers` — pass `undefined` if none. Every property
under `schema.properties` MUST include `"x-ms-dynamically-added": true`, or the designer
hides the output and Power Apps cannot bind to it.

```ts
await ctx.response('Respond', 200, {
  IsAdmin: ctx.outputs('IsAdmin'),
  Kpi1: ctx.outputs('Kpi1Value'),
}, undefined, {
  type: 'object',
  properties: {
    IsAdmin: { type: 'boolean', title: 'IsAdmin', 'x-ms-dynamically-added': true },
    Kpi1:    { type: 'integer', title: 'Kpi1',    'x-ms-dynamically-added': true },
  },
}, 'PowerApp');
```

A plain HTTP response (no Power Apps / Virtual Agent consumer) does not need the schema:
`await ctx.response('Respond', 200, { ok: true });`

*Origin:* maker-portal designer output-discovery contract. *See:* [dsl-syntax.md](../../skills/flowforger/dsl-syntax.md#response).

---

## R15 — Never put a note on the `@action` line 🔴

The action name is the rest of the `@action` line (names may contain spaces, e.g. `Case 2`), so a
note written after the name on that line becomes part of the name. Power Automate rejects an
action name containing `@{`, a control character, or any of `< > % & \ ? /` on save
("The name of template action … is not defined or not valid" / "…has these invalid characters").
Put the note in a `//` comment above the JSDoc: that becomes the description (free text on a
later line of a structural-only JSDoc is not part of the name, but it is dropped).

```ts
// ❌ WRONG — rejected on push: the name is "Init_total — counts @{outputs('Get_items')}"
/** @action Init_total — counts @{outputs('Get_items')} */
let total: number = 0;

// ✅ CORRECT — the note in a // comment above becomes the description
// Counts the items from @{outputs('Get_items')}
/** @action Init_total */
let total: number = 0;
```

Descriptions themselves may contain anything: the cloud saves `@{…}` and a leading `@` in an
action, trigger or flow description as is and never evaluates it (an earlier version of this rule
forbade both; measured wrong, Oct 2026).

*Origin:* Logic Apps action-name rules, measured by `conformance/save-rules/descriptions.mjs`
(the `name-*` cases). *Enforced by:* `DSL035` (error) in `@flowforger/dsl-language-service`
(`flowforger validate <file.ff.ts>`, Monaco, VS Code) for `@action` values, and
`ACTION_NAME_INVALID` in `@flowforger/validator` for every action and trigger name in IR and
Logic Apps JSON.

---

## R16 — `ctx.response()` / `ctx.terminate()` never inside a loop; no `ctx.response()` with a recurring trigger 🔴

The workflow service validates action *placement* on save and rejects the flow with
`InvalidWorkflowRunAction` ("The workflow run action 'X' has type 'Response' that could not be
nested under an action of type 'foreach'"):

- `Response` and `Terminate` cannot be nested under a `Foreach` or `Until` action at any depth —
  the DSL's `for...of`, `while` and `do...while` bodies, including `if`/`switch`/scope blocks
  inside them. Outside a loop, `if`/`switch`/scope placement is fine.
- `Response` is rejected when the trigger has a recurrence ("The workflow with 'Response' action
  type should not have triggers with 'recurrence' property defined"): `@RecurrenceTrigger`, or a
  polling `@ConnectorTrigger` (one with a `recurrence` option). `@HttpTrigger`, `@ManualTrigger`
  and webhook connector triggers are fine.
- `InitializeVariable` only at the top level.
- Actions nest at most 8 levels, counting a top-level action as level 0.
- A `Response` in a parallel branch is accepted on save, although the Logic Apps docs forbid it.

```ts
// ❌ WRONG — rejected on save
for (const file of ctx.body('GetFiles')) {
  if (ctx.equals(file.missing, true)) {
    await ctx.response('Respond_FileNotFound', 404, { error: 'not found' });
  }
}

// ✅ CORRECT — record the decision in the loop, respond after it
let missingFile = '';
for (const file of ctx.body('GetFiles')) {
  if (ctx.equals(file.missing, true)) { missingFile = file.name; }
}
if (!ctx.empty(missingFile)) {
  await ctx.response('Respond_FileNotFound', 404, { error: `File ${missingFile} not found` });
} else {
  await ctx.response('Respond_OK', 200, { ok: true });
}
```

*Origin:* Logic Apps workflow validation, measured against the cloud by
`node conformance/harness/save-rules.mjs placement` (cases in `conformance/save-rules/placement.mjs`,
verdicts in `placement.cloud.json`, replayed by the validator's tests).
*Enforced by:* `DSL037` (loop) / `DSL038` (trigger) in `@flowforger/dsl-language-service`
(`flowforger validate <file.ff.ts>`, Monaco, VS Code), and `RESPONSE_NESTED` / `TERMINATE_NESTED` /
`RESPONSE_TRIGGER` / `VAR_INIT_NESTED` / `NESTING_DEPTH` in `@flowforger/validator` for IR and
Logic Apps JSON. `flowforger validate <file.ff.ts>` also runs the IR validator after a clean DSL
pass, so `NESTING_DEPTH` reaches DSL authors as well.

---

## R17 — Stay inside the Power Automate definition limits 🔴

The workflow service rejects a flow on save when a definition limit is exceeded. Every row is
measured against the cloud by `node conformance/harness/save-rules.mjs structure` (cases in
`conformance/save-rules/structure.mjs`); several differ from the
[published limits](https://learn.microsoft.com/power-automate/limits-and-config):

| Limit | Value |
|-------|-------|
| Action or trigger name length | 80 characters |
| Actions per flow | 500 |
| Cases per `switch` | 25 |
| Variables per flow | 250 |
| Foreach `concurrency.repetitions` (`@runtimeConfig`) | 1–50 |
| `@retryPolicy` | `type` none/fixed/exponential, `count` 1–90, `interval` PT5S–P1D |
| Trigger `concurrency.runs` | 1–100 |
| Parameters per flow | 50, counting `$connections` and `$authentication` |
| Characters per expression | 8192 without the leading `@`; each `@{...}` counts on its own |
| `@RecurrenceTrigger` interval | a period of at most 500 days: Year 1, Month 16, Week 71, Day 500, Hour 12,000, Minute 720,000, Second 43,200,000 |
| `@RecurrenceTrigger` schedule | only with frequency Day, Week or Month; `weekDays` only for Week, `monthDays` only for Month; next run within 18 months; any start at most 49 years ahead |
| Nesting | level 8 (a top-level action is level 0) |

Also rejected on save: a `switch` on a literal rather than an expression, a variable written or
read without an `InitializeVariable` anywhere in the flow, a variable initialized twice (names are
case-insensitive), a `runAfter` entry with no statuses, an `Until` without a `limit` property,
`runError` with a status other than `Failed`.

Saved by the cloud, so only warnings: an `Until` `count` outside 1–5000, a malformed `timeout`, or
an empty body; `parameters('x')` for an undefined parameter; `item()` outside a loop; several
triggers; and a `ctx.response(..., 'PowerApp')` / `'VirtualAgent'` response with a trigger the maker
portal would not pair it with.

*Enforced by:* `DSL039`–`DSL042`, `DSL043` (except `@limit`), `DSL045`, `DSL046` (errors), `DSL043`
on `@limit`, `DSL044` (warnings) in `@flowforger/dsl-language-service`; `ACTION_NAME_LENGTH`,
`ACTION_COUNT`, `SWITCH_CASES`, `SWITCH_EXPRESSION`, `VARIABLE_COUNT`, `FOREACH_CONCURRENCY`,
`TRIGGER_CONCURRENCY`, `RETRY_POLICY`, `PARAMETER_COUNT`, `EXPR_LENGTH`, `RECURRENCE`,
`RECURRENCE_SCHEDULE`, `VARIABLE_UNINITIALIZED`, `VARIABLE_UNDEFINED`, `VAR_INIT_DUPLICATE`,
`ACTION_NAME_DUPLICATE`, `EXPR_UNKNOWN_ACTION`, `EXPR_LOOP_REFERENCE` (for `items()`),
`RUNAFTER_UNKNOWN` / `RUNAFTER_STATUS` / `RUNAFTER_SELF` / `RUNAFTER_CYCLE`, `UNTIL_LIMIT`,
`TERMINATE_STATUS` / `TERMINATE_RUNERROR`, `CONNECTION_REF_MISSING` (errors) and `UNTIL_COUNT`,
`UNTIL_TIMEOUT`, `UNTIL_EMPTY`, `EXPR_UNKNOWN_PARAMETER`, `TRIGGER_COUNT`, `RESPONSE_KIND`
(warnings) in `@flowforger/validator`.

---

## R18 — Don't change variables inside a parallel `for...of` 🟠

A `for...of` without `@runtimeConfig {"concurrency":{"repetitions":1}}` is an Apply to each with
the default concurrency: Power Automate runs up to 20 iterations at once, while the local engine
runs them one at a time. `.push()` and string `+=` inside it append in completion order, and
`=` (Set variable) races with the reads of other iterations, so the deployed flow can produce a
different result than the local run. Make the loop sequential, or build the result with
`ctx.select()` / `ctx.filterArray()`. `++`, `--`, numeric `+=` and `x = x ± n` compile to
Increment/Decrement variable, which the cloud applies atomically, and are fine. A `do...while`
(Until) is always sequential.

*Origin:* [Apply to each concurrency](https://learn.microsoft.com/power-automate/guidance/coding-guidelines/implement-parallel-execution);
local-vs-cloud difference observed in `conformance/flows/loops.ff.ts`.
*Enforced by:* `DSL047` (warning) in `@flowforger/dsl-language-service`.

---

## R19 — Read only actions on the `@runAfter` path 🔴

An expression may reference (`body()`, `outputs()`, `actions()`, `result()`, or a `const` bound to
an action) only an action that is a transitive `@runAfter` predecessor of the reading action, or of
a block enclosing it, or that is nested inside such a predecessor. Everything else is rejected on
save: parallel branches, a join that doesn't list the branch it reads, forward references, the
other branch of an `if`/`switch`, the enclosing block itself, and an `if`/`switch`/`for...of`
header reading its own body. A `do...while` condition may read its body. An action reading itself
gets its own error ("The action cannot reference itself"). Without `@runAfter` every statement runs
after the previous one, so only flows with explicit `@runAfter` can break this rule.

*Origin:* measured in the cloud with `node conformance/harness/save-rules.mjs` (cases in
`conformance/save-rules/runafter-path.mjs`, verdicts in `runafter-path.cloud.json`).
*Enforced by:* `DSL048` (error) in `@flowforger/dsl-language-service`; `EXPR_RUNAFTER_PATH` /
`EXPR_SELF_REFERENCE` (errors) in `@flowforger/validator` for IR and Logic Apps JSON.

---

## R20 — A Select map that is not an object is one expression 🟠

`ctx.select(name, from, map)` with a non-object map is the designer's text mode, which the designer
parses as JSON. A template literal compiles to `@{...}` text, and the designer marks the action
"Enter a valid JSON". The cloud saves and runs it. Write the map as one expression, usually
`ctx.concat(...)`, which writes every value type the same way `@{...}` does.

*Origin:* designer error on a pushed flow (Oct 2026); `concat` vs `@{...}` measured in
`conformance/flows/expressions.ff.ts`.
*Enforced by:* `SELECT_MAP_TEXT` (warning) in `@flowforger/validator` for IR and Logic Apps JSON.

---

## R21 — Pagination threshold at most 5,000 🟠

`@runtimeConfig {"paginationPolicy":{"minimumItemCount":N}}` takes N up to 5,000 on Microsoft 365
licenses and up to 100,000 with a premium plan. Above the owner's limit the designer marks the setting invalid.

*Origin:* [Power Automate request limits](https://learn.microsoft.com/power-automate/limits-and-config).
*Enforced by:* `PAGINATION_THRESHOLD` (warning) in `@flowforger/validator`.

---

## R22 — Pass only the parameters the cloud operation defines 🔴

A connector action may carry only the parameters its cloud operation defines. Power Automate
refuses the flow on save otherwise: `WorkflowOperationParametersExtraParameter`, "The API
operation does not contain a definition for parameter '$select'". SharePoint `GetItems` and
`GetFileItems` define `dataset`, `table`, `$filter`, `$orderby`, `$top`, `folderPath`,
`viewScopeOption` and `view`: no `$select`, `$expand` or `$skip`. A nested `parameters: { ... }`
object compiles to `parameters/<name>` keys and fails the same way.

Dataverse `ListRecords` has no `$skip`, `$apply` or `$count`, and no un-prefixed spellings (`select`,
`filter`, `top`, ...). Outlook `SendEmailV2` and `SharedMailboxSendEmailV2` have no
`emailMessage/IsHtml`. Names match without regard to case (`$Top` is accepted).

*Origin:* measured in `conformance/save-rules/connector-params.mjs` (Dec 2026): every accepted and
every refused name was saved against the cloud. Microsoft's
[connector reference](https://learn.microsoft.com/en-us/connectors/connector-reference/) is not
the whole definition (Dataverse `ListRecords` accepts `accept`, which its table omits).
*Enforced by:* `DSL052` in `@flowforger/dsl-language-service`; `CONNECTOR_PARAM_UNDEFINED` in
`@flowforger/validator` (IR and Logic Apps JSON); the local SharePoint, Dataverse and Outlook
connectors refuse the same parameters at run time. Only operations listed in `@flowforger/connectors-shared`
(`cloud-operations.ts`) are checked.

---

## R23 — `ctx.eval('@…')` is a whole value, never part of another expression 🔴

`ctx.eval()` returns its text as written, `@` included. As a whole value (an action input, an
assigned value, an object property, an `if` condition, a loop source) that is right. Inside a
template literal, a typed helper, an operand of `+`, `!`, `? :` or `??`, the `@` lands inside the
compiled expression, and Power Automate refuses the flow on save: "The template language
expression '@if(...)' is not valid: the string character '@' at position '0' is not expected."
An `@` starts an expression and is never part of one: it is refused before an argument, before an
index, and anywhere inside `@{...}` (also `@{@'a'}`, `@{@1}`, `@{@@f()}` and `@{ @f()}`). Inside a
string literal it is text. `@@{` is an escaped `@{` and stays text whatever follows it.

```ts
await ctx.compose('T', `Names: ${ctx.eval(`@join(outputs('Items'), ', ')`)}`);   // ❌ "Names: @{@join(...)}"
await ctx.compose('T', ctx.concat('n=', ctx.eval(`@length(outputs('Items'))`)));  // ❌ "@concat('n=', @length(...))"
await ctx.compose('T', ctx.eval(`@outputs('Items')`)?.[0]);                      // ❌ "@@outputs('Items')?[0]": saved as text
await ctx.compose('T', `Names: ${ctx.outputs('Items').join(', ')}`);               // ✅ "Names: @{join(outputs('Items'),', ')}"
```

A property access on `ctx.eval('@…')` compiles to `@@…`, the escape for literal text: the cloud
saves it and the value is never evaluated. In an `if` condition the emitter deploys the operands
of `&&`, `||`, `!` and the comparisons as separate values, so `if (ctx.eval('@length(x)') > 1)` is
valid; an Until condition is deployed as written. `ctx.join(name, from, joinWith)` is the Join
action; the expression form is `arr.join(sep)`.

*Origin:* measured in `conformance/save-rules/expressions.mjs` (the `at-*` cases, Dec 2026).
*Enforced by:* `DSL053` (error) and `DSL033` (an `@` inside the eval text) in
`@flowforger/dsl-language-service`; `EXPR_NESTED_AT` (error) in `@flowforger/validator` for IR and
Logic Apps JSON; the engine fails the action with the cloud's message (`strayAtSigns` in
`@flowforger/expressions`). The transformer does not rewrite the text: `ctx.eval` stays "as written".

---

## R24 — A variable update never reads the variable it changes 🔴

Set, Append to array, Append to string, Increment and Decrement variable are refused on save when
their value reads the same variable: "Self reference is not supported when updating the value of
variable 'acc'." The reference counts at any depth of the value (an object property, an array
element, an index, `@{...}` text), and variable names ignore case. Initialize variable is not
checked. A string literal that merely spells `variables('acc')` is fine.

```ts
acc = ctx.union(acc, ctx.outputs('Items'));                       // ❌ Set_acc reads acc
acc = ctx.eval(`@union(variables('acc'), outputs('Items'))`);     // ❌ the same
acc.push(ctx.length(acc));                                        // ❌ Append is checked too
s = s + 'x';                                                      // ❌ a Set on a string; write s += 'x'

await ctx.compose('Merged_acc', ctx.union(acc, ctx.outputs('Items')));
acc = ctx.outputs('Merged_acc');                                  // ✅ compose, then assign its output
acc.push(ctx.outputs('Item'));                                    // ✅ one item
n = n + 1;  n += 2;  n++;                                         // ✅ Increment by a value that does not read n
```

In a `for...of` the compose-then-assign pair needs a sequential loop (R18).

*Origin:* measured in `conformance/save-rules/structure.mjs` (the `self-*` cases, Dec 2026).
*Enforced by:* `DSL054` (error) in `@flowforger/dsl-language-service`; `VARIABLE_SELF_REFERENCE`
(error) in `@flowforger/validator` for IR and Logic Apps JSON.

---

### Quick reference

| Rule | Summary | Severity |
|------|---------|----------|
| R1 | Globally unique action names (incl. across cases) | 🔴 |
| R2 | No declarations outside the flow class | 🔴 |
| R3 | `ctx.parameters()` exact key match | 🟠 |
| R4 | `@action` optional (auto-named) & never on named calls; `@type` required only for scope | 🟠 |
| R5 | No `return`; use `ctx.terminate()` | 🔴 |
| R6 | Try/Catch needs a Finally (or explicit `@runAfter`) | 🔴 |
| R7 | `&&`/`||` not top-level `ctx.and()`/`ctx.or()` | 🔴 |
| R8 | Append arrays with `.push()` only | 🟠 |
| R9 | Action/trigger descriptions over 256 chars overflow into metadata (no limit for authors; flow description at most 1024, DSL055) | 🔴 |
| R10 | No `@{...}` around array/object/number values | 🟠 |
| R11 | Exactly one trigger + one action method | 🔴 |
| R12 | `body()` for HTTP/connector/child-flow, `outputs()` for Compose | 🟠 |
| R13 | `@ManualTrigger` inputs need `"x-ms-dynamically-added": true` | 🔴 |
| R14 | `ctx.response` PowerApp/VirtualAgent schema needs `"x-ms-dynamically-added": true` | 🔴 |
| R15 | Never put a note on the `@action` line (it becomes part of the action name) | 🔴 |
| R16 | No `ctx.response()`/`ctx.terminate()` inside loops; no `ctx.response()` with a recurring trigger | 🔴 |
| R17 | Stay inside the definition limits (80-char names, 500 actions, 25 cases, 250 variables, 50 parameters, 8192-char expressions, concurrency/retry/recurrence ranges) | 🔴 |
| R18 | No `.push()` / `=` / string `+=` on variables inside a parallel `for...of` (add `repetitions: 1`) | 🟠 |
| R19 | Read only actions on the `@runAfter` path (no parallel branch, other `if` branch or enclosing block) | 🔴 |
| R20 | A non-object Select map is one expression (`ctx.concat(...)`, not a template literal) | 🟠 |
| R21 | Pagination `minimumItemCount` at most 5,000 (100,000 with a premium plan) | 🟠 |
| R22 | Only parameters the cloud operation defines (no `$select`/`$expand`/`$skip` on SharePoint `GetItems`/`GetFileItems`; no `$skip`/`$apply`/`$count` on Dataverse `ListRecords`) | 🔴 |
| R23 | `ctx.eval('@…')` only as a whole value: never in a template literal, a typed helper or an operand (an `@` inside an expression is refused) | 🔴 |
| R24 | A variable update never reads its own variable (compose first, then assign its output) | 🔴 |
