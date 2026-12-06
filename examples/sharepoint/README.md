# SharePoint Connector Examples

This directory contains example flows demonstrating SharePoint connector operations in FlowForger.

## Configuring the examples

Each example declares its tenant-specific values in a configuration block at the top
of `run()` — edit those and the flow is ready to run. See
[Configuring the examples](../README.md#configuring-the-examples) for what each value
means, where to find it, and which mechanism to use in a production flow.

## Available Operations

### List Item Operations

**Get Items** (`GetItems`)
- Retrieve multiple items from a SharePoint list
- Example: `get-items.ff.ts`
- DSL: `ctx.connectors.sharepoint.GetItems('Name', { ... }, 'shared_sharepointonline')`

**Get Item by ID** (`GetItemById`)
- Retrieve a single list item by ID
- DSL: `ctx.connectors.sharepoint.GetItemById('Name', { ... }, 'shared_sharepointonline')`

**Create Item** (`CreateItem`)
- Create a new item in a SharePoint list
- Example: `create-item.ff.ts`
- DSL: `ctx.connectors.sharepoint.CreateItem('Name', { ... }, 'shared_sharepointonline')`

**Update Item** (`UpdateItem`)
- Update an existing list item
- Example: `update-item.ff.ts`
- DSL: `ctx.connectors.sharepoint.UpdateItem('Name', { ... }, 'shared_sharepointonline')`

**Delete Item** (`DeleteItem`)
- Delete a list item
- Example: `delete-item.ff.ts`
- DSL: `ctx.connectors.sharepoint.DeleteItem('Name', { ... }, 'shared_sharepointonline')`

### File Operations (Phase 1)

**Create File** (`CreateFile`)
- Upload a file to a SharePoint document library
- Example: `create-file.ff.ts`
- DSL: `ctx.connectors.sharepoint.CreateFile('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset` (site URL), `folderPath`, `name`, `body` (file content)
- These are flat parameters — do **not** nest them under a `parameters: { ... }` object. The DSL flattens a nested object to `parameters/folderPath` etc., and Power Automate rejects the flow on save with `WorkflowOperationParametersExtraParameter: The API operation does not contain a definition for parameter 'parameters'`.

**Get File Content** (`GetFileContent`)
- Retrieve file content by file ID
- Example: `get-file-content.ff.ts`
- DSL: `ctx.connectors.sharepoint.GetFileContent('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `id` (file unique ID)
- Returns: `{ $content: base64, $contentType: string }`

**Get File Content by Path** (`GetFileContentByPath`)
- Retrieve file content by server-relative path
- DSL: `ctx.connectors.sharepoint.GetFileContentByPath('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `path` (server-relative path)
- Returns: `{ $content: base64, $contentType: string }`

**Update File** (`UpdateFile`)
- Replace file content
- DSL: `ctx.connectors.sharepoint.UpdateFile('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `id` (file unique ID), `body` (new content)

**Delete File** (`DeleteFile`)
- Delete a file from library
- DSL: `ctx.connectors.sharepoint.DeleteFile('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `id` (file unique ID)

**Copy File** (`CopyFile`)
- Copy a file to another location
- Example: `copy-file.ff.ts`
- DSL: `ctx.connectors.sharepoint.CopyFile('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `id`, `destSiteUrl`, `destFolderPath`

**Move File** (`MoveFile`)
- Move a file to another location
- DSL: `ctx.connectors.sharepoint.MoveFile('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `id`, `destSiteUrl`, `destFolderPath`

**Get File Metadata** (`GetFileMetadata`)
- Get file properties by ID
- DSL: `ctx.connectors.sharepoint.GetFileMetadata('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `id`
- Returns: File properties including Name, UniqueId, ServerRelativeUrl, Length, TimeCreated, TimeLastModified

**Get File Metadata by Path** (`GetFileMetadataByPath`)
- Get file properties by path
- DSL: `ctx.connectors.sharepoint.GetFileMetadataByPath('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `path`

**Create Folder** (`CreateNewFolder`)
- Create a folder in a list/library
- DSL: `ctx.connectors.sharepoint.CreateFolder('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `table` (list GUID), `parameters/path` (folder path)

### File Properties Operations (Phase 2)

**Get File Properties** (`GetFileProperties`)
- Get library column values for a file
- Example: `get-file-properties.ff.ts`
- DSL: `ctx.connectors.sharepoint.GetFileProperties('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `listId` (library GUID), `itemId` (list item ID)
- Returns: All column values including Title, FileLeafRef, Created, Modified, Author, etc.

**Update File Properties** (`UpdateFileProperties`)
- Update library column values for a file (metadata only, not file content)
- Example: `update-file-properties.ff.ts`
- DSL: `ctx.connectors.sharepoint.UpdateFileProperties('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `listId`, `itemId`, `fields` (object with column values)

**Get Files (Properties Only)** (`GetFilesPropertiesOnly`)
- Get all file/folder properties with advanced filtering and sorting
- Example: `get-files-properties-only.ff.ts`
- DSL: `ctx.connectors.sharepoint.GetFilesPropertiesOnly('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `listId`
- Optional params: `filter` (OData filter), `orderby`, `top`, `folderPath`, `viewScopeOption` (`'Default'` = the folder's direct children only), `view`
- These are all the parameters the cloud operation (`GetFileItems`) defines. `skip`, `select`, `expand` and `includeNestedItems` are refused: Power Automate rejects the flow on save with `WorkflowOperationParametersExtraParameter`, and `flowforger validate` reports them (`DSL052`).
- Returns: Array of list items with File and Folder expanded

**Get Item Changes** (`GetItemChanges`)
- Get version history and audit trail for a file
- Example: `get-item-changes.ff.ts`
- DSL: `ctx.connectors.sharepoint.GetItemChanges('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `listId`, `itemId`
- Optional params: `since` (date), `until` (date)
- Returns: Array of version history entries with timestamps and field changes

### Attachment Operations (Phase 3)

**Add Attachment** (`AddAttachment`)
- Add a file attachment to a list item
- Example: `add-attachment.ff.ts`
- DSL: `ctx.connectors.sharepoint.AddAttachment('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `listId`, `itemId`, `fileName`, `content` (file data)
- Returns: Attachment metadata including FileName and ServerRelativeUrl
- Note: Maximum 90MB per attachment

**Get Attachments** (`GetAttachments`)
- Get list of all attachments for a list item
- Example: `get-attachments.ff.ts`
- DSL: `ctx.connectors.sharepoint.GetAttachments('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `listId`, `itemId`
- Returns: Array of attachment metadata (FileName, ServerRelativeUrl)

**Get Attachment Content** (`GetAttachmentContent`)
- Download attachment file content
- DSL: `ctx.connectors.sharepoint.GetAttachmentContent('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `listId`, `itemId`, `attachmentId` (filename)
- Returns: `{ $content: base64, $contentType: string }`

**Delete Attachment** (`DeleteAttachment`)
- Remove an attachment from a list item
- DSL: `ctx.connectors.sharepoint.DeleteAttachment('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `listId`, `itemId`, `attachmentId` (filename)

### Check In/Out & Version Control Operations (Phase 4)

**Check Out File** (`CheckOutFile`)
- Lock a file for editing, preventing others from making changes
- Example: `checkout-checkin-workflow.ff.ts`
- DSL: `ctx.connectors.sharepoint.CheckOutFile('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `table` (the library), `id` (the file's library item ID, e.g. `ItemId` from `GetFileMetadataByPath`)
- Note: File remains locked until checked in or checkout is discarded

**Check In File** (`CheckInFile`)
- Release file lock and make changes visible to others
- Example: `checkout-checkin-workflow.ff.ts`
- DSL: `ctx.connectors.sharepoint.CheckInFile('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `table`, `id`, `parameter/comment`, `parameter/checkinType` (0=Minor, 1=Major, 2=Overwrite)
- The short spellings `comment` and `checkInType` are written to the deployed flow under the `parameter/` prefix

**Discard Check Out** (`DiscardCheckOut`)
- Cancel checkout without saving changes
- Example: `discard-checkout.ff.ts`
- DSL: `ctx.connectors.sharepoint.DiscardCheckOut('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `table`, `id`
- Note: All changes made while checked out will be lost

### Sharing & Permissions Operations (Phase 6)

Sharing operations address a file or folder by its library item: `table` (the list or
library GUID) and `id` (the item's ID in it, e.g. `ItemId` from `CreateFile` or `ID`
from `GetFileItems`), like the check-out operations.

**Create Sharing Link** (`CreateSharingLink`)
- Create a sharing link for a file or folder
- Examples: `create-sharing-link.ff.ts`, `sharing-workflow.ff.ts`
- Required params: `dataset`, `table`, `id`, `permission/type` (`view` or `edit`), `permission/scope` (`organization` or `anonymous`)
- Optional: `permission/expirationDateTime` (`yyyy-MM-dd`; anonymous links only)
- `anonymous` ("anyone with the link") only works when the tenant allows it
- Returns the link as SharePoint describes it: `ctx.body('X')?.['link']?.['webUrl']` is the URL. Status `201` for a new link, `200` when the same kind of link already existed

**Grant Access** (`GrantAccess`)
- Share an item or folder with specific people
- Examples: `grant-access.ff.ts`, `sharing-workflow.ff.ts`
- Required params: `dataset`, `table`, `id`, `parameter/recipients` (emails, separated by `;`), `parameter/roleValue`
- `parameter/roleValue` is a SharePoint role id: `role:1073741826` (can view) or `role:1073741827` (can edit)
- Optional: `parameter/emailBody` (the message), `parameter/sendEmail` (notify the recipients; on unless `false`)
- Returns nothing (status `200`)

**Stop Sharing** (`UnshareItem`, local name `StopSharing`)
- Delete all sharing links of an item and remove everyone with direct access except the owners
- Examples: `stop-sharing.ff.ts`, `sharing-workflow.ff.ts`
- Required params: `dataset`, `table`, `id`
- Returns nothing (status `200`), also when nothing was shared

### Content Approval Operations (Phase 7)

**Set Content Approval Status** (`SetApprovalStatus`, local name `SetContentApprovalStatus`)
- Approve, reject or resubmit an item of a list or library with content approval on
- Examples: `set-approval-status.ff.ts`, `content-approval-workflow.ff.ts`, `approval-integration.ff.ts`
- Required params: `dataset`, `table`, `id`, `approvalAction` (`Approve`, `Reject` or `Submit`)
- Optional: `comments`; `entityTag`, the file's current ETag (from `GetFileMetadata`), needed for a file when the action changes its status
- What is allowed depends on the current status:

  | Status | Approve | Reject | Submit |
  |---|---|---|---|
  | Pending | → Approved | → Denied | nothing changes |
  | Approved | nothing changes | refused (502) | refused (502) |
  | Denied | refused (502) | nothing changes | an item goes back to Pending; a file is published, which needs minor versions in the library |

- Returns `{ ETag, ApprovalLink, ContentApprovalStatus }` (no `ETag` for a list item)

**Reading the approval status**
- There is no "get approval status" operation. An item of a list or library with content approval on carries `{ModerationStatus}` (`Pending`, `Approved`, `Denied`, `Draft`, `Scheduled`) and, once an approver left one, `{ModerationComment}`: read them with `GetItem`, `GetFileItem` or the list operations
- Examples: `get-approval-status.ff.ts`, `content-approval-workflow.ff.ts`

### Advanced & Specialized Operations (Phase 8)

**Get Lists** (`GetLists` / `GetAllListsAndLibraries`)
- Retrieve all lists and libraries in a SharePoint site
- Examples: `get-lists.ff.ts`, `advanced-workflow.ff.ts`
- DSL: `ctx.connectors.sharepoint.GetLists('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset` (site URL)
- Optional params: `filter` (OData filter), `select` (specific fields)
- Returns: Array of lists with metadata:
  - `Id` - List GUID
  - `Title` - List name
  - `BaseType` - 0=List, 1=Library (numeric)
  - `baseTypeName` - Friendly name (GenericList, DocumentLibrary, etc.)
  - `BaseTemplate` - Template ID
  - `Description` - List description
  - `Hidden` - Visibility flag
  - `ItemCount` - Number of items
  - `RootFolder.ServerRelativeUrl` - Folder path
- Use case: Site discovery, dynamic list selection, inventory management

**Get List Views** (`GetListViews`)
- Retrieve all views for a specific list or library
- Examples: `get-list-views.ff.ts`, `advanced-workflow.ff.ts`
- DSL: `ctx.connectors.sharepoint.GetListViews('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `table` (list ID)
- Returns: Array of views with metadata:
  - `Id` - View GUID
  - `Title` - View name
  - `DefaultView` - Is default view flag
  - `ViewType` - View type (HTML, Grid, Calendar, etc.)
  - `ViewQuery` - CAML query
  - `ViewFields` - Included columns
  - `RowLimit` - Items per page
  - `Hidden` - Visibility flag
- Use case: View management, query extraction, UI customization

**Resolve Person** (`SearchForUser`, local name `ResolvePerson`)
- Find the one user a person column would accept, by email, full name (or its beginning) or claims
- Example: `resolve-person.ff.ts`
- Required params: `dataset`, `table` (the list), `entityId` (the person column: internal name or id), `searchValue`
- Returns a person column value: `Claims`, `DisplayName`, `Email`, `Picture`. Write `Claims` to a person column (`'item/Owner/Claims'`)
- Fails (`404`) unless exactly one user matches
- A site user without a list: `HttpRequest` with `_api/web/ensureuser`, as `advanced-workflow.ff.ts` does

- Use case: User validation, permission assignment, people picker integration
- Note: Automatically ensures user in site if not already present

**Send HTTP Request** (`SendHttpRequest` / `HttpRequest`)
- Execute custom HTTP requests to SharePoint REST API
- Examples: `send-http-request.ff.ts`, `advanced-workflow.ff.ts`
- DSL: `ctx.connectors.sharepoint.SendHttpRequest('Name', { ... }, 'shared_sharepointonline')`
- Required params: `dataset`, `uri` (relative API path)
- Optional params:
  - `method` - HTTP method (GET, POST, PATCH, DELETE, default: GET)
  - `headers` - Custom headers object
  - `body` - Request body for POST/PATCH/PUT
- Returns: Response object:
  - `statusCode` - HTTP status code
  - `headers` - Response headers
  - `body` - Response body (parsed JSON or text)
- Use case: Custom endpoints, unsupported operations, advanced scenarios
- Note: Automatically adds `/_api/` prefix if not present

## Complete Workflow Examples

**File Operations** (`file-operations.ff.ts`)
Demonstrates basic file lifecycle:
1. Creating a file
2. Getting file metadata
3. Updating file content
4. Retrieving updated content
5. Copying file to archive
6. Deleting original file

**File Properties Workflow** (`file-properties-workflow.ff.ts`)
Demonstrates advanced file properties management:
1. Get all files in a folder with filtering
2. Loop through each file
3. Get file properties
4. Check if properties are missing
5. Update properties if needed
6. Get change history for each file

**Attachment Workflow** (`attachment-workflow.ff.ts`)
Demonstrates complete attachment lifecycle:
1. Add multiple attachments to a list item
2. Get list of all attachments
3. Loop through attachments
4. Download each attachment's content
5. Delete specific attachment
6. Verify remaining attachments

**Check Out/Check In Workflow** (`checkout-checkin-workflow.ff.ts`)
Demonstrates version control best practices:
1. Get file metadata
2. Check out file for exclusive editing
3. Update file content while checked out
4. Check in file with comment and version type
5. Track changes with version history

**Discard Check Out** (`discard-checkout.ff.ts`)
Demonstrates abandoning changes:
1. Check out file
2. Decide not to make changes
3. Discard checkout to unlock file

**Version Control Workflow** (`version-control-workflow.ff.ts`)
Demonstrates robust version control with error handling:
1. Find files needing update
2. Check out file
3. Try to update file content
4. Check in with major version on success
5. Discard checkout on failure (error handling)
6. View version history

**Sharing Workflow** (`sharing-workflow.ff.ts`)
Demonstrates complete sharing lifecycle with time-limited access:
1. Create a new document in SharePoint
2. Store the file ID for later operations
3. Create a secure sharing link with organization scope
4. Grant edit access to specific recipients with email notification
5. Wait for review period (7 days)
6. Automatically remove sharing after expiration
7. Return summary of sharing activity

**Create Sharing Link** (`create-sharing-link.ff.ts`)
Demonstrates different sharing link types:
1. View-only link for anonymous users
2. Edit link for organization with expiration
3. Password-protected view link

**Grant Access** (`grant-access.ff.ts`)
Demonstrates different permission levels:
1. Grant view access to single user with custom email
2. Grant edit access to multiple users
3. Grant owner access without email notification

**Stop Sharing** (`stop-sharing.ff.ts`)
Demonstrates removing all sharing:
1. Remove all sharing links and permissions from a file

**Content Approval Workflow** (`content-approval-workflow.ff.ts`)
Demonstrates complete content approval lifecycle:
1. Accept input for site, library, item, action (approve/reject), and comments
2. Get current approval status before making changes
3. Log current status information
4. Branch based on action (approve or reject)
5. Set approval status with comments
6. Verify final status after change
7. Return summary of workflow execution

**Set Approval Status** (`set-approval-status.ff.ts`)
Demonstrates different approval status settings:
1. Approve a document with quality comments
2. Reject a document with feedback
3. Set document to pending approval status

**Get Approval Status** (`get-approval-status.ff.ts`)
Demonstrates retrieving approval information:
1. Get item approval status and metadata
2. Display all moderation fields including status, comments, and editor

**Approval Integration** (`approval-integration.ff.ts`)
Demonstrates integration with Power Automate Approvals:
1. Get document details from SharePoint
2. Set document to pending approval status
3. Create approval request using Power Automate Approvals connector
4. Wait for approver response
5. Update SharePoint approval status based on response
6. Include approver name and comments in SharePoint
7. Verify final status and return summary

**Get Lists** (`get-lists.ff.ts`)
Demonstrates site inventory and filtering:
1. Get all lists and libraries from site
2. Filter to document libraries only
3. Filter to visible lists only
4. Return summary with counts and details

**Get List Views** (`get-list-views.ff.ts`)
Demonstrates view discovery and analysis:
1. Get all views for a specific list
2. Find the default view
3. Filter to visible views only
4. Return summary with view metadata

**Resolve Person** (`resolve-person.ff.ts`)
Demonstrates user lookup:
1. Accept user email as input
2. Look up user information in SharePoint
3. Return user ID, display name, and login details

**Send HTTP Request** (`send-http-request.ff.ts`)
Demonstrates custom REST API calls:
1. Get site metadata using custom endpoint
2. Get current user information
3. Create list item with custom HTTP request
4. Return combined results

**Advanced Discovery Workflow** (`advanced-workflow.ff.ts`)
Demonstrates comprehensive site analysis:
1. Get site metadata using custom HTTP request
2. Get all lists and libraries
3. Filter to document libraries
4. Resolve user information
5. Loop through each library to get views
6. Compile detailed discovery summary with site, user, and library information

## Running Examples

See [examples/README.md](../README.md) for CLI install/setup. Use `npx flowforger`, `flowforger` (global), or `node packages/cli/dist/index.js` interchangeably.

```bash
# Run a flow locally (auto-compiles DSL → IR)
npx flowforger run examples/sharepoint/create-file.ff.ts --auth
# Or with a manual SharePoint token:
npx flowforger run examples/sharepoint/create-file.ff.ts --sp-token "$SP_TOKEN"

# Compile to Logic Apps JSON
npx flowforger compile examples/sharepoint/create-file.ff.ts --out output.json --config flowforger.config.json

# Validate an example
npx flowforger validate examples/sharepoint/create-file.ff.ts
```

### Getting a SharePoint Token

You need a SharePoint-specific token (not Microsoft Graph):

```bash
# Using Azure CLI
az account get-access-token --resource "https://<tenant>.sharepoint.com" --query accessToken -o tsv
```

See [CLAUDE.md](../../CLAUDE.md#sharepoint-connector-authentication) for detailed authentication setup instructions, or just use `--auth` with `flowforger.config.json` for automatic token acquisition.

## Parameter Reference

### Common Parameters

- **dataset**: SharePoint site URL (e.g., `https://tenant.sharepoint.com/sites/sitename`)
- **table**: List GUID for list operations (e.g., `{12345678-1234-1234-1234-123456789012}`)
- **id**: File unique ID (GUID) for file operations
- **path**: Server-relative path (e.g., `/sites/sitename/Shared Documents/file.txt`)

### Power Automate Format

Parameters can use Power Automate naming convention:
- `dataset` → site URL
- `table` → list GUID
- `id` → file/item ID
- `parameters/path` → folder path (CreateNewFolder only — this operation really does take a `parameters` object)
- `folderPath` / `name` → folder path and file name for `CreateFile` (flat, **not** under `parameters/`)
- `body` → file content or item fields
- `item/*` → list item field values (e.g., `item/Title`)

The connector automatically normalizes these to the internal format.

## Implementation Status

### ✅ Phase 1 Complete - Core File Operations (9 operations)
- CreateFile, GetFileContent, GetFileContentByPath, UpdateFile, DeleteFile
- CopyFile, MoveFile, GetFileMetadata, GetFileMetadataByPath

### ✅ Phase 2 Complete - File Properties & Advanced List Operations (4 operations)
- GetFileProperties, UpdateFileProperties
- GetFilesPropertiesOnly (with advanced filtering)
- GetItemChanges (version history)

### ✅ Phase 3 Complete - Attachment Operations (4 operations)
- AddAttachment
- GetAttachments
- GetAttachmentContent
- DeleteAttachment

### ✅ Phase 4 Complete - Check In/Out & Version Control (3 operations)
- CheckOutFile
- CheckInFile
- DiscardCheckOut

### ✅ Phase 5 Complete - Folder & Library Discovery (7 operations)
- ListFolder
- ListRootFolder
- GetFolderMetadata
- GetFolderMetadataByPath
- CopyFolder
- MoveFolder
- ExtractFolder (unzip)

### ✅ Phase 6 Complete - Sharing & Permissions (3 operations)
- CreateSharingLink
- GrantAccess
- StopSharing

### ✅ Phase 7 Complete - Content Approval (2 operations)
- SetContentApprovalStatus
- GetContentApprovalStatus

### ✅ Phase 8 Complete - Advanced & Specialized (4 operations)
- GetLists / GetAllListsAndLibraries
- GetListViews
- ResolvePerson
- SendHttpRequest / HttpRequest

## Summary

FlowForger now supports **41 SharePoint operations** across 8 completed phases, providing comprehensive coverage of SharePoint automation scenarios. The implementation includes:

- **Core operations**: List items, files, folders
- **Advanced features**: Sharing, permissions, content approval
- **Discovery**: Lists, views, users
- **Extensibility**: Custom HTTP requests for any SharePoint REST API endpoint

All operations support both Power Automate parameter format and direct REST API usage, with automatic normalization and comprehensive error handling.
