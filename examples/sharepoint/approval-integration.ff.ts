@Flow("SharePoint Approval Integration with Power Automate Approvals")
class SharePoint_Approval_Integration_with_Power_Automate_Approvals {
  @ManualTrigger()
  trigger(ctx: FlowContext) {
    return {
      schema: {
      type: "object",
      properties: {
        siteUrl: { type: "string" },
        libraryId: { type: "string" },
        itemId: { type: "string" },
        approverEmail: { type: "string" }
      },
      required: ["siteUrl", "libraryId", "itemId", "approverEmail"]
    },
    };
  }

  @Action()
  async run(ctx: FlowContext) {
    // This example takes its configuration from the trigger payload - the caller
    // supplies the site and item to act on. The alternative is a flow parameter
    // bound to an environment variable, for values fixed per environment.
    // A library with content approval on returns the status with the file's properties
    // ({ModerationStatus}); a newly uploaded document is Pending.
    await ctx.connectors.sharepoint.GetFileItem("GetDocumentDetails", {
      dataset: ctx.triggerBody().siteUrl,
      table: ctx.triggerBody().libraryId,
      id: ctx.triggerBody().itemId,
    });
    // An action that changes a file's status needs the file's current ETag.
    await ctx.connectors.sharepoint.GetFileMetadata("GetDocumentETag", {
      dataset: ctx.triggerBody().siteUrl,
      id: ctx.body('GetDocumentDetails')?.['{Identifier}']
    });
    await ctx.connectorWebhook("StartApprovalRequest", "approvals", "StartAndWaitForAnApproval", {
      approvalType: "Basic",
      WebhookApprovalCreationInput: {
        title: ctx.concat('Approval Required: ', ctx.body('GetDocumentDetails')?.['{FilenameWithExtension}']),
        assignedTo: ctx.triggerBody().approverEmail,
        details: ctx.concat(
          'Please review and approve the document: ', ctx.body('GetDocumentDetails')?.['{FilenameWithExtension}'],
          ' (current status: ', ctx.body('GetDocumentDetails')?.['{ModerationStatus}'],
          ', last modified: ', ctx.body('GetDocumentDetails')?.['Modified'], ')'),
        enableNotifications: true,
        enableReassignment: true
      }
    });
    /** @action CheckApprovalResponse */
    if ((ctx.body('StartApprovalRequest').outcome === 'Approve')) {
      await ctx.connectors.sharepoint.SetApprovalStatus("ApproveInSharePoint", {
        dataset: ctx.triggerBody().siteUrl,
        table: ctx.triggerBody().libraryId,
        id: ctx.triggerBody().itemId,
        approvalAction: "Approve",
        comments: ctx.concat('Approved by ', ctx.body('StartApprovalRequest').responses[0].approver.displayName),
        entityTag: ctx.body('GetDocumentETag')?.['ETag']
      });
    } else {
      await ctx.connectors.sharepoint.SetApprovalStatus("RejectInSharePoint", {
        dataset: ctx.triggerBody().siteUrl,
        table: ctx.triggerBody().libraryId,
        id: ctx.triggerBody().itemId,
        approvalAction: "Reject",
        comments: ctx.concat('Rejected by ', ctx.body('StartApprovalRequest').responses[0].approver.displayName),
        entityTag: ctx.body('GetDocumentETag')?.['ETag']
      });
    }
    await ctx.connectors.sharepoint.GetFileItem("GetFinalStatus", {
      dataset: ctx.triggerBody().siteUrl,
      table: ctx.triggerBody().libraryId,
      id: ctx.triggerBody().itemId,
    });
    await ctx.compose("Summary", {
      approvalCompleted: ctx.utcNow(),
      document: ctx.body('GetDocumentDetails')?.['{FilenameWithExtension}'],
      approver: ctx.body('StartApprovalRequest').responses[0].approver.displayName,
      outcome: ctx.body('StartApprovalRequest').outcome,
      comments: ctx.body('StartApprovalRequest').responses[0].comments,
      finalStatus: ctx.body('GetFinalStatus')?.['{ModerationStatus}'],
      moderationComments: ctx.body('GetFinalStatus')?.['{ModerationComment}']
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