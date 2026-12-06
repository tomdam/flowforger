@Flow("SharePoint Resolve Person")
class SharePoint_Resolve_Person {
  @ManualTrigger()
  trigger(ctx: FlowContext) {
    return {
      schema: {
      type: "object",
      properties: {
        email: { type: "string", description: "User email address" }
      },
      required: ["email"]
    },
    };
  }

  @Action()
  async run(ctx: FlowContext) {
    // Configuration for this example - edit to point at your own tenant.
    // In a production flow, prefer a flow parameter bound to an environment
    // variable (ctx.parameters("...")), or values passed in via the trigger payload.
    let siteUrl = "https://contoso.sharepoint.com/sites/MySite";
    // "Resolve person" finds the one user a person column would accept: it takes the list
    // and the column (internal name or id) the value is meant for.
    let listId = "bbbbbbbb-1111-2222-3333-444444444444";

    // searchValue is an email, a full name (or its beginning), or a claims string. The action
    // fails unless exactly one user matches.
    await ctx.connectors.sharepoint.SearchForUser("LookUpUserByEmail", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("listId"),
      entityId: "AssignedTo",
      searchValue: ctx.triggerBody().email
    });
    await ctx.compose("UserInformation", {
      claims: ctx.body('LookUpUserByEmail')?.['Claims'],
      displayName: ctx.body('LookUpUserByEmail')?.['DisplayName'],
      email: ctx.body('LookUpUserByEmail')?.['Email'],
      picture: ctx.body('LookUpUserByEmail')?.['Picture']
    });
    // The result is what a person column takes: write its Claims.
    await ctx.connectors.sharepoint.PostItem("AssignTask", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("listId"),
      'item/Title': "Review the report",
      'item/AssignedTo/Claims': ctx.body('LookUpUserByEmail')?.['Claims']
    });
  }

  constructor(ctx: FlowContext) {
    ctx.flow.metadata = {
      "$schema": "https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#",
      contentVersion: "1.0.0.0",
      schemaVersion: "1.0.0.0",
    };
    ctx.flow.connectionReferences = {
      shared_sharepointonline: {
        apiId: '/providers/Microsoft.PowerApps/apis/shared_sharepointonline',
      },
    };
    ctx.flow.parameters = {
      "$connections": { defaultValue: {}, type: "Object" },
      "$authentication": { defaultValue: {}, type: "SecureObject" },
    };
  }
}