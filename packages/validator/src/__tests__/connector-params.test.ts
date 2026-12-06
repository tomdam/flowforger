import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { validateFlowIR, validateLogicApps, type ValidationIssue } from '../index.js';
import type { FlowIR } from '@flowforger/ir';

// CONNECTOR_PARAM_UNDEFINED: a connector parameter the cloud operation does not define. Power
// Automate refuses such a flow on save (WorkflowOperationParametersExtraParameter). Checked only
// for operations with a known parameter list (@flowforger/connectors-shared, cloud-operations.ts).
// The cloud's verdicts for the same shapes: conformance/save-rules/connector-params.mjs.

const SITE = 'https://contoso.sharepoint.com/sites/Team';
const LIST = '11111111-2222-3333-4444-555555555555';
const manualTrigger = { id: 'trg_1', type: 'trigger', name: 'manual', kind: 'manual', inputs: {} };

function irFlow(...connectors: Array<{ name: string; connector: string; operation: string; params: Record<string, unknown> }>): FlowIR {
  return {
    name: 'TestFlow',
    nodes: [manualTrigger, ...connectors.map((c, i) => ({ id: `con_${i}`, type: 'connector', ...c }))],
  } as unknown as FlowIR;
}

const SHAREPOINT_API = '/providers/Microsoft.PowerApps/apis/shared_sharepointonline';
function laFlow(actions: Record<string, { apiId?: string; operationId: string; parameters: Record<string, unknown> }>) {
  return {
    properties: {
      connectionReferences: { shared_sharepointonline: { connection: { connectionReferenceLogicalName: 'x' }, api: { name: 'shared_sharepointonline' } } },
      definition: {
        $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
        contentVersion: '1.0.0.0',
        parameters: { $connections: { type: 'Object', defaultValue: {} }, $authentication: { type: 'SecureObject', defaultValue: {} } },
        triggers: { manual: { type: 'Request', kind: 'Button', inputs: { schema: { type: 'object', properties: {}, required: [] } } } },
        actions: Object.fromEntries(
          Object.entries(actions).map(([name, a]) => [
            name,
            {
              type: 'OpenApiConnection',
              inputs: {
                host: { connectionName: 'shared_sharepointonline', operationId: a.operationId, apiId: a.apiId ?? SHAREPOINT_API },
                parameters: a.parameters,
                authentication: "@parameters('$authentication')",
              },
              runAfter: {},
            },
          ]),
        ),
      },
    },
  };
}

const undefinedParams = (r: { issues: ValidationIssue[] }) => r.issues.filter((i) => i.code === 'CONNECTOR_PARAM_UNDEFINED');
const errors = (r: { issues: ValidationIssue[] }) => r.issues.filter((i) => i.level === 'error');

describe('CONNECTOR_PARAM_UNDEFINED in validateFlowIR', () => {
  it('$select on SharePoint GetItems fails', () => {
    const r = validateFlowIR(irFlow({
      name: 'Get_tasks', connector: 'sharepoint', operation: 'GetItems',
      params: { dataset: SITE, table: LIST, $filter: "Status eq 'Open'", $select: 'Title,Status' },
    }));
    assert.equal(r.ok, false);
    const e = undefinedParams(r);
    assert.equal(e.length, 1);
    assert.equal(e[0].level, 'error');
    assert.equal(e[0].path, 'nodes.Get_tasks');
    assert.match(e[0].message, /^Action 'Get_tasks': SharePoint GetItems \("Get items"\) does not define the parameter '\$select'\./);
    assert.match(e[0].message, /does not contain a definition for parameter '\$select'/);
    assert.match(e[0].message, /The operation defines: dataset, table, \$filter, \$orderby, \$top, folderPath, viewScopeOption, view\./);
    assert.match(e[0].message, /pass `view`.*HttpRequest/);
  });

  it('GetItems with only parameters the cloud defines passes', () => {
    const r = validateFlowIR(irFlow({
      name: 'Get_tasks', connector: 'sharepoint', operation: 'GetItems',
      params: { dataset: SITE, table: LIST, $filter: "Status eq 'Open'", $orderby: 'Created desc', $top: 50, folderPath: '/Lists/Tasks/2026', viewScopeOption: 'Default', view: LIST },
    }));
    assert.deepEqual(undefinedParams(r), []);
    assert.deepEqual(errors(r), []);
    assert.equal(r.ok, true);
  });

  it('the local names the emitter renames to a defined parameter pass', () => {
    const r = validateFlowIR(irFlow(
      { name: 'A', connector: 'sharepoint', operation: 'GetItems', params: { siteUrl: SITE, listId: LIST, filter: 'ID gt 1', orderby: 'ID', top: 5 } },
      { name: 'B', connector: 'sharepoint', operation: 'GetFilesPropertiesOnly', params: { siteId: SITE, listId: LIST, folderPath: '/Shared Documents/A' } },
    ));
    assert.deepEqual(errors(r), []);
  });

  it('an operation with no parameter list is not flagged, whatever it passes', () => {
    const r = validateFlowIR(irFlow(
      // SharePoint operations outside the catalog
      { name: 'Get_one', connector: 'sharepoint', operation: 'GetItem', params: { dataset: SITE, table: LIST, id: 1, $select: 'Title', anything: true } },
      { name: 'Http', connector: 'sharepoint', operation: 'HttpRequest', params: { dataset: SITE, 'parameters/method': 'GET', 'parameters/uri': '_api/web/lists?$select=Title' } },
      // Other connectors: $select is a real parameter of these
      { name: 'Get_row', connector: 'dataverse', operation: 'GetItem', params: { entityName: 'accounts', recordId: 'x', $select: 'name', $expand: 'primarycontactid', $skip: 1 } },
      // Dataverse ListRecords is listed by what the cloud refused: $select and $expand are real, and a name nothing is known about is left alone
      { name: 'List_rows', connector: 'dataverse', operation: 'ListRecords', params: { entityName: 'accounts', $select: 'name', $expand: 'primarycontactid', $skiptoken: 't', prefer: 'x' } },
      { name: 'Profile', connector: 'office365users', operation: 'UserProfile_V2', params: { id: 'a@b.c', $select: 'displayName' } },
      // The same operationId on another connector (Excel "List rows present in a table")
      { name: 'Rows', connector: 'excelonline', operation: 'GetItems', params: { source: 'me', drive: 'd', file: 'f', table: 't', $select: 'A', $skip: 5 } },
      { name: 'Custom', connector: 'customthing', operation: 'DoIt', params: { $select: 1 } },
    ));
    assert.deepEqual(undefinedParams(r), []);
  });

  it('$skip, $expand and their local spellings are reported, on GetItems and on GetFileItems', () => {
    const r = validateFlowIR(irFlow(
      { name: 'A', connector: 'sharepoint', operation: 'GetItems', params: { dataset: SITE, table: LIST, $skip: 10, $expand: 'Author' } },
      { name: 'B', connector: 'sharepoint', operation: 'GetFilesPropertiesOnly', params: { dataset: SITE, table: LIST, select: 'Title', skip: 10, expand: 'File' } },
      { name: 'C', connector: 'sharepoint', operation: 'GetFileItems', params: { dataset: SITE, table: LIST, $select: 'Title' } },
    ));
    const e = undefinedParams(r);
    assert.deepEqual(e.map((i) => i.path), ['nodes.A', 'nodes.A', 'nodes.B', 'nodes.B', 'nodes.B', 'nodes.C']);
    assert.match(e[2].message, /SharePoint GetFileItems \("Get files \(properties only\)"\) does not define the parameter 'select' \(parameter '\$select' in the cloud\)/);
  });

  it('Dataverse ListRecords: $skip, $apply, $count and the un-prefixed spellings are reported', () => {
    const r = validateFlowIR(irFlow(
      { name: 'A', connector: 'dataverse', operation: 'ListRecords', params: { entityName: 'accounts', $select: 'name', $skip: 10, $apply: 'aggregate($count as n)', $count: true } },
      { name: 'B', connector: 'dataverse', operation: 'ListRows', params: { entityName: 'accounts', select: 'name', top: 5 } },
    ));
    const e = undefinedParams(r);
    assert.deepEqual(e.map((i) => `${i.path} ${/does not define the parameter '([^']+)'/.exec(i.message)![1]}`), ['nodes.A $skip', 'nodes.A $apply', 'nodes.A $count', 'nodes.B select', 'nodes.B top']);
    assert.match(e[1].message, /Dataverse ListRecords \("List rows"\).*The operation defines, among others:.*Aggregate and group with `fetchXml`/);
    assert.match(e[3].message, /The cloud parameter is `\$select`/);
  });

  it('Outlook SendEmailV2: isHtml is reported, the deprecated SendEmail is left alone', () => {
    const r = validateFlowIR(irFlow(
      { name: 'A', connector: 'office365', operation: 'SendEmailV2', params: { to: 'a@b.c', subject: 's', body: '<p>b</p>', isHtml: true } },
      { name: 'B', connector: 'office365', operation: 'SendEmailV2', params: { 'emailMessage/To': 'a@b.c', 'emailMessage/Subject': 's', 'emailMessage/Body': 'b', 'emailMessage/IsHtml': false } },
      { name: 'C', connector: 'office365', operation: 'SendEmail', params: { to: 'a@b.c', subject: 's', body: 'b', isHtml: true } },
      { name: 'D', connector: 'office365', operation: 'SendEmailV2', params: { to: 'a@b.c', subject: 's', body: 'b', importance: 'High', cc: 'c@d.e' } },
    ));
    const e = undefinedParams(r);
    assert.deepEqual(e.map((i) => i.path), ['nodes.A', 'nodes.B']);
    assert.match(e[0].message, /does not define the parameter 'isHtml' \(parameter 'emailMessage\/IsHtml' in the cloud\).*does not contain a definition for parameter 'emailMessage\/IsHtml'.*always send the body as HTML/);
  });

  it('names are compared without regard to case, as the cloud compares them', () => {
    const r = validateFlowIR(irFlow(
      { name: 'A', connector: 'sharepoint', operation: 'GetItems', params: { dataset: SITE, table: LIST, $Top: 5, $FILTER: 'ID gt 0' } },
      { name: 'B', connector: 'dataverse', operation: 'ListRecords', params: { entityName: 'accounts', fetchxml: '<fetch/>' } },
    ));
    assert.deepEqual(undefinedParams(r), []);
  });

  it('a nested parameters object is reported as the parameter the cloud names: parameters', () => {
    // ctx.connectors.sharepoint.GetItems('X', { dataset, table, parameters: { folderPath } }) compiles to this
    const r = validateFlowIR(irFlow({
      name: 'X', connector: 'sharepoint', operation: 'GetItems',
      params: { dataset: SITE, table: LIST, 'parameters/folderPath': '/Lists/Tasks/2026' },
    }));
    const e = undefinedParams(r);
    assert.equal(e.length, 1);
    assert.match(e[0].message, /does not define the parameter 'parameters\/folderPath' \(parameter 'parameters' in the cloud\)/);
    assert.match(e[0].message, /Pass the parameters flat/);
  });

  it('includeNestedItems is reported with the cloud parameter to use', () => {
    const r = validateFlowIR(irFlow({
      name: 'Files', connector: 'sharepoint', operation: 'GetFilesPropertiesOnly',
      params: { dataset: SITE, table: LIST, folderPath: '/Shared Documents/A', includeNestedItems: false },
    }));
    const e = undefinedParams(r);
    assert.equal(e.length, 1);
    assert.match(e[0].message, /The cloud parameter is `viewScopeOption`/);
  });

  it('the check reaches actions nested in blocks', () => {
    const ir = irFlow();
    (ir.nodes as any[]).push({
      id: 'scp_1', type: 'scope', name: 'Try',
      actions: [{ id: 'con_9', type: 'connector', name: 'Inner', connector: 'sharepoint', operation: 'GetItems', params: { dataset: SITE, table: LIST, $select: 'Title' } }],
    });
    assert.equal(undefinedParams(validateFlowIR(ir)).length, 1);
  });
});

describe('CONNECTOR_PARAM_UNDEFINED in validateLogicApps', () => {
  it('$select on SharePoint GetItems fails', () => {
    const r = validateLogicApps(laFlow({ Get_tasks: { operationId: 'GetItems', parameters: { dataset: SITE, table: LIST, $select: 'Title' } } }));
    assert.equal(r.ok, false);
    const e = undefinedParams(r);
    assert.equal(e.length, 1);
    assert.equal(e[0].path, 'definition.actions.Get_tasks');
    assert.match(e[0].message, /does not define the parameter '\$select'\./);
  });

  it('GetItems and GetFileItems with only defined parameters pass', () => {
    const all = { dataset: SITE, table: LIST, $filter: 'ID gt 1', $orderby: 'ID', $top: 5, folderPath: '/A', viewScopeOption: 'RecursiveAll', view: LIST };
    const r = validateLogicApps(laFlow({ A: { operationId: 'GetItems', parameters: all }, B: { operationId: 'GetFileItems', parameters: all } }));
    assert.deepEqual(errors(r), []);
  });

  it('a local name is not renamed any more in a definition, so it is itself undefined', () => {
    const r = validateLogicApps(laFlow({ A: { operationId: 'GetItems', parameters: { dataset: SITE, listId: LIST, top: 5 } } }));
    assert.deepEqual(undefinedParams(r).map((i) => /parameter '([^']+)'/.exec(i.message)![1]), ['listId', 'top']);
  });

  it('an operation with no parameter list, or the same id on another connector, is not flagged', () => {
    const r = validateLogicApps(laFlow({
      One: { operationId: 'GetItem', parameters: { dataset: SITE, table: LIST, id: 1, $select: 'Title' } },
      Local_name: { operationId: 'GetFilesPropertiesOnly', parameters: { dataset: SITE, table: LIST, $select: 'Title' } },
      Excel: { apiId: '/providers/Microsoft.PowerApps/apis/shared_excelonlinebusiness', operationId: 'GetItems', parameters: { source: 'me', drive: 'd', file: 'f', table: 't', $select: 'A' } },
    }));
    assert.deepEqual(undefinedParams(r), []);
  });
});

// The cases the cloud is asked about (conformance/save-rules/connector-params.mjs) say what the
// validator is expected to report. This holds with or without recorded verdicts; once
// connector-params.cloud.json exists, save-rules.test.ts also replays the cloud's own answers.
const casesFile = new URL('../../../../conformance/save-rules/connector-params.mjs', import.meta.url);
const casesPresent = existsSync(casesFile);
const { cases } = casesPresent
  ? ((await import(casesFile.href)) as { cases: Array<{ id: string; note: string; code: string | null; actions: Record<string, any>; connectionReferences: Record<string, unknown> }> })
  : { cases: [] };

describe('the connector-params save-rule cases match the validator', { skip: casesPresent ? false : 'conformance/save-rules is not in this checkout' }, () => {
  for (const c of cases) {
    it(`${c.id}: ${c.code ? 'error ' + c.code : 'no error'} — ${c.note}`, () => {
      const r = validateLogicApps({
        properties: {
          connectionReferences: c.connectionReferences,
          definition: {
            $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
            contentVersion: '1.0.0.0',
            parameters: { $connections: { type: 'Object', defaultValue: {} }, $authentication: { type: 'SecureObject', defaultValue: {} } },
            triggers: { manual: { type: 'Request', kind: 'Button', inputs: { schema: { type: 'object', properties: {}, required: [] } } } },
            actions: c.actions,
          },
        },
      });
      assert.deepEqual(errors(r).map((i) => i.code), c.code ? [c.code] : []);
    });
  }
});
