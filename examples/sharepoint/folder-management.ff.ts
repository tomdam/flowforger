@Flow("SharePoint Folder Management Workflow")
class SharePoint_Folder_Management_Workflow {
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
    let projectsFolderPath = "/Shared Documents/Projects";
    let archiveFolderPath = "/Shared Documents/Archive";

    // The cloud's "List root folder" takes the site only and lists its root.
    await ctx.connectors.sharepoint.ListRootFolder("ListRootFolderContents", {
      dataset: ctx.variables("siteUrl")
    });
    await ctx.connectors.sharepoint.GetFolderMetadataByPath("GetFolderMetadataByPath", {
      dataset: ctx.variables("siteUrl"),
      path: ctx.variables("projectsFolderPath")
    });
    // A folder is addressed by its identifier: the metadata's Id
    await ctx.connectors.sharepoint.ListFolder("ListProjectsFolder", {
      dataset: ctx.variables("siteUrl"),
      id: ctx.body('GetFolderMetadataByPath')?.['Id']
    });
    await ctx.connectors.sharepoint.CopyFolderAsync("CopyFolderToArchive", {
      dataset: ctx.variables("siteUrl"),
      'parameters/sourceFolderId': ctx.body('GetFolderMetadataByPath')?.['Id'],
      'parameters/destinationDataset': ctx.variables("siteUrl"),
      'parameters/destinationFolderPath': ctx.variables("archiveFolderPath"),
      'parameters/nameConflictBehavior': 2 // 0 = fail, 1 = replace, 2 = rename
    });
    await ctx.compose("Summary", {
      message: "Folder management completed",
      rootEntryCount: ctx.length(ctx.body('ListRootFolderContents')),
      projectsEntryCount: ctx.length(ctx.body('ListProjectsFolder')),
      archived: true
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