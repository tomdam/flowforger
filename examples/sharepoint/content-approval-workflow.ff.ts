@Flow("SharePoint Content Approval Workflow")
class SharePoint_Content_Approval_Workflow {
  @ManualTrigger()
  trigger(ctx: FlowContext) {
    return {
      schema: {
      type: "object",
      properties: {
        siteUrl: { type: "string", description: "SharePoint site URL" },
        libraryId: {
          type: "string",
          description: "Document library ID (with content approval enabled)"
        },
        itemId: { type: "string", description: "Item ID to approve/reject" },
        action: {
          type: "string",
          description: "Approval action: Approved or Rejected"
        },
        comments: { type: "string", description: "Approval comments" }
      },
      required: ["siteUrl", "libraryId", "itemId", "action"]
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
    /** @action InitializeItemId */
    let itemId: number = ctx.triggerBody().itemId;
    // A library with content approval on returns the status with the file's properties:
    // {ModerationStatus} (Pending, Approved, Denied) and {ModerationComment}.
    await ctx.connectors.sharepoint.GetFileItem("GetCurrentApprovalStatus", {
      dataset: ctx.variables('siteUrl'),
      table: ctx.variables('libraryId'),
      id: ctx.variables('itemId'),
    });
    // An action that changes a file's status needs the file's current ETag.
    await ctx.connectors.sharepoint.GetFileMetadata("GetCurrentETag", {
      dataset: ctx.variables('siteUrl'),
      id: ctx.body('GetCurrentApprovalStatus')?.['{Identifier}']
    });
    await ctx.compose("LogCurrentStatus", {
      message: "Current approval status retrieved",
      itemId: ctx.body('GetCurrentApprovalStatus')?.['ID'],
      name: ctx.body('GetCurrentApprovalStatus')?.['{FilenameWithExtension}'],
      currentStatus: ctx.body('GetCurrentApprovalStatus')?.['{ModerationStatus}'],
      moderationComments: ctx.body('GetCurrentApprovalStatus')?.['{ModerationComment}']
    });
    // A Pending item can be approved or rejected. Any other pair of status and action is
    // refused by the connector (or does nothing, when the status is already the wanted one).
    /** @action CheckActionType */
    if ((ctx.triggerBody().action === 'Approved')) {
      await ctx.connectors.sharepoint.SetApprovalStatus("ApproveItem", {
        dataset: ctx.variables('siteUrl'),
        table: ctx.variables('libraryId'),
        id: ctx.variables('itemId'),
        approvalAction: "Approve",
        comments: (ctx.triggerBody().comments ?? 'Approved via automated workflow'),
        entityTag: ctx.body('GetCurrentETag')?.['ETag']
      });
      await ctx.compose("ApprovalSuccess", {
        status: "Approved",
        message: "Item has been approved successfully",
        itemId: ctx.variables('itemId'),
        comments: ctx.triggerBody().comments
      });
    } else {
      await ctx.connectors.sharepoint.SetApprovalStatus("RejectItem", {
        dataset: ctx.variables('siteUrl'),
        table: ctx.variables('libraryId'),
        id: ctx.variables('itemId'),
        approvalAction: "Reject",
        comments: (ctx.triggerBody().comments ?? 'Rejected via automated workflow'),
        entityTag: ctx.body('GetCurrentETag')?.['ETag']
      });
      await ctx.compose("RejectionSuccess", {
        status: "Rejected",
        message: "Item has been rejected",
        itemId: ctx.variables('itemId'),
        comments: ctx.triggerBody().comments
      });
    }
    await ctx.connectors.sharepoint.GetFileItem("VerifyFinalStatus", {
      dataset: ctx.variables('siteUrl'),
      table: ctx.variables('libraryId'),
      id: ctx.variables('itemId'),
    });
    await ctx.compose("WorkflowSummary", {
      workflowCompleted: ctx.utcNow(),
      itemId: ctx.variables('itemId'),
      finalStatus: ctx.body('VerifyFinalStatus')?.['{ModerationStatus}'],
      previousStatus: ctx.body('GetCurrentApprovalStatus')?.['{ModerationStatus}'],
      actionTaken: ctx.triggerBody().action,
      comments: ctx.body('VerifyFinalStatus')?.['{ModerationComment}']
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