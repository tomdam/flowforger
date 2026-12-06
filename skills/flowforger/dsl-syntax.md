# FlowForger DSL Syntax Reference

> **Critical Rules**: See [SKILL.md](SKILL.md#critical-rules-source-of-truth) for the 14 mandatory rules (unique names, no constants, `@action` names control flow while variable steps keep their default names, no return statements, no `@{...}` for arrays, try/catch finally, `&&`/`||` not `ctx.and()`/`ctx.or()`, `.push()` not spread, descriptions, action placement, definition limits, sequential loops, the runAfter path, designer-only settings).

## Basic Structure

Every flow has a trigger, a single `run()` method, and a constructor at the bottom:

```typescript
@Flow('MyFlowName')
class MyFlowName {
  @HttpTrigger({ method: 'POST' })
  trigger() {}

  @Action()
  async run(ctx: FlowContext) {
    // All flow logic here
  }

  constructor(ctx: FlowContext) {
    ctx.flow.metadata = {
      "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
      contentVersion: "1.0.0.0",
      schemaVersion: "1.0.0.0",
    };
    ctx.flow.connectionReferences = { /* when using connectors */ };
    ctx.flow.parameters = {
      "$connections": { defaultValue: {}, type: "Object" },
      "$authentication": { defaultValue: {}, type: "SecureObject" },
    };
  }
}
```

## Triggers

### HTTP Trigger

```typescript
@HttpTrigger({ method: 'POST' })
trigger() {}

// With schema
@HttpTrigger({ method: 'POST' })
trigger() {
  return { schema: { type: 'object', properties: { name: { type: 'string' } } } };
}
```

### Manual Trigger

```typescript
@ManualTrigger()
trigger(ctx: FlowContext) {
  return { schema: { type: 'object', properties: {}, required: [] } };
}
```

**Inputs (required for maker portal visibility):** every property under `schema.properties` MUST include `"x-ms-dynamically-added": true`. Without it the new Power Automate maker-portal designer silently hides the input from the trigger UI (the flow still runs, but makers can't see/edit the parameter). Also include `"x-ms-content-hint"` (e.g. `"TEXT"`, `"EMAIL"`, `"FILE"`) and a `title` + `description` so the designer renders a proper label.

```typescript
@ManualTrigger()
trigger(ctx: FlowContext) {
  return {
    schema: {
      type: 'object',
      properties: {
        text: {
          title: 'Object Id',
          type: 'string',
          description: 'Object Id',
          'x-ms-dynamically-added': true,
          'x-ms-content-hint': 'TEXT',
        },
      },
      required: ['text'],
    },
  };
}
```

### Recurrence Trigger

```typescript
@RecurrenceTrigger({ frequency: 'Day', interval: 1 })
trigger() {}

@RecurrenceTrigger({ frequency: 'Hour', interval: 4, startTime: '2024-01-01T09:00:00Z' })
trigger() {}
```

The same options may be returned from the method instead — the form `generate-dsl`/`pull` writes, with `timeZone`, `schedule` and `conditions` where the flow has them:

```typescript
@RecurrenceTrigger()
trigger(ctx: FlowContext) {
  return { frequency: 'Day', interval: 1, startTime: '2026-11-10T04:30:00Z', timeZone: 'W. Europe Standard Time' };
}
```

### Connector Trigger

```typescript
@ConnectorTrigger()
trigger(ctx: FlowContext) {
  return {
    connector: 'sharepoint',
    operation: 'GetOnNewItems',
    params: {
      dataset: 'https://contoso.sharepoint.com/sites/MySite',
      table: '{list-guid}'
    },
    connectionReferenceName: 'shared_sharepointonline',
    splitOn: "@triggerOutputs()?['body/value']",
    recurrence: { interval: 15, frequency: 'Minute' }
  };
}
```

#### Named enums for numeric connector parameters

Some connector triggers take magic numbers. The DSL provides **ambient enums** for them —
no import needed (they are globals, like `ctx` and the decorators). The transformer resolves
them statically to the number Power Automate expects, and `generate-dsl` emits them back:

```typescript
@ConnectorTrigger()
trigger(ctx: FlowContext) {
  return {
    connector: 'dataverse',
    operation: 'SubscribeWebhookTrigger',
    params: {
      'subscriptionRequest/message': DataverseMessage.AddedOrModified,   // 4
      'subscriptionRequest/entityname': 'account',
      'subscriptionRequest/scope': DataverseScope.Organization,          // 4
      'subscriptionRequest/runas': DataverseRunAs.FlowOwner,             // 3
    },
    connectionReferenceName: 'shared_commondataserviceforapps',
    triggerType: 'OpenApiConnectionWebhook',
  };
}
```

| Enum | Parameter | Members |
|------|-----------|---------|
| `DataverseMessage` | `subscriptionRequest/message` | `Added`=1, `Deleted`=2, `Modified`=3, `AddedOrModified`=4, `AddedOrDeleted`=5, `ModifiedOrDeleted`=6, `AddedModifiedOrDeleted`=7 |
| `DataverseScope` | `subscriptionRequest/scope` | `User`=1, `BusinessUnit`=2, `ParentChildBusinessUnit`=3, `Organization`=4 |
| `DataverseRunAs` | `subscriptionRequest/runas` | `ModifyingUser`=1, `RowOwner`=2, `FlowOwner`=3 |

Raw numbers still work. Do not declare a local `const DataverseMessage = …` — it would shadow the built-in.

## Actions

All actions are `await`ed with the action name as first parameter.

### Compose

```typescript
await ctx.compose('ActionName', { key: 'value' });
await ctx.compose('SimpleValue', 'text value');
await ctx.compose('FromTrigger', ctx.triggerBody()?.['data']);
```

### Data Operations (Select, Filter array, Join, tables)

```typescript
// Filter array: the condition as a TypeScript expression or a raw expression string
await ctx.filterArray('Active_items', ctx.body('Get_items')?.['value'], ctx.item()?.['Status']?.['Value'] === 'Active');
await ctx.filterArray('Not_current', ctx.body('Get_users')?.['value'], "@not(equals(item()?['Type']?['Value'], 'Current'))");

// Select with an object map (key/value mode): template literals in the values are fine
await ctx.select('Rows', ctx.body('Active_items'), {
  ID: ctx.item()?.['ID'],
  Label: `${ctx.item()?.['Title']} (${ctx.item()?.['ID']})`,
});

// Select with a text map (an array of values): the map must be ONE expression
await ctx.select('Ids', ctx.body('Active_items'), ctx.item()?.['ID']);
await ctx.select('Labels', ctx.body('Active_items'), ctx.concat(ctx.item()?.['Title'], ' (', ctx.item()?.['ID'], ')'));
// ❌ not a template literal: it compiles to @{...} text and the designer shows "Enter a valid JSON"

// Join, CSV / HTML table
await ctx.join('Label_text', ctx.body('Labels'), ', ');
await ctx.createHtmlTable('Report_table', ctx.body('Rows'));
await ctx.createCsvTable('Report_csv', ctx.body('Active_items'), [
  { header: 'ID', value: ctx.item()?.['ID'] },
  { header: 'Title', value: ctx.item()?.['Title'] },
]);
```

Read their results with `ctx.body('Name')`. A text-mode Select map that is not one expression is reported as `SELECT_MAP_TEXT` by `flowforger validate` ([Critical Rule 14](SKILL.md#14-settings-the-designer-rejects-a-select-text-map-must-be-one-expression-pagination-is-at-most-5000)).

### HTTP Request

```typescript
await ctx.http('GetData', { method: 'GET', url: 'https://api.example.com/data' });

await ctx.http('PostData', {
  method: 'POST',
  url: 'https://api.example.com/items',
  body: { name: 'Item' },
  headers: { 'Content-Type': 'application/json' }
});
```

### Response

```typescript
await ctx.response('Response', 200, { success: true });
await ctx.response('Response', 200, ctx.body('ActionName'));
```

**Response body schema (required for PowerApp / maker-portal visibility):** when the response is consumed by Power Apps or surfaced in the maker-portal designer (e.g. "Respond to a PowerApp or flow"), pass a `schema` as the 5th argument and `'PowerApp'` (or `'VirtualAgent'`) as the 6th. The 4th argument is `headers` — pass `undefined` if you don't have any. Every property under `schema.properties` MUST include `"x-ms-dynamically-added": true`, otherwise the maker-portal designer silently hides the output and PowerApps can't bind to it.

```typescript
await ctx.response('Response', 200, {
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

### Terminate

Use instead of `return` to end a flow early. Parameters: action name, status (`'Succeeded'`/`'Failed'`/`'Cancelled'`), and optionally error details (only for `'Failed'`).

**Important:** Only pass the third argument (`{ code, message }`) when status is `'Failed'`. Power Automate rejects `runError` on `Succeeded`/`Cancelled` and causes publish failures in Dataverse.

```typescript
// Succeeded / Cancelled — no third argument:
await ctx.terminate('TerminateSuccess', 'Succeeded');
await ctx.terminate('SkipProcessing', 'Cancelled');

// Failed — optional error details:
await ctx.terminate('TerminateOnError', 'Failed', { code: 'ERR', message: 'Validation failed' });

// ❌ WRONG — runError on non-Failed status breaks Dataverse publishing:
await ctx.terminate('Stop', 'Cancelled', {});
await ctx.terminate('Stop', 'Cancelled', { code: 'SKIP', message: 'Not needed' });
```

### Connector Webhook

For long-running connector actions (e.g., Approvals) that use webhook callbacks. The arguments are **positional** — `ctx.connectorWebhook(actionName, connector, operation, params, connectionReferenceName?, authentication?)`; an object form such as `ctx.connectorWebhook('Name', { connector, operation, params })` is not supported:

```typescript
await ctx.connectorWebhook('WaitForApproval', 'approvals', 'StartAndWaitForAnApproval', {
  approvalType: 'Basic',
  WebhookApprovalCreationInput: {
    title: 'Please approve',
    assignedTo: 'approver@example.com',
    details: 'Please review the request.',
    enableNotifications: true,
    enableReassignment: true
  }
}, 'shared_approvals');
```

### Child Workflow Call

Call a child workflow (another Power Automate flow). The second argument can be a friendly name (defined in `ctx.flow.childFlows` in the constructor) or a direct GUID.

```typescript
// By name (preferred — requires childFlows in constructor)
await ctx.callWorkflow('RunChildFlow', 'GenerateDocument', {
  text: ctx.triggerOutputs()?.['body/recordId'],
  text_1: ctx.variables('folderPath'),
});

// By GUID (works without childFlows declaration)
await ctx.callWorkflow('RunChildFlow', 'fa05dee0-12d5-f011-8544-7c1e523655f2', {
  text: ctx.triggerOutputs()?.['body/recordId'],
});
```

Child flow outputs are accessed via `ctx.body('ActionName')`.

## Variables

Declare as local TypeScript variables. Each statement becomes one variable action with a
default name — a declaration `Initialize_<varName>`, an assignment `Set_<varName>`, `x += n`
`Increment_<varName>`, `arr.push()` `Append_to_<varName>` — and those defaults are the names to
keep: a JSDoc `/** @action Initialize_counter */` above `let counter` only repeats what the
transformer does anyway. Add `@action` to a variable step when the default would collide (the
same array pushed from two places, the same variable set in two branches) or when a `@runAfter`
needs its name. (`x++` and `x--` ignore `@action`; write `x += 1` / `x -= 1` to name those.)
See the [full table of auto-derived names](SKILL.md#3-jsdoc-action-names-variables-and-control-flow--never-named-action-calls).

```typescript
let counter: number = 0;              // Initialize_counter
let items: any[] = [];                // Initialize_items
let name: string = 'default';         // Initialize_name

counter += 1;                         // Increment_counter
name = ctx.triggerBody()?.['name'];   // Set_name
items.push({ id: 1 });                // Append_to_items

// A second append to the same array would become Append_to_items_2 — name both instead
/** @action Append_fallback_item */
items.push({ id: 0 });

// Read variable
await ctx.compose('Result', { count: ctx.variables('counter') });
```

### Appending to Array Variables

**Use `.push(value)` — NEVER spread or reassignment.** This maps to the Power Automate `AppendToArrayVariable` action. See [Critical Rule 8](SKILL.md#8-use-push-to-append-to-array-variables--never-spreadreassignment).

```typescript
let userEmails: string[] = [];

// ✅ CORRECT — .push() → AppendToArrayVariable, auto-named "Append_to_userEmails":
userEmails.push(user?.['Email']);

// ❌ WRONG — spread-reassignment is not transformed, emits raw TypeScript:
userEmails = [...userEmails, user?.['Email']];

// ❌ WRONG — quoted spread is just a literal string:
userEmails = ['...userEmails', user?.['Email']];

// ❌ WRONG — replaces the whole array (SetVariable), does NOT append:
userEmails = userEmails.concat([user?.['Email']]);
```

## Control Flow

Use native JavaScript control flow with JSDoc annotations.

### If/Else

```typescript
/** @action Check_status */
if (ctx.triggerBody()?.['status'] === 'active') {
  await ctx.compose('Active', { isActive: true });
} else {
  await ctx.compose('Inactive', { isActive: false });
}
```

**Compound conditions:** Use `&&` and `||` operators (NOT `ctx.and()`/`ctx.or()`). See [Critical Rule 7](SKILL.md#7-use--operators-instead-of-ctxandctxor-in-if-conditions).

```typescript
// ✅ CORRECT — use && operator for compound conditions:
/** @action ValidateInput */
if (ctx.not(ctx.empty(item?.['name'])) && ctx.greater(item?.['quantity'], 0)) {
  // ...
}

// ❌ WRONG — ctx.and() may produce broken output:
if (ctx.and(ctx.not(ctx.empty(item?.['name'])), ctx.greater(item?.['quantity'], 0))) {
  // ...
}
```

**Condition emit format (advanced — usually omit):** The emitter has three modes for how the condition is serialized to Logic Apps JSON. The default works for almost everything; the two opt-outs exist only for round-trip parity with hand-edited source JSON.

| Annotation | Emits | When to use |
|---|---|---|
| *(none — default)* | `"expression": { "and": [ { "contains": [...] } ] }` | **Default for all new flows.** The maker-portal designer can only render the visual condition rows when the top-level is `and`/`or` — a single comparison gets auto-wrapped in `and: [...]` so the condition is editable in the UI. |
| `@conditionFormat string` | `"expression": "@contains(...)"` | Source JSON was a raw `@expression` string and you want to preserve it byte-for-byte. The flow still runs, but the condition shows as code-only in the designer. |
| `@conditionFormat object` | `"expression": { "contains": [...] }` (no `and` wrapper) | Source JSON had a bare comparison/`not` object without the `and` wrapper and you need exact parity. Rare. |

```typescript
// ✅ DEFAULT — omit the annotation, get designer-visible output:
/** @action Check_filename */
if (ctx.contains(ctx.triggerOutputs()?.['body/{Name}'], iban)) { ... }

// Opt-outs (only if preserving an existing source shape matters):
/** @action Check_filename @conditionFormat string */
/** @action Check_filename @conditionFormat object */
```

The parser drops single-operand `and`/`or` when reverse-engineering Logic Apps JSON back to DSL, so generated flows come out clean (`if (ctx.contains(...))`, not `if (ctx.and(ctx.contains(...)))`); the default emitter re-wraps on the way back.

### Switch

**Important:** Action names inside each case must be unique across ALL cases — do not reuse the same action name in different branches. Suffix with the case value or a descriptor to differentiate.

```typescript
/** @action Route_by_type */
switch (ctx.triggerBody()?.['type']) {
  /** @action Case_TypeA @type case */
  case 'A':
    await ctx.compose('HandleA', 'Type A');
    break;
  /** @action Case_TypeB @type case */
  case 'B':
    await ctx.compose('HandleB', 'Type B');
    break;
  /** @action Case_Default @type case */
  default:
    await ctx.compose('HandleDefault', 'Unknown type');
}
```

```typescript
// ❌ WRONG — same action name in every case:
switch (ctx.body('GetRecord')?.['type']) {
  case 1: await ctx.compose('Config_Key', 'value1'); break;
  case 2: await ctx.compose('Config_Key', 'value2'); break;
  case 3: await ctx.compose('Config_Key', 'value3'); break;
}

// ✅ CORRECT — unique action names per case:
switch (ctx.body('GetRecord')?.['type']) {
  /** @action Case_Type1 @type case */
  case 1: await ctx.compose('Config_Key_Type1', 'value1'); break;
  /** @action Case_Type2 @type case */
  case 2: await ctx.compose('Config_Key_Type2', 'value2'); break;
  /** @action Case_Type3 @type case */
  case 3: await ctx.compose('Config_Key_Type3', 'value3'); break;
}
```

### For Each Loop

```typescript
/** @action Process_items */
for (const item of ctx.body('GetItems')?.['value'] ?? []) {
  await ctx.http('ProcessItem', { method: 'POST', url: '...', body: item });
}
```

Inside loops, action names don't need to be unique across iterations - the same action runs for each item.

#### Parallel iterations (`@runtimeConfig`)

A foreach with no concurrency setting runs its iterations **in parallel in the cloud** (up to 20 at a time — the Logic Apps default), while the local engine always runs them one after another. So a loop whose result depends on iteration order (appending to an array, building a string, incrementing a counter it also reads) must say `@runtimeConfig {"concurrency":{"repetitions":1}}` to behave the same once deployed. When iterations are independent (no shared variable mutation, no order dependency), raise the degree with `@runtimeConfig {"concurrency":{"repetitions":N}}` — N can go up to 50. This is the single biggest performance lever for loops that make HTTP/connector calls per iteration.

```typescript
// One at a time — 4 users × ~500ms each = ~2s
/** @action GrantPermissions @runtimeConfig {"concurrency":{"repetitions":1}} */
for (const email of ctx.outputs('UserEmails') ?? []) {
  await ctx.connectors.sharepoint.HttpRequest('EnsureUser', { /*...*/ });
  await ctx.connectors.sharepoint.HttpRequest('GrantUserEdit', { /*...*/ });
}

// Parallel — same 4 users now run concurrently, ~500ms total
/** @action GrantPermissions @runtimeConfig {"concurrency":{"repetitions":20}} */
for (const email of ctx.outputs('UserEmails') ?? []) {
  await ctx.connectors.sharepoint.HttpRequest('EnsureUser', { /*...*/ });
  await ctx.connectors.sharepoint.HttpRequest('GrantUserEdit', { /*...*/ });
}
```

Actions **inside** the loop still run serially per iteration (correct — `GrantUserEdit` reads `EnsureUser`'s output). Only the iterations themselves fan out.

**Do NOT use parallel iterations when:** the body appends to an array variable via `.push()`, increments a counter, or otherwise mutates shared state — Power Automate's `AppendToArrayVariable` / `SetVariable` are not safe under concurrency. Such loops need `{"concurrency":{"repetitions":1}}`: leaving the setting out is not sequential in the cloud. The FlowForger optimizer warns about this pattern (see `packages/dsl-native/src/optimizer/patterns/parallelism-analyzer.ts`).

#### Pagination (`@runtimeConfig`)

A connector list action (SharePoint `GetItems`, Dataverse `ListRecords`, ...) returns one page unless pagination is on. Turn it on with `@runtimeConfig {"paginationPolicy":{"minimumItemCount":N}}` on the call — the designer's "Pagination" setting:

```typescript
/** @runtimeConfig {"paginationPolicy":{"minimumItemCount":5000}} */
await ctx.connectors.dataverse.ListRecords('AllAccounts', {
  entityName: 'accounts',
  "$select": 'name',
}, 'shared_commondataserviceforapps');
// read it as ctx.body('AllAccounts')?.['value'] — never `const rows = await ctx....` (DSL032: the binding is dropped)
```

**N is at most 5,000** unless the flow owner has a premium Power Automate plan (then up to 100,000). Above the owner's limit the designer marks the setting invalid (`PAGINATION_THRESHOLD` warning in `flowforger validate`; [Critical Rule 14](SKILL.md#14-settings-the-designer-rejects-a-select-text-map-must-be-one-expression-pagination-is-at-most-5000)).

The local engine applies it the way the cloud does (measured by `conformance/flows/paging.ff.ts`): whole pages are followed until at least N items are collected (no cut, so N=150 on 100-item pages gives 200), and the output is `{ value: [...] }` without `@odata.nextLink`. Only the SharePoint and Dataverse connectors follow pages locally; on other connectors the setting is kept in the compiled flow but a local run returns the first page. A FetchXml query's paging cookie is never followed, locally or in the cloud.

#### Secure inputs and outputs (`@runtimeConfig`)

An action whose inputs or outputs carry a secret — a bearer token or API key in an HTTP header, a password read from a parameter — shows it in plain text in the run history. The designer's "Secure Inputs" / "Secure Outputs" settings are `secureData`:

```typescript
/** @runtimeConfig {"secureData":{"properties":["inputs"]}} */
await ctx.http('Get_positions', {
  method: 'GET',
  url: ctx.parameters('API URL'),
  headers: { Authorization: `Bearer ${ctx.parameters('API Token')}`, 'x-api-key': ctx.parameters('API Key') }
});
```

Secured outputs are also what `run-show` and a cloud-run replay cannot download, so secure only what must be hidden (`["inputs"]` when the response itself is harmless).

### Do-Until Loop

```typescript
/** @action PollUntilComplete */
do {
  await ctx.http('CheckStatus', { method: 'GET', url: '...' });
} while (ctx.body('CheckStatus')?.['status'] !== 'complete');
```

### Scope (Code Block)

`@type scope` is **required** for a bare block — without it the block is flattened and its
statements are inlined (a Scope node is created only when the `@type scope` tag is present).
This is the one control construct where `@type` is needed; `if`/`for...of`/`switch`/`do...while`
are recognized structurally, so omit `@type` on them (generated DSL does too).

```typescript
/** @action MainProcessing @type scope */
{
  await ctx.http('Step1', { method: 'GET', url: '...' });
  await ctx.compose('Step2', ctx.body('Step1'));
}
```

### Try/Catch Pattern (Scopes + RunAfter)

> **WARNING:** See [Critical Rule 6](SKILL.md#6-trycatch-must-have-a-finally-scope-or-an-explicit-runafter-covering-both-paths). A try/catch without a Finally scope **breaks the flow** — all actions after the catch block will be skipped on the success path.

**Always use a Finally scope (recommended):**

```typescript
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

// Actions after FinallyBlock are safe — it always runs
await ctx.response('Response', 200, { result: 'done' });
```

**Alternative: point the next action at the catch scope, accepting `Skipped`:**

The catch scope has a status on both paths — `Succeeded` when it ran, `Skipped` when the try scope succeeded — so one dependency listing both statuses covers the whole flow.

```typescript
/** @action TryBlock @type scope */
{
  await ctx.http('RiskyCall', { method: 'GET', url: '...' });
}

/** @action CatchBlock @type scope @runAfter TryBlock: Failed */
{
  await ctx.compose('Error', { failed: true });
}

// One dependency, both statuses — runs on the success path AND the failure path
/** @runAfter CatchBlock: Succeeded, Skipped */
await ctx.response('Response', 200, { done: true });
```

> **Do not reach for two `@runAfter` tags here.** They are ANDed, so `@runAfter TryBlock: Succeeded @runAfter CatchBlock: Succeeded` runs on *neither* path — see [Multiple @runAfter Dependencies](#multiple-runafter-dependencies).

## Referencing Data

### Trigger Data

```typescript
ctx.triggerBody()                       // Trigger request body
ctx.triggerBody()?.['property']         // Property from trigger body
ctx.triggerOutputs()                    // Full trigger outputs
```

### Action Outputs

> See [SKILL.md](SKILL.md#when-to-use-ctxbody-vs-ctxoutputs) for the body() vs outputs() reference table.

```typescript
// Compose → ctx.outputs()
ctx.outputs('ComposeName')?.['property']

// HTTP/Connectors → ctx.body()
ctx.body('HttpAction')?.['property']
ctx.body('ConnectorAction')?.['value']

// Full outputs path (works for any action type) — identical to ctx.body('ActionName')?.['property']
ctx.outputs('ActionName')?.['body/property']
```

**`const` aliases.** `const name = ctx.triggerBody()?.['name']` creates no action; every later read of `name` inlines the expression (`@triggerBody()?['name']`), also inside conditions, template strings and loop bodies. Only `let`/`var` become flow variables. A `const` bound to an action call (`const r = await ctx.http(...)`) is an error (DSL032): read the action with `ctx.body('Name')` / `ctx.outputs('Name')` instead. Inside a `ctx.eval()` expression string an alias is not substituted — write the expression out.

**Skipped actions read as null.** An action that did not run (untaken `if` branch, unmet `@runAfter`) answers `null` to every null-safe read (`?.['...']`, `ctx.body()`, `ctx.outputs()`), so `??`/`coalesce` and `ctx.empty()` treat it as missing; a non-null-safe `['...']` on it fails the reading action. See [SKILL.md](SKILL.md#when-to-use-ctxbody-vs-ctxoutputs).

**`??` is `coalesce()`, and `coalesce` does not skip empty strings.** `a ?? 'x'` compiles to `coalesce(a, 'x')`, which returns the first value that is not `null` — `''` is a value. For "null or empty", test with `empty()`:

```typescript
ctx.body('Row')?.['name'] ?? 'n/a'                                    // null → 'n/a'; '' → ''
ctx.if(ctx.empty(ctx.body('Row')?.['name']), 'n/a', ctx.body('Row')?.['name'])   // null or '' → 'n/a'
```

### Variables and Parameters

```typescript
ctx.variables('varName')                // Get variable value
ctx.parameters('ParameterName')         // Get flow parameter — name MUST exactly match key in ctx.flow.parameters
```

**Parameter name matching rule:** The string passed to `ctx.parameters('...')` or `parameters('...')` inside `ctx.eval()` must be **identical** to the key in `ctx.flow.parameters`. No normalization or shortening is applied.

```typescript
// If constructor defines: "Site URL (cr_SiteUrl)": { type: 'String', ... }
ctx.parameters('Site URL (cr_SiteUrl)')      // ✅ exact match
ctx.parameters('SiteUrl')                     // ❌ won't resolve
ctx.parameters('cr_SiteUrl')                  // ❌ won't resolve
```

### Workflow Info

```typescript
ctx.workflow()?.['name']                // Flow name
ctx.workflow()?.['run']?.['name']       // Run ID
ctx.workflow()?.['tags']?.['environmentName']
```

## Typed helpers first, ctx.eval() last

Every Power Automate function has a typed `ctx.` helper, and the helpers compose: `ctx.first(ctx.split(ctx.trim(row?.['name']), ' '))` compiles to `first(split(trim(items('Loop')?['name']), ' '))`. Loop variables, `ctx.item()` (in a Select map or a Filter array condition), `ctx.body()`/`ctx.outputs()`, `??`, `===`/`!==`, `&&`/`||`/`!` and template literals all work inside them, so a `ctx.eval()` string is only for the rare shape the helpers cannot express. Helpers are checked by TypeScript and the diagnostics — a misspelt helper is an error, a misspelt function inside `ctx.eval()` is only the DSL034 warning — and `generate-dsl` writes pulled flows with them.

| Group | Helpers |
|---|---|
| Strings | `concat`, `substring`, `slice`, `replace`, `split`, `trim`, `toLower`, `toUpper`, `indexOf`, `lastIndexOf`, `nthIndexOf`, `startsWith`, `endsWith`, `length`, `formatNumber`, `guid` |
| Collections | `first`, `last`, `skip`, `take`, `length`, `empty`, `contains`, `union`, `intersection`, `createArray`, `range`, `sort`, `reverse`, `chunk`; `arr.join(sep)` on an array value is the `join()` function (`ctx.join('Name', from, sep)` is the Join *action*) |
| Logic | `equals`, `greater`, `less`, `greaterOrEquals`, `lessOrEquals`, `not`, `and`, `or`, `if`, `coalesce`, `empty`; `null` is a literal (`ctx.if(ctx.empty(x), null, x)`) |
| Math | `add`, `sub`, `mul`, `div`, `mod`, `min`, `max`, `rand`, `int`, `float`, `decimal`, `isInt`, `isFloat` |
| Date and time | `utcNow`, `addDays`, `addHours`, `addMinutes`, `addSeconds`, `addToTime`, `subtractFromTime`, `getFutureTime`, `getPastTime`, `formatDateTime`, `parseDateTime`, `convertTimeZone`, `convertFromUtc`, `convertToUtc`, `startOfDay`, `startOfHour`, `startOfMonth`, `dayOfMonth`, `dayOfWeek`, `dayOfYear`, `dateDifference`, `ticks` |
| Conversion | `string`, `int`, `float`, `bool`, `array`, `json`, `xml`, `xpath`, `base64`, `base64ToString`, `base64ToBinary`, `binary`, `dataUri`, `dataUriToString`, `dataUriToBinary`, `decodeDataUri`, `uriComponent`, `encodeUriComponent`, `decodeUriComponent`, `uriComponentToString`, `uriHost`, `uriPath`, `uriPathAndQuery`, `uriPort`, `uriQuery`, `uriScheme` |
| Objects | `setProperty`, `addProperty`, `removeProperty` |
| References | `body`, `outputs`, `actions`, `action`, `result`, `items`, `item`, `iterationIndexes`, `variables`, `parameters`, `trigger`, `triggerBody`, `triggerOutputs`, `workflow`, `listCallbackUrl`, `formDataValue`/`formDataMultiValues`/`multipartBody` and their `trigger…` twins |

```typescript
// ❌ Works, but every line here has a typed equivalent with fewer quotes and real checks:
await ctx.compose('First_name', ctx.eval(`@{first(split(trim(items('Each_position')?['assigneeName']), ' '))}`));
await ctx.filterArray('By_ldap', ctx.outputs('Users'),
  "@equals(toLower(coalesce(item()?['WindowsId'], '')), toLower(coalesce(items('Each_position')?['assigneeLdap'], '')))");
await ctx.compose('Cutoff', ctx.eval(`@addDays(utcNow(), mul(-1, parameters('Lookback Days')))`));

// ✅ Same meaning (inside `for (const position of ...)`, named Each_position):
await ctx.compose('First_name', ctx.first(ctx.split(ctx.trim(position?.['assigneeName']), ' ')));
await ctx.filterArray('By_ldap', ctx.outputs('Users'),
  ctx.toLower(ctx.item()?.['WindowsId'] ?? '') === ctx.toLower(position?.['assigneeLdap'] ?? ''));
await ctx.compose('Cutoff', ctx.addDays(ctx.utcNow(), ctx.mul(-1, ctx.parameters('Lookback Days'))));
```

**Comparing dates from two sources.** `formatDateTime(x, 'o')` keeps the value's kind — `2026-01-01` gives `2026-01-01T00:00:00.0000000`, `2026-01-01T00:00:00Z` gives `…T00:00:00.0000000Z`, and `+00:00` stays `+00:00` — so two `'o'` strings for the same instant can differ, and an "only update when something changed" comparison then writes every run. Compare `ctx.ticks(a) === ctx.ticks(b)`, or format both sides without the kind (`'yyyy-MM-dd'`, `'yyyy-MM-ddTHH:mm:ss'`).

## Expressions with ctx.eval()

For the rare expression no helper expresses, use `ctx.eval()`.

**Critical:** `ctx.eval()` outputs the expression string as-is. Use `@expression` (no braces) when the result must preserve its type (array, object, number). Use `@{expression}` only for string interpolation. See [Critical Rule 5](SKILL.md#5-never-use--wrapping-for-arrayobject-values).

```typescript
// ✅ String interpolation — @{...} is correct here:
await ctx.compose('Result', ctx.eval(`@{concat('Hello ', triggerBody()?['name'])}`));

// ✅ URI construction — @{...} is fine for string parts:
await ctx.connectors.sharepoint.HttpRequest('Call', {
  dataset: siteUrl,
  'parameters/uri': ctx.eval(`_api/web/lists(guid'@{triggerBody()?['ListId']}')/items`)
}, 'shared_sharepointonline');

// ✅ Array value — @expr (no braces) preserves the array:
allIds = ctx.eval(`@union(outputs('Ids_A'), outputs('Ids_B'))`);

// ❌ WRONG — @{...} converts the array to a string:
allIds = ctx.eval(`@{union(outputs('Ids_A'), outputs('Ids_B'))}`);
```

### `ctx.eval('@…')` is a whole value, never part of another expression

`ctx.eval()` returns its text exactly as written, including the `@`. Used as a whole value (an action input, an assigned value, an object property, an `if` condition, a loop source) that is what Power Automate expects. Put inside a template literal, a typed helper, a `+`, a `!`, a `? :` or a `??`, the `@` lands **inside** the compiled expression, and Power Automate refuses to save the flow:

```
TemplateValidationError: The template language expression '@if(...)' is not valid:
the string character '@' at position '0' is not expected.
```

An `@` starts an expression and is never part of one: the cloud refuses it before an argument (`@concat(@length(x))`), before an index, and anywhere inside `@{...}`, also right after the brace (`@{@concat('a')}`). Measured in `conformance/save-rules/expressions.mjs` (the `at-*` cases). An `@` inside a string literal is text and is fine (`@concat('a@b.c')`).

```typescript
// ❌ Compiles to "Names: @{@if(empty(outputs('Items')), '-', join(outputs('Items'), ', '))}": refused on save
await ctx.compose('Text', `Names: ${ctx.eval(`@if(empty(outputs('Items')), '-', join(outputs('Items'), ', '))`)}`);

// ❌ The same mistake in a helper and in a concatenation: "@concat('Total: ', @length(outputs('Items')))"
await ctx.compose('Total', ctx.concat('Total: ', ctx.eval(`@length(outputs('Items'))`)));
await ctx.compose('Total', 'Total: ' + ctx.eval(`@length(outputs('Items'))`));

// ❌ A property access on it compiles to "@@outputs('Items')?[0]": saved, but as that literal text
await ctx.compose('First', ctx.eval(`@outputs('Items')`)?.[0]);

// ✅ Typed helpers inside the interpolation: "Names: @{if(empty(outputs('Items')), '-', join(outputs('Items'),', '))}"
await ctx.compose('Text', `Names: ${ctx.if(ctx.empty(ctx.outputs('Items')), '-', ctx.outputs('Items').join(', '))}`);
await ctx.compose('Total', ctx.concat('Total: ', ctx.length(ctx.outputs('Items'))));
await ctx.compose('First', ctx.outputs('Items')?.[0]);

// ✅ Or the whole value as one ctx.eval
await ctx.compose('Text', ctx.eval(`Names: @{if(empty(outputs('Items')), '-', join(outputs('Items'), ', '))}`));
```

`flowforger validate` reports the DSL forms as **DSL053** (error), an `@` written inside the eval text itself as **DSL033**, and the compiled result as `EXPR_NESTED_AT` on IR and Logic Apps JSON. The local engine fails such an action with the cloud's message, so a flow cannot run locally and then fail to save. One exception: in an `if` condition the emitter deploys the operands of `&&`, `||`, `!` and the comparisons as separate values, so `if (ctx.eval('@length(x)') > 1)` is fine.

**`ctx.join(...)` is the Join action, `arr.join(sep)` is the `join()` function.** Inside an expression, call `join` on the array: `ctx.outputs('Items').join(', ')` compiles to `join(outputs('Items'),', ')`. `ctx.join('Name', from, joinWith)` is a statement with `await`; written inside an expression it is reported as **DSL017**.

## Expression Format: `@expression` vs `@{expression}` (Critical)

Power Automate has two expression formats with **different type behavior**:

| Format | Syntax | Return Type | Use When |
|--------|--------|-------------|----------|
| `@expression` | `@union(a, b)` | **Preserves original type** (array, object, number) | Compose values that are arrays/objects, foreach sources, variable assignments |
| `@{expression}` | `@{union(a, b)}` | **Always string** | String interpolation, building display text, URI parts |

In FlowForger DSL:
- **Direct ctx method** → generates `@expression` (type-preserving): `ctx.union(a, b)`
- **`ctx.eval('@expr')`** → outputs as-is (type-preserving if no braces): `ctx.eval('@union(a, b)')`
- **`ctx.eval('@{expr}')`** → outputs as-is (string coercion from `@{...}`): `ctx.eval('@{concat(...)}')`
- **`ctx.braced(expr)`** → generates `@{expression}` (string coercion): `ctx.braced(ctx.union(a, b))`

### Common mistakes: `@{...}` on array/object values

```typescript
// ❌ WRONG — foreach will fail with "result is of type 'String'":
await ctx.compose('Items', ctx.braced(ctx.union(arr1, arr2)));
allIds = ctx.eval(`@{union(outputs('Ids_A'), outputs('Ids_B'))}`);

// ✅ CORRECT — array type preserved:
await ctx.compose('Items', ctx.union(arr1, arr2));
allIds = ctx.eval(`@union(outputs('Ids_A'), outputs('Ids_B'))`);
```

A value assigned to a variable must not read that same variable: `x = ctx.union(x, …)` is refused on save ("Self reference is not supported when updating the value of variable 'x'", **DSL054**). Compute the merge in a compose and assign its output, or use `x.push(item)` for one item; see [Critical Rule 11](SKILL.md#11-stay-inside-the-power-automate-definition-limits).

**Rule of thumb:** Only use `@{...}` (whether via `ctx.braced()` or `ctx.eval()`) when the result is consumed as a string. For values fed into foreach loops, array variable assignments, conditions, or further array operations, use `@expression` without braces.

## RunAfter (Action Dependencies)

Control execution order and error handling with `@runAfter`:

```typescript
/** @action Step1 @type scope */
{ await ctx.compose('First', 'data'); }

/** @action Step2 @type scope @runAfter Step1: Succeeded */
{ await ctx.compose('Second', 'data'); }

/** @action ErrorHandler @type scope @runAfter Step1: Failed */
{ await ctx.compose('HandleError', 'error'); }

/** @action Always @type scope @runAfter Step1: Succeeded, Failed, Skipped */
{ await ctx.compose('AlwaysRun', 'cleanup'); }
```

### Multiple @runAfter Dependencies

An action can depend on multiple predecessors. **Multiple `@runAfter` tags are ANDed** — the action runs only once *every* listed dependency has finished in one of its listed statuses. That makes them the tool for a **fan-in**: joining parallel branches you want to wait for together.

```typescript
// ✅ Runs after BOTH queries have succeeded
/** @runAfter GetOrders: Succeeded @runAfter GetCustomers: Succeeded */
await ctx.compose('Merged', ctx.union(ctx.body('GetOrders'), ctx.body('GetCustomers')));
```

Because it is AND and not OR, it is the **wrong** tool for covering the two branches of a try/catch — those paths are mutually exclusive, so no single AND can satisfy both:

```typescript
// ❌ BROKEN — runs on NEITHER path.
// Success: TryBlock Succeeded ✓ but CatchBlock is Skipped ✗.  Failure: TryBlock Failed ✗.
/** @runAfter TryBlock: Succeeded @runAfter CatchBlock: Succeeded */
await ctx.compose('Next', 'never runs');

// ✅ CORRECT — one dependency, every status it can have
/** @runAfter CatchBlock: Succeeded, Skipped */
await ctx.compose('Next', 'continues on both paths');
```

Quoted action names are supported for names containing special characters:

```typescript
/** @action Next @runAfter "Step:One": Succeeded @runAfter "Step:Two": Failed */
```

### Parallel branches (fan-out via @runAfter)

When the DSL transformer sees a sequence of `await` calls, it auto-chains them: each action's `runAfter` defaults to the previous action. This produces a serial pipeline. When several actions are **independent** (only depend on the same upstream predecessor), make them parallel branches by giving each an explicit `@runAfter` pointing at that shared predecessor — they then dispatch concurrently instead of waiting for each other.

```typescript
// ❌ Serial — three queries chain off each other (~3× single query latency):
await ctx.connectors.sharepoint.GetItemById('GetParent', { /*...*/ });
await ctx.connectors.sharepoint.GetItems('GetMatchA', { /*...*/ });  // waits for GetParent
await ctx.connectors.sharepoint.GetItems('GetMatchB', { /*...*/ });  // waits for GetMatchA
await ctx.connectors.sharepoint.GetItems('GetMatchC', { /*...*/ });  // waits for GetMatchB

// ✅ Parallel — A, B, C all dispatch as soon as GetParent succeeds:
await ctx.connectors.sharepoint.GetItemById('GetParent', { /*...*/ });
/** @runAfter GetParent: Succeeded */
await ctx.connectors.sharepoint.GetItems('GetMatchA', { /*...*/ });
/** @runAfter GetParent: Succeeded */
await ctx.connectors.sharepoint.GetItems('GetMatchB', { /*...*/ });
/** @runAfter GetParent: Succeeded */
await ctx.connectors.sharepoint.GetItems('GetMatchC', { /*...*/ });

// Any action that consumes ALL three outputs must wait for all three:
/** @runAfter GetMatchA: Succeeded @runAfter GetMatchB: Succeeded @runAfter GetMatchC: Succeeded */
await ctx.compose('Merged', ctx.union(ctx.union(
  ctx.body('GetMatchA')?.['value'], ctx.body('GetMatchB')?.['value']
), ctx.body('GetMatchC')?.['value']));
```

**Without the join `@runAfter` on `Merged`**, the DSL would auto-chain it to `GetMatchC` only — and `union` would fire before `GetMatchA`/`GetMatchB` finished. Always pin a fan-in action's `@runAfter` to every parallel branch it reads from.

## Constructor Reference

The constructor defines metadata, connection references, and parameters. **Always place at the bottom of the class.**

```typescript
constructor(ctx: FlowContext) {
  // Required metadata
  ctx.flow.metadata = {
    "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
    contentVersion: "1.0.0.0",
    schemaVersion: "1.0.0.0",
  };

  // Connection references (required when using connectors)
  ctx.flow.connectionReferences = {
    shared_sharepointonline: {
      apiId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline',
      connectionReferenceLogicalName: 'cr_sharepoint',
    },
    shared_office365: {
      apiId: '/providers/Microsoft.PowerApps/apis/shared_office365',
      connectionReferenceLogicalName: 'cr_office365',
    },
  };

  // Parameters: "Display Name (schemaName)": { type, defaultValue, metadata }
  // IMPORTANT: The key string here is what you use in ctx.parameters() — they must match EXACTLY.
  ctx.flow.parameters = {
    "$connections": { defaultValue: {}, type: "Object" },
    "$authentication": { defaultValue: {}, type: "SecureObject" },
    "Site URL (cr_SiteUrl)": {
      type: 'String',
      defaultValue: 'https://contoso.sharepoint.com/sites/MySite',
      metadata: { schemaName: 'cr_SiteUrl', description: 'SharePoint site URL' },
    },
  };
  // In run(): ctx.parameters('Site URL (cr_SiteUrl)')  ← must be exact key match

  // Child flows (optional): Define child workflows for name-based references
  // Use the name as second arg in ctx.callWorkflow() instead of a GUID
  ctx.flow.childFlows = {
    GenerateDocument: {
      workflowId: 'fa05dee0-12d5-f011-8544-7c1e523655f2',
      description: 'Generates Word document',
      parameters: {
        text: { title: 'Record ID', type: 'string', required: true },
        text_1: { title: 'Folder Path', type: 'string', required: true },
      },
    },
  };
  // In run(): await ctx.callWorkflow('RunChild', 'GenerateDocument', { text: '...', text_1: '...' })
}
```

### Connection Reference API IDs

| Connector | apiId |
|-----------|-------|
| SharePoint | `/providers/Microsoft.PowerApps/apis/shared_sharepointonline` |
| Dataverse | `/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps` |
| Office 365 | `/providers/Microsoft.PowerApps/apis/shared_office365` |
| Excel Online | `/providers/Microsoft.PowerApps/apis/shared_excelonlinebusiness` |
| Word Online | `/providers/Microsoft.PowerApps/apis/shared_wordonlinebusiness` |
| Approvals | `/providers/Microsoft.PowerApps/apis/shared_approvals` |
