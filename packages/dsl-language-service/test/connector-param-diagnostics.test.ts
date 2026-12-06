import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getDiagnostics, getConnectorOperations } from '../src/index.js';

/** Minimal flow with the given lines injected into the @Action method body. */
function flowWith(bodyLines: string[]): string {
  return [
    `import { Flow, ManualTrigger, Action, FlowContext } from '@flowforger/dsl-native';`,
    ``,
    `@Flow({ name: 'T' })`,
    `export class T {`,
    `  @ManualTrigger()`,
    `  async onTrigger(ctx: FlowContext) {}`,
    ``,
    `  @Action()`,
    `  async run(ctx: FlowContext) {`,
    ...bodyLines.map((l) => `    ${l}`),
    `  }`,
    `}`,
    ``,
  ].join('\n');
}

const dsl052 = (code: string) => getDiagnostics(code).filter((d) => d.code === 'DSL052');

describe('DSL052 — a connector parameter the cloud operation does not define', () => {
  it('$select on SharePoint GetItems → error on the property', () => {
    const d = dsl052(flowWith([
      `await ctx.connectors.sharepoint.GetItems('Get_tasks', {`,
      `  dataset: 'https://contoso.sharepoint.com/sites/Team',`,
      `  table: 'Tasks',`,
      `  $filter: "Status eq 'Open'",`,
      `  $select: 'Title,Status',`,
      `});`,
    ]));
    assert.equal(d.length, 1);
    assert.equal(d[0].severity, 'error');
    assert.match(d[0].message, /SharePoint GetItems \("Get items"\) does not define the parameter '\$select'\./);
    assert.match(d[0].message, /WorkflowOperationParametersExtraParameter/);
    assert.match(d[0].message, /The operation defines: dataset, table, \$filter, \$orderby, \$top, folderPath, viewScopeOption, view\./);
    assert.match(d[0].message, /pass `view`/);
    assert.equal(d[0].range.start.line, 13);
    assert.equal(d[0].range.start.character, `      `.length);
    assert.equal(d[0].range.end.character, `      $select`.length);
  });

  it('only parameters the cloud defines → no diagnostics', () => {
    const d = dsl052(flowWith([
      `await ctx.connectors.sharepoint.GetItems('Get_tasks', {`,
      `  dataset: 'https://contoso.sharepoint.com/sites/Team',`,
      `  table: 'Tasks',`,
      `  $filter: "Status eq 'Open'",`,
      `  '$orderby': 'Created desc',`,
      `  $top: 50,`,
      `  folderPath: '/Lists/Tasks/2026',`,
      `  viewScopeOption: 'Default',`,
      `  view: '11111111-2222-3333-4444-555555555555',`,
      `});`,
      `await ctx.connectors.sharepoint.GetFilesPropertiesOnly('Get_files', { siteUrl: 'https://x', listId: 'Docs', filter: 'ID gt 1', top: 5 });`,
    ]));
    assert.deepEqual(d, []);
  });

  it('an operation with no parameter list is not flagged', () => {
    const d = dsl052(flowWith([
      `await ctx.connectors.sharepoint.GetItem('Get_one', { dataset: 'https://x', table: 'Tasks', id: 1, $select: 'Title', anything: true });`,
      `await ctx.connectors.dataverse.ListRecords('List_rows', { entityName: 'accounts', $select: 'name', $expand: 'primarycontactid' });`,
      `await ctx.connectors.office365users.UserProfile_V2('Profile', { id: 'a@b.c', $select: 'displayName' });`,
      `await ctx.connectors.excelonline.GetItems('Rows', { source: 'me', drive: 'd', file: 'f', table: 't', $select: 'A' });`,
      `await ctx.connectors['customthing'].DoIt('Custom', { $select: 1 });`,
      `await ctx.compose('Other', { $select: 'not a connector call' });`,
    ]));
    assert.deepEqual(d, []);
  });

  it('$skip, $expand and the local spellings, on GetItems, GetFileItems and GetFilesPropertiesOnly', () => {
    const d = dsl052(flowWith([
      `await ctx.connectors.sharepoint.GetItems('A', { dataset: 'https://x', table: 'T', $skip: 10, $expand: 'Author' });`,
      `await ctx.connectors.sharepoint.GetFileItems('B', { dataset: 'https://x', table: 'T', select: 'Title' });`,
      `await ctx.connectors.sharepoint.GetFilesPropertiesOnly('C', { dataset: 'https://x', table: 'T', expand: 'File', includeNestedItems: false });`,
    ]));
    assert.deepEqual(d.map((x) => /does not define the parameter '([^']+)'/.exec(x.message)![1]), ['$skip', '$expand', 'select', 'expand', 'includeNestedItems']);
    assert.match(d[2].message, /'select' \(parameter '\$select' in the cloud\)/);
    assert.match(d[4].message, /The cloud parameter is `viewScopeOption`/);
  });

  it('Dataverse ListRecords: $skip, $apply, $count and un-prefixed spellings; $select and unknown names are left alone', () => {
    const d = dsl052(flowWith([
      `await ctx.connectors.dataverse.ListRecords('A', { entityName: 'accounts', $select: 'name', $expand: 'primarycontactid', fetchxml: '<fetch/>', prefer: 'x' });`,
      `await ctx.connectors.dataverse.ListRecords('B', { entityName: 'accounts', $skip: 10, '$apply': 'aggregate($count as n)', $count: true });`,
      `await ctx.connectors.dataverse.ListRows('C', { entityName: 'accounts', select: 'name', orderBy: 'name' });`,
      `await ctx.connectors.dataverse.GetItem('D', { entityName: 'accounts', recordId: 'x', $select: 'name', $skip: 1 });`,
    ]));
    assert.deepEqual(d.map((x) => /does not define the parameter '([^']+)'/.exec(x.message)![1]), ['$skip', '$apply', '$count', 'select', 'orderBy']);
    assert.match(d[0].message, /Dataverse ListRecords \("List rows"\)/);
    assert.match(d[3].message, /The cloud parameter is `\$select`/);
  });

  it('Outlook SendEmailV2: emailMessage/IsHtml and the local isHtml; SendEmail (deprecated) keeps it', () => {
    const d = dsl052(flowWith([
      `await ctx.connectors.office365.SendEmailV2('A', { 'emailMessage/To': 'a@b.c', 'emailMessage/Subject': 's', 'emailMessage/Body': 'b', 'emailMessage/IsHtml': true });`,
      `await ctx.connectors.office365.SendEmailV2('B', { to: 'a@b.c', subject: 's', body: 'b', isHtml: true });`,
      `await ctx.connectors.office365.SendEmailV2('C', { emailMessage: { To: 'a@b.c', Subject: 's', Body: 'b', IsHtml: true } });`,
      `await ctx.connectors.office365.SendEmail('D', { to: 'a@b.c', subject: 's', body: 'b', isHtml: true });`,
      `await ctx.connectors.office365.SendEmailV2('E', { 'emailMessage/To': 'a@b.c', 'emailMessage/Subject': 's', 'emailMessage/Body': 'b', 'emailMessage/Importance': 'High' });`,
    ]));
    assert.equal(d.length, 3);
    assert.match(d[0].message, /Office 365 Outlook SendEmailV2.*does not define the parameter 'emailMessage\/IsHtml'\./);
    assert.match(d[1].message, /'isHtml' \(parameter 'emailMessage\/IsHtml' in the cloud\)/);
  });

  it('a nested parameters object → one error on that property', () => {
    const d = dsl052(flowWith([
      `await ctx.connectors.sharepoint.GetItems('A', {`,
      `  dataset: 'https://x',`,
      `  table: 'T',`,
      `  parameters: { folderPath: '/Lists/T/2026', $top: 5 },`,
      `});`,
    ]));
    assert.equal(d.length, 1);
    assert.match(d[0].message, /'parameters\/folderPath' \(parameter 'parameters' in the cloud\)/);
    assert.match(d[0].message, /Pass the parameters flat/);
    assert.equal(d[0].range.start.line, 12);
  });

  it('bracket notation and a quoted key are checked too', () => {
    const d = dsl052(flowWith([
      `await ctx.connectors['sharepoint'].GetItems('A', { dataset: 'https://x', table: 'T', '$select': 'Title' });`,
      `await ctx.connectors.sharepoint['GetItems']('B', { dataset: 'https://x', table: 'T', "$expand": 'Author' });`,
    ]));
    assert.equal(d.length, 2);
  });

  it('a spread or a computed name is left to the IR check', () => {
    const d = dsl052(flowWith([
      `await ctx.connectors.sharepoint.GetItems('A', { dataset: 'https://x', table: 'T', ...extra, [key]: 1 });`,
      `await ctx.connectors.sharepoint.GetItems('B', params);`,
    ]));
    assert.deepEqual(d, []);
  });

  it('can be turned off', () => {
    const code = flowWith([`await ctx.connectors.sharepoint.GetItems('A', { dataset: 'https://x', table: 'T', $select: 'Title' });`]);
    assert.deepEqual(getDiagnostics(code, { checkConnectorParameters: false }).filter((d) => d.code === 'DSL052'), []);
  });
});

describe('the editor offers the parameters the cloud operation defines', () => {
  const parameterNames = (operation: string) =>
    getConnectorOperations('sharepoint').find((op) => op.operation === operation)!.parameters.map((p) => p.name);

  it('SharePoint GetItems and GetFileItems list the cloud parameters, without $select', () => {
    const expected = ['dataset', 'table', '$filter', '$orderby', '$top', 'folderPath', 'viewScopeOption', 'view'];
    assert.deepEqual(parameterNames('GetItems'), expected);
    assert.deepEqual(parameterNames('GetFileItems'), expected);
  });

  it('Dataverse ListRecords lists no $skip, $apply or $count', () => {
    const names = getConnectorOperations('dataverse').find((op) => op.operation === 'ListRecords')!.parameters.map((p) => p.name);
    assert.deepEqual(names.filter((n) => ['$skip', '$apply', '$count'].includes(n)), []);
    for (const n of ['entityName', '$select', '$filter', '$orderby', '$expand', '$top', '$skiptoken', 'fetchXml']) assert.ok(names.includes(n), n);
  });
});
