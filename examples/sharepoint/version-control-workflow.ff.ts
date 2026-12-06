@Flow("SharePoint Version Control Workflow")
class SharePoint_Version_Control_Workflow {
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
    let libraryId = "aaaaaaaa-1111-2222-3333-444444444444";

    await ctx.connectors.sharepoint.GetFilesPropertiesOnly("GetFilesNeedingUpdate", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      $filter: "FSObjType eq 0 and FileLeafRef eq 'report.docx'",
      $top: 1
    });
    // The library item id addresses the file for check out / check in / discard (table + id);
    // the file identifier addresses its content for UpdateFile.
    let itemId: number = ctx.first(ctx.body('GetFilesNeedingUpdate')?.['value'])?.['ID'];
    let fileIdentifier: string = ctx.first(ctx.body('GetFilesNeedingUpdate')?.['value'])?.['{Identifier}'];
    /** @action CheckIfFileFound */
    if (ctx.length(ctx.body('GetFilesNeedingUpdate')?.['value']) > 0) {
      await ctx.connectors.sharepoint.CheckOutFile("CheckOutForEditing", {
        dataset: ctx.variables("siteUrl"),
        table: ctx.variables("libraryId"),
        id: ctx.variables('itemId')
      });
      /** @action TryUpdateFile @type scope */
      {
        await ctx.connectors.sharepoint.UpdateFile("UpdateFileContent", {
          dataset: ctx.variables("siteUrl"),
          id: ctx.variables('fileIdentifier'),
          body: "Updated report content with new data"
        });
        await ctx.connectors.sharepoint.CheckInFile("CheckInWithMajorVersion", {
          dataset: ctx.variables("siteUrl"),
          table: ctx.variables("libraryId"),
          id: ctx.variables('itemId'),
          'parameter/comment': "Automated update - major version",
          'parameter/checkinType': 1
        });
      }
      /** @action HandleFailure @type scope @runAfter TryUpdateFile: Failed */
      {
        await ctx.connectors.sharepoint.DiscardCheckOut("DiscardChangesOnError", {
          dataset: ctx.variables("siteUrl"),
          table: ctx.variables("libraryId"),
          id: ctx.variables('itemId')
        });
      }
      /** @runAfter HandleFailure: Succeeded, Skipped */
      await ctx.connectors.sharepoint.GetItemChanges("GetVersionHistory", {
        dataset: ctx.variables("siteUrl"),
        table: ctx.variables("libraryId"),
        id: ctx.variables('itemId'),
        // Required by the cloud operation: changes since this date (or version label)
        since: ctx.addDays(ctx.utcNow(), -30)
      });
    }
    await ctx.compose("Summary", {
      message: "Version control workflow completed",
      fileFound: ctx.length(ctx.body('GetFilesNeedingUpdate')?.['value']) > 0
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