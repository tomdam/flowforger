@Flow("SharePoint Discard Check Out Example")
class SharePoint_Discard_Check_Out_Example {
  @ManualTrigger()
  trigger(ctx: FlowContext) {
    return {
      schema: {
      type: "object",
      properties: {
        filePath: { type: "string", description: "Server-relative file path" }
      }
    },
    };
  }

  @Action()
  async run(ctx: FlowContext) {
    // Configuration for this example - edit to point at your own tenant.
    // In a production flow, prefer a flow parameter bound to an environment
    // variable (ctx.parameters("...")), or values passed in via the trigger payload.
    let siteUrl = "https://contoso.sharepoint.com/sites/MySite";
    // The document library's list GUID. Check out and discard address a file by its
    // library item (table + id), as the cloud operations do.
    let libraryId = "aaaaaaaa-1111-2222-3333-444444444444";

    await ctx.connectors.sharepoint.GetFileMetadataByPath("GetFileMetadata", {
      dataset: ctx.variables("siteUrl"),
      path: ctx.triggerBody()?.['filePath']
    });
    await ctx.connectors.sharepoint.CheckOutFile("CheckOutFile", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.body('GetFileMetadata')?.['ItemId']
    });
    await ctx.compose("SimulateWork", {
      message: "File is checked out, but we decide not to make changes"
    });
    await ctx.connectors.sharepoint.DiscardCheckOut("DiscardCheckOut", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.body('GetFileMetadata')?.['ItemId']
    });
    await ctx.compose("Summary", {
      message: "Check out discarded, file unlocked without changes",
      fileName: ctx.body('GetFileMetadata')?.['Name']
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