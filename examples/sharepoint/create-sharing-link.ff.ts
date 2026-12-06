@Flow("SharePoint Create Sharing Link")
class SharePoint_Create_Sharing_Link {
  @ManualTrigger()
  trigger(ctx: FlowContext) {
    return {
    };
  }

  @Action()
  async run(ctx: FlowContext) {
    // Configuration for this example - edit to point at your own tenant.
    // In a production flow, prefer a flow parameter bound to an environment
    // variable (ctx.parameters("...")), or values passed in via the trigger payload.
    let siteUrl = "https://contoso.sharepoint.com/sites/MySite";
    // Sharing and approval operations address a file or folder by its library item:
    // the library's list GUID (table) and the item's ID in it (id).
    let libraryId = "aaaaaaaa-1111-2222-3333-444444444444";
    let itemId = 12;

    await ctx.connectors.sharepoint.CreateSharingLink("CreateViewLinkForOrganization", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.variables("itemId"),
      'permission/type': "view",
      'permission/scope': "organization"
    });
    // Asking for the same kind of link again returns the existing one (200 instead of 201).
    await ctx.connectors.sharepoint.CreateSharingLink("CreateEditLinkForOrganization", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.variables("itemId"),
      'permission/type': "edit",
      'permission/scope': "organization"
    });
    // "anonymous" (anyone with the link) only works when the tenant allows it.
    // Only an anonymous link can expire.
    await ctx.connectors.sharepoint.CreateSharingLink("CreateExpiringAnonymousLink", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.variables("itemId"),
      'permission/type': "view",
      'permission/scope': "anonymous",
      'permission/expirationDateTime': "2030-12-31"
    });
    await ctx.compose("Links", {
      view: ctx.body('CreateViewLinkForOrganization')?.['link']?.['webUrl'],
      edit: ctx.body('CreateEditLinkForOrganization')?.['link']?.['webUrl'],
      anonymous: ctx.body('CreateExpiringAnonymousLink')?.['link']?.['webUrl']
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