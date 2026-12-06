# Dataverse Examples

One flow per Dataverse connector operation area, all using `ctx.connectors.dataverse`.

## Configuring the examples

Each example declares its tenant-specific values in a configuration block at the top
of `run()` — edit those and the flow is ready to run. See
[Configuring the examples](../README.md#configuring-the-examples) for what each value
means, where to find it, and which mechanism to use in a production flow.

## Files

| File | Demonstrates |
|---|---|
| [list-rows.ff.ts](list-rows.ff.ts) | `ListRows` with column selection |
| [create-row.ff.ts](create-row.ff.ts) | `CreateRecord` with `item/<column>` field values |
| [update-row.ff.ts](update-row.ff.ts) | `UpdateOnlyRecord` (PATCH semantics — only specified fields change) |
| [delete-row.ff.ts](delete-row.ff.ts) | `DeleteRecord` by GUID |
| [search.ff.ts](search.ff.ts) | `GetRelevantRows` (Dataverse search): global, table-scoped, filtered. The request goes under `SearchRequest` |
| [relationships.ff.ts](relationships.ff.ts) | `UpsertRecord` + `AssociateEntities`/disassociate: `associationEntityRelationship` plus the related row's URL (`item/@odata.id`, `$id`) |
| [batch-operations.ff.ts](batch-operations.ff.ts) | `ExecuteChangeset` — multiple operations as one atomic changeset. **Runs locally only**: the `requests` list is the local connector's form. In the cloud a changeset is a block (an action of type `Changeset` holding the Dataverse actions), which FlowForger does not have yet, so Power Automate refuses this flow on save |
| [custom-actions.ff.ts](custom-actions.ff.ts) | `PerformBoundAction` / unbound custom actions, with the action's parameters under `item` |
| [file-operations.ff.ts](file-operations.ff.ts) | `GetEntityFileImageFieldContent` / `UpdateEntityFileImageFieldContent`: `fileImageFieldName`, `item` (the content) and `x-ms-file-name` |

All examples use the standard `accounts`/`contacts` tables and placeholder record IDs — point them at your own environment and IDs to run them for real.

## Running

See [examples/README.md](../README.md) for CLI install/setup. Dataverse flows need credentials:

```bash
# With automatic token acquisition (MSAL device-code login, cached afterwards)
npx flowforger run examples/dataverse/list-rows.ff.ts --auth

# Or with an explicit token
npx flowforger run examples/dataverse/list-rows.ff.ts \
  --dv-url https://your-org.crm.dynamics.com --dv-token <AAD_TOKEN>

# Compile any of them to Logic Apps JSON without credentials
npx flowforger compile examples/dataverse/create-row.ff.ts --out clientdata.json
```
