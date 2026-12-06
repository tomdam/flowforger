# FlowForger Connector Reference

All connector calls follow the pattern:
```typescript
await ctx.connectors.<connector>.<Operation>('ActionName', { ...params }, 'connectionReferenceName');
```

Use `ctx.body('ActionName')` to read connector responses (NOT `ctx.outputs()`).

---

## SharePoint Connector

Access via `ctx.connectors.sharepoint` | Connection: `shared_sharepointonline`

### List Item Operations

#### GetItems
```typescript
await ctx.connectors.sharepoint.GetItems('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{list-guid}',
  '$filter': "Status eq 'Active'",
  '$orderby': 'Created desc',
  '$top': 100,
  folderPath: '/Documents/Subfolder',
  viewScopeOption: 'Default',             // 'Default' = the folder's direct children; 'RecursiveAll' (the default) includes sub-folders
  view: '{view-guid}'                     // "Limit Columns by View": only the view's columns come back
}, 'shared_sharepointonline');
```

**These eight are the only parameters `GetItems` and `GetFileItems` define**: `dataset`, `table`, `$filter`, `$orderby`, `$top`, `folderPath`, `viewScopeOption`, `view`. Power Automate refuses to save a flow that passes anything else:

```
Flow save failed with code 'WorkflowOperationParametersExtraParameter' and message
'The API operation does not contain a definition for parameter '$select'.'
```

So there is **no `$select`, `$expand` or `$skip`** on these two operations (nor the local spellings `select`/`expand`/`skip`, nor `includeNestedItems` — the cloud parameter is `viewScopeOption`). `flowforger validate` reports each as an error (`DSL052` / `CONNECTOR_PARAM_UNDEFINED`), and the local connector refuses them too, so a flow cannot run locally and then fail to save. Every name here was saved against the cloud (measured Dec 2026, `conformance/save-rules/connector-params.mjs`): the eight are accepted, each of the others is refused with that error. Names match without regard to case (`$Top` is accepted).

What to use instead:

| You want | Use |
|---|---|
| Fewer columns | `view: '{view-guid}'` (a list view that shows only those columns), or `HttpRequest` with `_api/web/lists(guid'...')/items?$select=Title,Status` |
| A related column | Nothing: lookup and person columns already come back expanded (`item?.['Category']?.['Value']`, `item?.['Author']?.['Email']`). Anything else: `HttpRequest` with `$select=...&$expand=...` |
| More than one page | A pagination policy on the action (`@runtimeConfig {"paginationPolicy":{"minimumItemCount":5000}}`), not `$skip` |

Pass these parameters flat. A nested `parameters: { folderPath: ... }` object compiles to `parameters/folderPath` and is refused the same way (`... parameter 'parameters'`).

#### GetItemById
```typescript
await ctx.connectors.sharepoint.GetItemById('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{list-guid}',
  id: 123
}, 'shared_sharepointonline');
```

#### PostItem (Create)
```typescript
await ctx.connectors.sharepoint.PostItem('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{list-guid}',
  item: { Title: 'New Item', Status: { Value: 'Draft' }, DueDate: '2024-12-31' }   // Status is a choice column
}, 'shared_sharepointonline');
```

Power Automate checks the values under `item` against the list's own columns when the flow is saved. A choice column written as plain text (`Status: 'Draft'`) is refused: "The parameter with value '"Draft"' in path 'item/Status' with type/format 'String' is not convertible to type/format 'Object'". Use the formats in the table below. `flowforger validate` cannot see this, since only the tenant knows the list's columns.

#### UpdateItem
```typescript
await ctx.connectors.sharepoint.UpdateItem('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{list-guid}',
  id: 123,
  'item/Title': 'Updated Title',
  'item/Status/Value': 'Completed'
}, 'shared_sharepointonline');
```

`PatchItem` is the same operation under the designer's id; both names work.

##### Column formats for PostItem / UpdateItem

Write every column type the way the designer does (measured in `conformance/flows/sp-write.ff.ts`) — there is no need to fall back to `HttpRequest` + REST for lookups, people or multi-value columns:

| Column | Write it as |
|---|---|
| Text, number, yes/no, date | `'item/Title': 'x'`, `'item/Amount': 42.5`, `'item/Approved': true`, `'item/DueDate': '2026-05-01'` |
| Choice | `'item/Status/Value': 'Done'` |
| Multi-choice | `'item/Tags': [{ Value: 'a' }, { Value: 'b' }]` |
| Lookup | `'item/Category/Id': 7` |
| Multi-lookup | `'item/RelatedCategories': [{ Id: 1 }, { Id: 2 }]` |
| Person or group | `'item/Owner/Claims': 'anna@contoso.com'` (an email, login or claims string) |
| Multi-person | `'item/Reviewers': [{ Claims: 'anna@contoso.com' }, { Claims: 'ben@contoso.com' }]` |

An object literal under `item` compiles to the same flat keys, so `item: { Title: 'x', Status: { Value: 'Done' }, Team: [{ Id: 1 }] }` and the `'item/...'` form are interchangeable — pick one per flow. A column whose expression finds nothing is sent as null and **clears** the column; a null sub-value (`item/Status/Value`, `item/Category/Id`, `item/Owner/Claims`) leaves the column unchanged. The response is the item in the `GetItem` shape (a choice as `{ Value }`, a lookup as `{ Id, Value }`, a person as `{ Claims, DisplayName, Email }`), so `ctx.body('Create')?.['ID']` and `?.['Status']?.['Value']` read back directly.

#### DeleteItem
```typescript
await ctx.connectors.sharepoint.DeleteItem('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{list-guid}',
  id: 123
}, 'shared_sharepointonline');
```

### File Operations

#### CreateFile
```typescript
await ctx.connectors.sharepoint.CreateFile('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  folderPath: '/Shared Documents/Reports',
  name: 'report.pdf',
  body: '<file content or base64>'
}, 'shared_sharepointonline');
```

#### GetFileContent
```typescript
await ctx.connectors.sharepoint.GetFileContent('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  id: '{file-identifier}'
}, 'shared_sharepointonline');
```

#### GetFileContentByPath
```typescript
await ctx.connectors.sharepoint.GetFileContentByPath('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  path: '/Shared Documents/Reports/report.pdf'
}, 'shared_sharepointonline');
```

#### GetFileMetadata / GetFileMetadataByPath
```typescript
await ctx.connectors.sharepoint.GetFileMetadata('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  id: '{file-identifier}'
}, 'shared_sharepointonline');

await ctx.connectors.sharepoint.GetFileMetadataByPath('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  path: '/Shared Documents/Reports/report.pdf'
}, 'shared_sharepointonline');
```

#### UpdateFile
```typescript
await ctx.connectors.sharepoint.UpdateFile('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  id: '{file-identifier}',
  body: '<updated file content>'
}, 'shared_sharepointonline');
```

#### DeleteFile
```typescript
await ctx.connectors.sharepoint.DeleteFile('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  id: '{file-identifier}'
}, 'shared_sharepointonline');
```

#### CopyFileAsync / MoveFileAsync (default — use these when you have a file ID)

The modern "Copy file" / "Move file" Power Automate actions are `CopyFileAsync` and `MoveFileAsync`. They take a **file identifier** (`sourceFileId`) — exactly what trigger/list-item outputs like `body/{Identifier}` give you.

```typescript
await ctx.connectors.sharepoint.CopyFileAsync('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  'parameters/sourceFileId': '{file-identifier}',
  'parameters/destinationDataset': 'https://contoso.sharepoint.com/sites/OtherSite',
  'parameters/destinationFolderPath': '/Shared Documents/Archive',
  'parameters/nameConflictBehavior': 2  // 0=Fail, 1=Replace, 2=Rename
}, 'shared_sharepointonline');

await ctx.connectors.sharepoint.MoveFileAsync('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  'parameters/sourceFileId': '{file-identifier}',
  'parameters/destinationDataset': 'https://contoso.sharepoint.com/sites/MySite',
  'parameters/destinationFolderPath': '/Shared Documents/Processed',
  'parameters/nameConflictBehavior': 1
}, 'shared_sharepointonline');
```

#### CopyFile / MoveFile (local names of the Async operations)

`CopyFile`, `MoveFile`, `CopyFolder` and `MoveFolder` are written to the deployed flow as `CopyFileAsync`, `MoveFileAsync`, `CopyFolderAsync` and `MoveFolderAsync`, so they take exactly the parameters shown above. There is **no path-based form**: `parameters/sourceFilePath` is not a parameter of any of them, and Power Automate refuses a flow that passes it. When all you have is a path, get the file's identifier first:

```typescript
await ctx.connectors.sharepoint.GetFileMetadataByPath('Find_report', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  path: '/Shared Documents/report.pdf'
}, 'shared_sharepointonline');

await ctx.connectors.sharepoint.CopyFileAsync('Copy_report', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  'parameters/sourceFileId': ctx.body('Find_report')?.['Id'],
  'parameters/destinationDataset': 'https://contoso.sharepoint.com/sites/OtherSite',
  'parameters/destinationFolderPath': '/Shared Documents/Archive',
  'parameters/nameConflictBehavior': 2
}, 'shared_sharepointonline');
```

> **General rule for connector operation variants:** Several Power Automate connector operations come in paired variants where the name encodes which key parameter shape they expect (`*ByPath` vs by-ID, `*Async` vs sync, `*V2` vs `V1`, etc.). The operation **name** and the **parameter** must agree — the cloud validator won't auto-coerce one into the other. If activation fails with "<X> is required" for a field you didn't intend to supply, the operation variant is the first thing to check, not the parameters. When the source is an ID from a trigger or list query, use the non-`ByPath` variant; when it is a literal path, use the `ByPath` variant where one exists (`GetFileContentByPath`, `GetFileMetadataByPath`, `GetFolderMetadataByPath`). Copy and move have no path variant (see above).

#### Fast copy/move via SharePoint REST (when latency matters)

`CopyFileAsync` / `MoveFileAsync` queue a background job on SharePoint and Power Automate then polls until completion. That polling cycle has a **multi-second floor regardless of file size** — typically 7–10 seconds even for a 3 KB file. For background flows this is harmless; for user-facing or latency-sensitive paths it dominates the runtime.

Bypass the connector by calling SharePoint's `SP.MoveCopyUtil.CopyFile` / `MoveFile` REST endpoint directly via `HttpRequest`. One round trip, no polling — usually sub-second.

```typescript
// Inputs you need to assemble first:
//   - srcAbsoluteUrl: https://<tenant>.sharepoint.com<server-relative source path>
//   - destAbsoluteUrl: https://<tenant>.sharepoint.com<server-relative destination path>/<filename>
// Trigger outputs from SharePoint file triggers usually expose body/{Path}, body/{Name},
// and body/{FullPath} — combine them (or read site origin from ctx.parameters) to build the
// two absolute URLs.

await ctx.connectors.sharepoint.HttpRequest('Copy_file_fast', {
  dataset: ctx.parameters('SharePoint site URL (cr_SiteUrl)'),
  'parameters/method': 'POST',
  'parameters/uri': '_api/SP.MoveCopyUtil.CopyFile',
  'parameters/headers': {
    'Content-Type': 'application/json;odata=verbose',
    Accept: 'application/json;odata=nometadata'
  },
  'parameters/body': ctx.eval(`@{json(concat(
    '{"srcUrl":"', variables('SrcAbsoluteUrl'),
    '","destUrl":"', variables('DestAbsoluteUrl'),
    '","options":{"KeepBoth":true,"ResetAuthorAndCreatedOnCopy":false,"ShouldBypassSharedLocks":true}}'
  ))}`)
}, 'shared_sharepointonline');
```

For Move, replace `SP.MoveCopyUtil.CopyFile` with `SP.MoveCopyUtil.MoveFile`. The `options` object controls conflict behavior:

| Field | Effect |
|---|---|
| `KeepBoth: true` | Auto-rename the copy (equivalent to `nameConflictBehavior: 2` on the connector op) |
| `KeepBoth: false` + (no other flags) | Fail on conflict (≈ `nameConflictBehavior: 0`) |
| `ShouldBypassSharedLocks: true` | Required when the source is checked out or under retention |
| `ResetAuthorAndCreatedOnCopy: true` | Stamp the copy with the current user/now instead of preserving original metadata |

**Trade-offs vs the connector op:**
- Fastest path (1 round trip vs poll-until-done) — typical 8x speedup for small files.
- You assemble absolute URLs yourself; the connector did this for you from the file ID.
- Bypasses Power Automate's built-in retry/error UX — wrap in a try/catch scope ([Rule 6](SKILL.md#6-trycatch-must-have-a-finally-scope-or-an-explicit-runafter-covering-both-paths)) if the destination might collide or the source might be locked.

The FlowForger local engine implements `CopyFile` / `MoveFile` using exactly this REST endpoint — see `packages/connectors-sharepoint/src/index.ts` `copyFile()` for the reference shape (absolute URLs, `srcUrl`/`destUrl`/`options` body).

### Folder Operations

#### CreateNewFolder
```typescript
await ctx.connectors.sharepoint.CreateNewFolder('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{library-guid}',
  'parameters/path': 'NewFolderName'
}, 'shared_sharepointonline');
```

#### ListFolder
```typescript
await ctx.connectors.sharepoint.ListFolder('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  id: '{folder-identifier}'
}, 'shared_sharepointonline');
```

#### GetFolderMetadata / GetFolderMetadataByPath
```typescript
await ctx.connectors.sharepoint.GetFolderMetadata('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  id: '/Shared Documents/FolderName'
}, 'shared_sharepointonline');
```

#### CopyFolderAsync / MoveFolderAsync
```typescript
await ctx.connectors.sharepoint.CopyFolderAsync('ActionName', {
  dataset: 'https://source.sharepoint.com/sites/Site1',
  'parameters/sourceFolderId': '/Documents/SourceFolder',
  'parameters/destinationDataset': 'https://dest.sharepoint.com/sites/Site2',
  'parameters/destinationFolderPath': '/Documents/DestFolder',
  'parameters/nameConflictBehavior': 2
}, 'shared_sharepointonline');
```

### Document Library File Items

#### GetFileItems
```typescript
await ctx.connectors.sharepoint.GetFileItems('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{library-guid}',
  '$filter': "ContentType eq 'Document'",
  '$top': 100
}, 'shared_sharepointonline');
```

#### PatchFileItem
```typescript
await ctx.connectors.sharepoint.PatchFileItem('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{library-guid}',
  id: 123,
  'item/Title': 'Updated Document Title'
}, 'shared_sharepointonline');
```

### Sharing, content approval, resolve person

These address an item by its list or library (`table`) and its item ID (`id` — `ItemId` from `CreateFile`/`GetFileMetadata`, `ID` from the item operations), never by a file GUID.

```typescript
// Sharing link: view | edit, organization | anonymous (anonymous needs the tenant to allow it)
await ctx.connectors.sharepoint.CreateSharingLink('Share_report', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{library-guid}',
  id: ctx.body('Create_file')?.['ItemId'],
  'permission/type': 'view',
  'permission/scope': 'organization'
}, 'shared_sharepointonline');
// the URL: ctx.body('Share_report')?.['link']?.['webUrl']

// Grant access: the role is a SharePoint role id — role:1073741826 can view, role:1073741827 can edit
await ctx.connectors.sharepoint.GrantAccess('Grant_edit', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{library-guid}',
  id: ctx.body('Create_file')?.['ItemId'],
  'parameter/recipients': 'anna@contoso.com;ben@contoso.com',
  'parameter/roleValue': 'role:1073741827',
  'parameter/emailBody': 'Please review.',
  'parameter/sendEmail': false            // recipients are notified unless this is false
}, 'shared_sharepointonline');

// Stop sharing: deletes all links and removes everyone with direct access except the owners
await ctx.connectors.sharepoint.UnshareItem('Stop_sharing', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{library-guid}',
  id: ctx.body('Create_file')?.['ItemId']
}, 'shared_sharepointonline');

// Resolve person: the one user a person column accepts (fails unless exactly one matches)
await ctx.connectors.sharepoint.SearchForUser('Find_owner', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{list-guid}',
  entityId: 'Owner',                       // the person column: internal name or id
  searchValue: 'anna@contoso.com'          // an email, a name (or its beginning), or a claims string
}, 'shared_sharepointonline');
// write it to a person column: 'item/Owner/Claims': ctx.body('Find_owner')?.['Claims']
```

**Content approval.** An item of a list or library with content approval on carries `{ModerationStatus}` (`Pending`, `Approved`, `Denied`, `Draft`, `Scheduled`) and `{ModerationComment}`: read them with `GetItem`/`GetFileItem` — there is no "get approval status" operation. `SetApprovalStatus` changes the status:

```typescript
await ctx.connectors.sharepoint.GetFileMetadata('Get_etag', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  id: ctx.body('Get_document')?.['{Identifier}']
}, 'shared_sharepointonline');
/** @retryPolicy {"type":"none"} */
await ctx.connectors.sharepoint.SetApprovalStatus('Approve_document', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  table: '{library-guid}',
  id: ctx.body('Get_document')?.['ID'],
  approvalAction: 'Approve',               // Approve | Reject | Submit
  comments: 'Looks good',
  entityTag: ctx.body('Get_etag')?.['ETag']   // a FILE needs its current ETag; a list item needs none
}, 'shared_sharepointonline');
```

| Status | Approve | Reject | Submit |
|---|---|---|---|
| Pending | → Approved | → Denied | nothing changes |
| Approved | nothing changes | **refused (502)** | **refused (502)** |
| Denied | **refused (502)** | nothing changes | item → Pending; a file needs minor versions |

So check `{ModerationStatus}` first (`if (... === 'Pending')`), or expect the failure. A refused action answers 502, which the cloud's default retry policy retries for minutes: hence `@retryPolicy {"type":"none"}`. Without the right `entityTag` a file answers 409.

### Custom REST API (HttpRequest)

```typescript
await ctx.connectors.sharepoint.HttpRequest('ActionName', {
  dataset: 'https://contoso.sharepoint.com/sites/MySite',
  'parameters/method': 'GET',
  'parameters/uri': '_api/web/lists',
  'parameters/headers': {
    Accept: 'application/json;odata=verbose',
    'Content-Type': 'application/json'
  },
  'parameters/body': { key: 'value' }  // For POST/PATCH: an object, or JSON text
}, 'shared_sharepointonline');
```

A nested `parameters: { method, uri, headers, body }` object compiles to the same `parameters/...` keys — use one form per call, not both. A body built at run time is `ctx.string(ctx.outputs('Body'))`. Don't write `JSON.stringify({ ... })` or `ctx.string({ ... })` around an object literal: it compiles to `@string({ key: 'value' })`, which is not an expression, and the save is refused (`EXPR_SYNTAX`).

What the action returns (measured against the cloud):

- Without an `Accept` header the response is OData verbose: read `body('X')?['d']?['results']` (a collection) or `body('X')?['d']?['Title']`. With `Accept: application/json;odata=nometadata` it is `body('X')?['value']` / `body('X')?['Title']`.
- Null properties at the top level of the JSON body are dropped, so use `?[...]` for columns that may be empty.
- A non-JSON response (a file's `/$value`) is `{ $content-type, $content }`. `string(body('X'))` gives its text.
- A MERGE or DELETE (`X-HTTP-Method`) answers 204 with no body: check `outputs('X')?['statusCode']`, not `body('X')`.
- On failure, `body('X')` is `{ status, message, source, errors }`. `message` is SharePoint's message.

---

## Dataverse Connector

Access via `ctx.connectors.dataverse` | Connection: `shared_commondataserviceforapps`

### ListRecords
```typescript
await ctx.connectors.dataverse.ListRecords('ActionName', {
  entityName: 'accounts',
  '$select': 'name,accountnumber,revenue',
  '$filter': 'statecode eq 0 and revenue gt 1000000',
  '$orderby': 'name asc',
  '$top': 50,
  '$expand': 'primarycontactid($select=fullname,emailaddress1)'
}, 'shared_commondataserviceforapps');
```

The query parameters are `$select`, `$filter`, `$orderby`, `$expand`, `$top`, `$skiptoken` and `fetchXml`. **There is no `$skip`, `$apply` or `$count`**, and the `$` is part of the name: `select`, `filter`, `orderby`, `expand`, `top` are not renamed. Power Automate refuses a flow that passes any of them (`WorkflowOperationParametersExtraParameter`; measured Dec 2026, `conformance/save-rules/connector-params.mjs`), `flowforger validate` reports them (`DSL052` / `CONNECTOR_PARAM_UNDEFINED`) and the local connector refuses them too.

| You want | Use |
|---|---|
| Aggregates or grouping | `fetchXml` with `<fetch aggregate="true">` |
| A row count | `ctx.length(ctx.body('X')?.['value'])`, or a `fetchXml` count aggregate |
| More than one page | A pagination policy (`@runtimeConfig {"paginationPolicy":{"minimumItemCount":5000}}`); `$skiptoken` continues from a page |

### GetItem / RetrieveRecord
```typescript
await ctx.connectors.dataverse.GetItem('ActionName', {
  entityName: 'accounts',
  recordId: 'guid-here',
  '$select': 'name,accountnumber'
}, 'shared_commondataserviceforapps');
```

A `recordId` that is null or empty (an optional lookup that is not set) fails the action with `WorkflowOperationParametersRuntimeMissingValue … may not be null or empty: 'recordId'` — in one production flow this was 170 of 184 failures. Guard the read with `if (!ctx.empty(<the lookup>))` and read the Skipped action's output with `?.[...]` afterwards (see [examples.md](examples.md#example-12-optional-lookup-with-a-fallback-dataverse)). A valid id of the wrong table (a contact id against `accounts`) is a 404 `Entity 'account' With Id = … Does Not Exist`.

### What a Dataverse row looks like

The body of GetItem/ListRecords rows (measured in the cloud; the local engine returns the same):

| Column type | In the body | Read it as |
|---|---|---|
| Text, number, date | the raw value (`revenue: 1000000`, `createdon: '2026-10-17T08:00:00Z'`) | `body('Row')?['revenue']` |
| **Choice / OptionSet, State, Status** | the **integer** option value (`brk_anrede: 200000001`, `statecode: 0`) — never the label | compare with the number: `if (ctx.body('Row')?.['brk_anrede'] === 200000001)`. A comparison with the label (`=== 'Herr'`) is always false and nobody notices. The label is in `body('Row')?['brk_anrede@OData.Community.Display.V1.FormattedValue']` |
| **Lookup** | `_<name>_value` holding the GUID, plus three annotations: `_<name>_value@OData.Community.Display.V1.FormattedValue` (display name), `_<name>_value@Microsoft.Dynamics.CRM.lookuplogicalname` (target table, e.g. `account` or `contact` for a Customer lookup), `_<name>_value@Microsoft.Dynamics.CRM.associatednavigationproperty` | `body('Row')?['_parentcustomerid_value']` for the id; branch a Customer/polymorphic lookup on `…@Microsoft.Dynamics.CRM.lookuplogicalname` |
| Empty lookup, empty column | the column is **absent** from the row (null columns are omitted), so a read gives `null` | `ctx.empty(...)` / `?? fallback` |
| Boolean (Two options) | `true` / `false` | — |
| Expanded relation (`$expand`) | a single-valued navigation is a nested object; a collection is an array under the navigation property, plus a `<nav>@odata.nextLink` sibling (null columns inside expanded rows are kept) | `body('Row')?['primarycontactid']?['fullname']` |

Writes take the logical names: a lookup is set with `'<nav>@odata.bind': '/accounts(<guid>)'`, a Choice with its integer.

### CreateRecord
```typescript
await ctx.connectors.dataverse.CreateRecord('ActionName', {
  entityName: 'contacts',
  item: {
    firstname: 'John',
    lastname: 'Doe',
    emailaddress1: 'john@example.com',
    'parentcustomerid_account@odata.bind': '/accounts(guid-here)'
  }
}, 'shared_commondataserviceforapps');
```

### UpdateRecord
```typescript
await ctx.connectors.dataverse.UpdateRecord('ActionName', {
  entityName: 'accounts',
  recordId: 'guid-here',
  item: { name: 'Updated Name', revenue: 2000000 }
}, 'shared_commondataserviceforapps');
```

### UpdateOnlyRecord
Same as UpdateRecord but only updates fields that have changed (no merge with existing data).
```typescript
await ctx.connectors.dataverse.UpdateOnlyRecord('ActionName', {
  entityName: 'accounts',
  recordId: 'guid-here',
  item: { revenue: 3000000 }
}, 'shared_commondataserviceforapps');
```

### DeleteRecord
```typescript
await ctx.connectors.dataverse.DeleteRecord('ActionName', {
  entityName: 'accounts',
  recordId: 'guid-here'
}, 'shared_commondataserviceforapps');
```

### PerformBoundAction
```typescript
await ctx.connectors.dataverse.PerformBoundAction('ActionName', {
  entityName: 'accounts',
  recordId: 'guid-here',
  actionName: 'Microsoft.Dynamics.CRM.QualifyLead',
  item: { /* action parameters */ }
}, 'shared_commondataserviceforapps');
```

---

## Office 365 Connector

Access via `ctx.connectors.office365` | Connection: `shared_office365`

### SendEmailV2
```typescript
await ctx.connectors.office365.SendEmailV2('ActionName', {
  'emailMessage/To': 'recipient@example.com',
  'emailMessage/Subject': 'Email Subject',
  'emailMessage/Body': '<p>HTML email body</p>',
  'emailMessage/Cc': 'cc@example.com',
  'emailMessage/Bcc': 'bcc@example.com',
  'emailMessage/Importance': 'Normal'   // Low, Normal, High
}, 'shared_office365');
```

The body is always HTML. **There is no `emailMessage/IsHtml`** (nor `isHtml`) on `SendEmailV2` or `SharedMailboxSendEmailV2`: Power Automate refuses a flow that passes it (`WorkflowOperationParametersExtraParameter`, measured), `flowforger validate` reports it (`DSL052` / `CONNECTOR_PARAM_UNDEFINED`) and the local connector refuses it. For plain text, write the text as HTML. Other fields: `emailMessage/ReplyTo`, `/From`, `/Sensitivity`, `/Attachments` (`[{ Name, ContentBytes }]`).

### GetEmailsV2
```typescript
await ctx.connectors.office365.GetEmailsV2('ActionName', {
  folderPath: 'Inbox',
  fetchOnlyUnread: true,
  top: 25,
  importance: 'Any'
}, 'shared_office365');
```

### ReplyToEmailV2
```typescript
await ctx.connectors.office365.ReplyToEmailV2('ActionName', {
  messageId: ctx.body('GetEmail')?.['id'],
  comment: '<p>Reply body</p>',
  replyAll: false
}, 'shared_office365');
```

### HttpRequest (Send HTTP Request to Microsoft Graph)
```typescript
await ctx.connectors.office365.HttpRequest('ActionName', {
  'Uri': 'https://graph.microsoft.com/v1.0/me/messages',
  'Method': 'GET',       // GET, POST, PATCH, DELETE
  'Body': '{}',          // JSON string for POST/PATCH
  'ContentType': 'application/json'
}, 'shared_office365');
```

### Calendar: CreateEventV4 / GetEventsV4
```typescript
await ctx.connectors.office365.CreateEventV4('ActionName', {
  calendarId: 'Calendar',
  subject: 'Meeting',
  start: '2024-06-15T10:00:00Z',
  end: '2024-06-15T11:00:00Z',
  timeZone: 'UTC',
  body: '<p>Agenda</p>',
  requiredAttendees: 'attendee@example.com'
}, 'shared_office365');
```

---

## Excel Online Connector

Access via `ctx.connectors.excelonline` | Connection: `shared_excelonlinebusiness`

### GetTables
```typescript
await ctx.connectors.excelonline.GetTables('ActionName', {
  source: 'drives/{drive-id}/items/{file-id}'
}, 'shared_excelonlinebusiness');
```

### GetRows
```typescript
await ctx.connectors.excelonline.GetRows('ActionName', {
  source: 'drives/{drive-id}/items/{file-id}',
  table: 'Table1',
  '$filter': "Status eq 'Active'",
  '$top': 100,
  '$orderby': 'Name asc'
}, 'shared_excelonlinebusiness');
```

### AddRow
```typescript
await ctx.connectors.excelonline.AddRow('ActionName', {
  source: 'drives/{drive-id}/items/{file-id}',
  table: 'Table1',
  item: { Name: 'New Entry', Value: 42, Status: 'Active' }
}, 'shared_excelonlinebusiness');
```

### UpdateRow
```typescript
await ctx.connectors.excelonline.UpdateRow('ActionName', {
  source: 'drives/{drive-id}/items/{file-id}',
  table: 'Table1',
  id: '{row-key}',
  item: { Status: 'Completed' }
}, 'shared_excelonlinebusiness');
```

### DeleteRow
```typescript
await ctx.connectors.excelonline.DeleteRow('ActionName', {
  source: 'drives/{drive-id}/items/{file-id}',
  table: 'Table1',
  id: '{row-key}'
}, 'shared_excelonlinebusiness');
```

### GetRange / UpdateRange (local only)

> **These two run locally only.** The cloud's Excel Online (Business) connector has no `GetRange` or `UpdateRange` operation, so a flow that calls them is emitted with an operation id Power Automate does not know and fails once deployed. Use them for local experiments; in a flow you deploy, read rows with `GetItems` (`ListRows`) or run an Office Script.

```typescript
await ctx.connectors.excelonline.GetRange('ActionName', {
  source: 'drives/{drive-id}/items/{file-id}',
  worksheetName: 'Sheet1',
  range: 'A1:D10'
}, 'shared_excelonlinebusiness');

await ctx.connectors.excelonline.UpdateRange('ActionName', {
  source: 'drives/{drive-id}/items/{file-id}',
  worksheetName: 'Sheet1',
  range: 'A1:B2',
  values: [['Name', 'Value'], ['Test', '42']]
}, 'shared_excelonlinebusiness');
```

---

## Word Online Connector

Access via `ctx.connectors.wordonline` | Connection: `shared_wordonlinebusiness`

### PopulateAWordTemplate
```typescript
await ctx.connectors.wordonline.PopulateAWordTemplate('ActionName', {
  source: 'me',                               // or a SharePoint site URL, groups/<id>, sites/<id>
  drive: '{drive-id}',                        // the document library's drive id
  file: '/Templates/Invoice.docx',            // an item id or a path
  // Template fields: one key per content control, by the control's numeric id (not its title).
  // Compiles to dynamicFileSchema/1325480521, ...
  dynamicFileSchema: {
    '1325480521': 'Contoso Inc.',
    '1873251098': '2024-06-15'
  }
}, 'shared_wordonlinebusiness');
```

### ConvertWordDocumentToPdf
```typescript
await ctx.connectors.wordonline.ConvertWordDocumentToPdf('ActionName', {
  source: 'drives/{drive-id}/items/{file-id}'
}, 'shared_wordonlinebusiness');
```

---

## Approvals Connector

Access via `ctx.connectors.approvals` | Connection: `shared_approvals`

> **Note:** Approvals use webhook callbacks. Use `ctx.connectorWebhook()` instead of `ctx.connectors.approvals` for `StartAndWaitForAnApproval`. Its arguments are **positional** — `ctx.connectorWebhook(actionName, connector, operation, params, connectionReferenceName?, authentication?)`; an object form such as `ctx.connectorWebhook('Name', { connector, operation, params })` is not supported. Approvals cannot be executed locally with the engine.

### StartAndWaitForAnApproval (via connectorWebhook)
```typescript
await ctx.connectorWebhook('WaitForApproval', 'approvals', 'StartAndWaitForAnApproval', {
  approvalType: 'Basic',                      // or 'CustomResponse'
  WebhookApprovalCreationInput: {
    title: 'Approve expense report',
    assignedTo: 'approver@example.com',       // semicolon-separated for multiple
    details: 'Please review the attached expense report.',
    requestor: 'submitter@example.com',
    enableNotifications: true,
    enableReassignment: true
  }
}, 'shared_approvals');

// Check approval result — use inline, e.g. in an if condition:
// ctx.body('WaitForApproval')?.['outcome'] === 'Approve'
```

### CreateAnApproval (fire-and-forget)
```typescript
await ctx.connectors.approvals.CreateAnApproval('CreateApproval', {
  approvalType: 'Basic',
  ApprovalCreationInput: {                    // compiles to ApprovalCreationInput/title, ...
    title: 'Approve request',
    assignedTo: 'approver@example.com',
    details: 'Please review.',
    enableNotifications: true,
    enableReassignment: true
  }
}, 'shared_approvals');
```

### WaitForAnApproval
```typescript
await ctx.connectorWebhook('WaitForResult', 'approvals', 'WaitForAnApproval', {
  approvalName: ctx.body('CreateApproval')?.['name']
}, 'shared_approvals');
```

---

## Teams Connector

Access via `ctx.connectors.teams` | Connection: `shared_teams`

### PostMessageToConversation / PostCardToConversation

`body.recipient` means something different for each `location` — this is the shape Power Automate itself emits:

```typescript
// Chat with Flow bot -> recipient is the USER (email / UPN / AAD object id)
await ctx.connectors.teams.PostMessageToConversation('NotifyUser', {
  poster: 'Flow bot',
  location: 'Chat with Flow bot',
  body: {
    recipient: ctx.outputs('GetContact')?.['body/emailaddress1'],
    messageBody: '<strong>Neuer Auftrag zugewiesen</strong>'
  }
}, 'shared_teams');

// Group chat -> recipient is the CHAT ID
await ctx.connectors.teams.PostMessageToConversation('NotifyGroup', {
  poster: 'Flow bot',
  location: 'Group chat',
  body: { recipient: '19:...@thread.v2', messageBody: '<p>Hi</p>' }
}, 'shared_teams');

// Channel -> recipient is an OBJECT with groupId + channelId
await ctx.connectors.teams.PostMessageToConversation('NotifyChannel', {
  poster: 'User',
  location: 'Channel',
  body: {
    recipient: { groupId: 'team-guid', channelId: '19:...@thread.tacv2' },
    messageBody: '<p>Hi</p>'
  }
}, 'shared_teams');
```

`messageBody` is HTML for `PostMessageToConversation` and an Adaptive Card (object or JSON string) for `PostCardToConversation`.

> **Local runs / debug mode:** the Flow bot identity does not exist outside a deployed flow — a delegated Graph token cannot post as it. For `location: 'Chat with Flow bot'` the local engine emulates the post by find-or-creating the **1:1 chat between you and the recipient** and posting there, so the message arrives from your account instead of the "Workflows" bot. Multiple `;`-separated recipients each get their own message. A recipient equal to the signed-in user fails — Graph cannot create a chat with yourself. Deployed behaviour is unaffected.

---

## Generic Connector (Any Connector)

For connectors not explicitly typed, use bracket notation:

```typescript
await ctx.connectors['teams'].PostMessageToConversation('PostToTeams', {
  // connector-specific parameters
}, 'shared_teams');
```

## The authentication argument and `X-MS-APIM-Tokens`

Every connector call takes an optional **fourth argument**, `authentication`, emitted as the action's `inputs.authentication`. You will meet it in pulled child flows:

```typescript
await ctx.connectors.sharepoint.GetItems('Get_items', { dataset: site, table: list }, 'shared_sharepointonline', {
  type: 'Raw',
  value: ctx.json(ctx.decodeBase64(ctx.triggerOutputs().headers['X-MS-APIM-Tokens']))['$ConnectionKey']
});
```

- **What it is:** the "run-only user" connection pattern. When a parent flow calls a child flow whose connections are set to *Provided by run-only user*, the call carries the parent's connection tokens in the `X-MS-APIM-Tokens` trigger header, and each child action authenticates with that key instead of its own connection reference.
- **Do:** keep it on every connector call in such a flow, and add the same argument to connector calls you create there — a call without it is emitted with the default `"@parameters('$authentication')"`, i.e. the child's own connection, which may not exist for the run-only user.
- **Do not:** add it to a flow that is not called this way; without the header the expression fails in the cloud (`headers['X-MS-APIM-Tokens']` is a non-null-safe read).
- **Locally:** `flowforger run` ignores the `authentication` argument entirely and authenticates with the tokens you pass (`--auth`, `--sp-token`, …), so a child flow runs locally without the header.

---

## Connection Reference Summary

| Connector | Reference Name | apiId |
|-----------|---------------|-------|
| SharePoint | `shared_sharepointonline` | `.../shared_sharepointonline` |
| Dataverse | `shared_commondataserviceforapps` | `.../shared_commondataserviceforapps` |
| Office 365 | `shared_office365` | `.../shared_office365` |
| Excel Online | `shared_excelonlinebusiness` | `.../shared_excelonlinebusiness` |
| Word Online | `shared_wordonlinebusiness` | `.../shared_wordonlinebusiness` |
| Approvals | `shared_approvals` | `.../shared_approvals` |
| Teams | `shared_teams` | `.../shared_teams` |

All apiIds are prefixed with `/providers/Microsoft.PowerApps/apis/`.

## Referencing Connector Outputs

```typescript
ctx.body('ActionName')                   // Full response body
ctx.body('ActionName')?.['value']        // Array of items (list operations)
ctx.body('ActionName')?.['ID']           // Specific property
ctx.outputs('ActionName')?.['body/id']   // Via outputs path — same value as ctx.body('ActionName')?.['id']
```

Both forms are equivalent (pulled flows use the slash path). A connector action that was **Skipped** answers `null` to every null-safe read, so `?? fallback` and `ctx.empty()` handle an optional read without a second condition; see [SKILL.md](SKILL.md#when-to-use-ctxbody-vs-ctxoutputs).
