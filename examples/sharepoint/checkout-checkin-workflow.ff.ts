@Flow("SharePoint Check Out/Check In Workflow")
class SharePoint_Check_Out_Check_In_Workflow {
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
    // The document library's list GUID. Check out, check in and discard address a file by
    // its library item (table + id), as the cloud operations do.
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
    await ctx.compose("FileCheckedOut", {
      message: "File is now locked for editing",
      itemId: ctx.body('GetFileMetadata')?.['ItemId'],
      fileName: ctx.body('GetFileMetadata')?.['Name']
    });
    await ctx.connectors.sharepoint.UpdateFile("UpdateFileContent", {
      dataset: ctx.variables("siteUrl"),
      id: ctx.body('GetFileMetadata')?.['Id'],
      body: "Updated content while file is checked out"
    });
    await ctx.connectors.sharepoint.CheckInFile("CheckInFile", {
      dataset: ctx.variables("siteUrl"),
      table: ctx.variables("libraryId"),
      id: ctx.body('GetFileMetadata')?.['ItemId'],
      'parameter/comment': "Updated via FlowForger automation",
      'parameter/checkinType': 1 // 0 = minor version, 1 = major version, 2 = overwrite
    });
    await ctx.compose("Summary", {
      message: "File successfully updated and checked in",
      fileName: ctx.body('GetFileMetadata')?.['Name'],
      checkInComment: "Updated via FlowForger automation"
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