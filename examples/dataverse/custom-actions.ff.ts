/**
 * Example: Dataverse — Custom Actions (Bound and Unbound)
 *
 * Invokes Dataverse custom actions: bound (operate on a specific record like
 * CalculatePrice / WinOpportunity) and unbound (custom organization-level actions).
 *
 * actionName is sent verbatim: a bound action needs the
 * `Microsoft.Dynamics.CRM.` namespace prefix, an unbound one must not have it.
 * An action's own parameters go under `item`. Functions such as WhoAmI are not
 * actions: Power Automate refuses to save one under "Perform an unbound action".
 */

@Flow('dv-custom-actions')
class DvCustomActions {
  @ManualTrigger()
  trigger() {}

  @Action()
  async run(ctx: FlowContext) {
    // Configuration - edit to point at records in your own environment.
    // In a production flow, prefer a flow parameter bound to an environment
    // variable (ctx.parameters('...')), or values passed in via the trigger payload.
    let opportunityId = '00000000-0000-0000-0000-000000000001';

    await ctx.connectors.dataverse.PerformBoundAction('CalculatePriceAction', {
      entityName: 'opportunities',
      recordId: ctx.variables('opportunityId'),
      // Bound actions are namespaced; without the prefix the Web API answers 404.
      actionName: 'Microsoft.Dynamics.CRM.CalculatePrice',
      // An action's own parameters go under item (compiled to item/DiscountPercentage)
      item: { DiscountPercentage: 10 },
    });

    await ctx.connectors.dataverse.PerformBoundAction('WinOpportunityAction', {
      entityName: 'opportunities',
      recordId: ctx.variables('opportunityId'),
      actionName: 'Microsoft.Dynamics.CRM.WinOpportunity',
      item: {
        Status: 3,
        OpportunityClose: {
          subject: 'Won the deal',
          actualrevenue: 100000,
          actualend: '2025-12-31',
        },
      },
    });

    await ctx.connectors.dataverse.PerformUnboundAction('CustomGlobalAction', {
      actionName: 'new_CustomGlobalAction',
      item: { InputParam1: 'test value', InputParam2: 42 },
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
