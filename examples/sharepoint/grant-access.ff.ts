@Flow("SharePoint Grant Access")
class SharePoint_Grant_Access {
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
    let recipientEmail = "user@contoso.com";

    // The role is a SharePoint role id: role:1073741826 = can view, role:1073741827 = can edit.
    await ctx.connectors.sharepoint.GrantAccess("GrantViewAccessToUser", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.variables("itemId"),
      'parameter/recipients': ctx.variables("recipientEmail"),
      'parameter/roleValue': "role:1073741826",
      'parameter/emailBody': "I've shared this document with you. Please review at your earliest convenience.",
      'parameter/sendEmail': true
    });
    // Several recipients are separated by semicolons.
    await ctx.connectors.sharepoint.GrantAccess("GrantEditAccessToMultipleUsers", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.variables("itemId"),
      'parameter/recipients': "user1@contoso.com;user2@contoso.com;user3@contoso.com",
      'parameter/roleValue': "role:1073741827",
      'parameter/sendEmail': true
    });
    // Without a notification mail
    await ctx.connectors.sharepoint.GrantAccess("GrantEditAccessQuietly", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.variables("itemId"),
      'parameter/recipients': "admin@contoso.com",
      'parameter/roleValue': "role:1073741827",
      'parameter/sendEmail': false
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