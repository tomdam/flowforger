@Flow("SharePoint Sharing Workflow")
class SharePoint_Sharing_Workflow {
  @ManualTrigger()
  trigger(ctx: FlowContext) {
    return {
      schema: {
      type: "object",
      properties: {
        siteUrl: { type: "string", description: "SharePoint site URL" },
        libraryId: { type: "string", description: "Document library ID" },
        fileName: { type: "string", description: "Document name" },
        recipients: {
          type: "string",
          description: "Email addresses (semicolon separated)"
        }
      },
      required: ["siteUrl", "libraryId", "fileName", "recipients"]
    },
    };
  }

  @Action()
  async run(ctx: FlowContext) {
    // This example takes its configuration from the trigger payload - the caller
    // supplies the site and item to act on. The alternative is a flow parameter
    // bound to an environment variable, for values fixed per environment.
    let siteUrl: string = ctx.triggerBody().siteUrl;
    /** @action InitializeLibraryId */
    let libraryId: string = ctx.triggerBody().libraryId;
    await ctx.connectors.sharepoint.CreateFile("CreateDocument", {
      dataset: ctx.variables('siteUrl'),
      folderPath: "/Shared Documents",
      name: ctx.triggerBody().fileName,
      body: "This is a confidential document that needs to be shared securely."
    });
    // Sharing addresses the file by its library item: the library (table) and the item's ID.
    /** @action StoreItemId */
    let itemId: number = ctx.body('CreateDocument')?.['ItemId'];
    await ctx.connectors.sharepoint.CreateSharingLink("CreateSecureSharingLink", {
      dataset: ctx.variables('siteUrl'),
      table: ctx.variables('libraryId'),
      id: ctx.variables('itemId'),
      'permission/type': "view",
      'permission/scope': "organization"
    });
    // role:1073741827 = can edit (role:1073741826 = can view)
    await ctx.connectors.sharepoint.GrantAccess("GrantEditAccessToRecipients", {
      dataset: ctx.variables('siteUrl'),
      table: ctx.variables('libraryId'),
      id: ctx.variables('itemId'),
      'parameter/recipients': ctx.triggerBody().recipients,
      'parameter/roleValue': "role:1073741827",
      'parameter/emailBody': "A new document has been created and shared with you. You have edit permissions for 7 days.",
      'parameter/sendEmail': true
    });
    await ctx.delay("WaitForDocumentReview", 7, "Day");
    // Deletes the item's sharing links and removes everyone with direct access except the owners.
    await ctx.connectors.sharepoint.UnshareItem("RemoveSharingAfterExpiration", {
      dataset: ctx.variables('siteUrl'),
      table: ctx.variables('libraryId'),
      id: ctx.variables('itemId')
    });
    await ctx.compose("Summary", {
      message: "Document sharing workflow completed",
      itemId: ctx.variables('itemId'),
      fileName: ctx.triggerBody().fileName,
      sharingLink: ctx.body('CreateSecureSharingLink')?.['link']?.['webUrl'],
      sharedWith: ctx.triggerBody().recipients,
      sharingRemoved: ctx.utcNow()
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