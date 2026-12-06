@Flow("SharePoint Get Approval Status")
class SharePoint_Get_Approval_Status {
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

    // There is no "get approval status" operation: an item of a list or library with content
    // approval on carries {ModerationStatus} (Pending, Approved, Denied, Draft, Scheduled)
    // and, once an approver left one, {ModerationComment}.
    await ctx.connectors.sharepoint.GetFileItem("GetItemApprovalStatus", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.variables("itemId"),
    });
    await ctx.compose("DisplayApprovalInfo", {
      itemId: ctx.body('GetItemApprovalStatus')?.['ID'],
      name: ctx.body('GetItemApprovalStatus')?.['{FilenameWithExtension}'],
      approvalStatus: ctx.body('GetItemApprovalStatus')?.['{ModerationStatus}'],
      comment: ctx.body('GetItemApprovalStatus')?.['{ModerationComment}'],
      modified: ctx.body('GetItemApprovalStatus')?.['Modified']
    });
    /** @action CheckIfPending */
    if (ctx.body('GetItemApprovalStatus')?.['{ModerationStatus}'] === 'Pending') {
      await ctx.compose("PendingNotice", {
        message: "This document is waiting for approval",
        name: ctx.body('GetItemApprovalStatus')?.['{FilenameWithExtension}']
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