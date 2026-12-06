/**
 * Example: Dataverse — Dataverse Search (GetRelevantRows)
 *
 * Three search variants: across all tables, scoped to a single table, and
 * scoped with filter + ordering.
 *
 * The request goes under SearchRequest (compiled to SearchRequest/search, ...), as the
 * cloud operation defines it. The result is the Dataverse search API's own answer; it
 * has not been compared with the cloud connector's output.
 */

@Flow('dv-search')
class DvSearch {
  @ManualTrigger()
  trigger() {}

  @Action()
  async run(ctx: FlowContext) {
    await ctx.connectors.dataverse.GetRelevantRows('SearchAllTables', {
      SearchRequest: { search: 'Contoso', top: 50 },
    });

    await ctx.connectors.dataverse.GetRelevantRows('SearchAccountsOnly', {
      SearchRequest: { search: 'manufacturing', entities: ['account'], top: 10 },
    });

    await ctx.connectors.dataverse.GetRelevantRows('SearchWithFilter', {
      SearchRequest: {
        search: 'john doe',
        entities: ['contact', 'lead'],
        filter: 'statecode eq 0',
        top: 25,
        orderby: ['createdon desc'],
      },
    });
  }

  constructor(ctx: FlowContext) {
    ctx.flow.metadata = {
      $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
      contentVersion: '1.0.0.0',
      schemaVersion: '1.0.0.0',
    };
    ctx.flow.connectionReferences = {
      shared_commondataserviceforapps: { apiId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps' },
    };
    ctx.flow.parameters = {
      $connections: { defaultValue: {}, type: 'Object' },
      $authentication: { defaultValue: {}, type: 'SecureObject' },
    };
  }
}
