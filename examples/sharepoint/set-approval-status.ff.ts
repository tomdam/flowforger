@Flow("SharePoint Set Approval Status")
class SharePoint_Set_Approval_Status {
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

    // A library with content approval on returns the status with the file's properties.
    await ctx.connectors.sharepoint.GetFileItem("GetDocument", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.variables("itemId"),
    });
    // An action that changes a file's status needs the file's current ETag.
    await ctx.connectors.sharepoint.GetFileMetadata("GetDocumentMetadata", {
      dataset: ctx.variables("siteUrl"),
      id: ctx.body('GetDocument')?.['{Identifier}']
    });
    // approvalAction is Approve, Reject or Submit. What is allowed depends on the current
    // status: a Pending item can be approved or rejected, a rejected (Denied) one can be
    // submitted again, and an action that would not change the status does nothing.
    /** @action CheckIfPending */
    if (ctx.body('GetDocument')?.['{ModerationStatus}'] === 'Pending') {
      await ctx.connectors.sharepoint.SetApprovalStatus("ApproveDocument", {
        dataset: ctx.variables("siteUrl"),
        table: ctx.variables("libraryId"),
        id: ctx.variables("itemId"),
        approvalAction: "Approve",
        comments: "Document meets all quality standards and is approved for publication",
        entityTag: ctx.body('GetDocumentMetadata')?.['ETag']
      });
    } else {
      await ctx.compose("NothingToApprove", {
        message: "The document is not waiting for approval",
        status: ctx.body('GetDocument')?.['{ModerationStatus}']
      });
    }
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