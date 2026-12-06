import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  getCloudOperation,
  getCloudOperations,
  cloudParameterNames,
  findUndefinedCloudParameters,
  undefinedCloudParameterMessage,
} from '../index.js';

const LIST_READ_PARAMETERS = ['dataset', 'table', '$filter', '$orderby', '$top', 'folderPath', 'viewScopeOption', 'view'];

describe('cloud operation parameter catalog', () => {
  it('lists SharePoint GetItems and GetFileItems completely, and Dataverse ListRecords by what was refused', () => {
    assert.deepEqual(
      getCloudOperations().map((op) => `${op.connector}.${op.operationId} ${op.complete ? 'complete' : 'refused-only'}`),
      [
        'sharepoint.GetItems complete', 'sharepoint.GetFileItems complete', 'dataverse.ListRecords refused-only',
        'office365.SendEmailV2 refused-only', 'office365.SharedMailboxSendEmailV2 refused-only',
      ],
    );
    for (const op of getCloudOperations().filter((o) => o.connector === 'sharepoint')) assert.deepEqual(cloudParameterNames(op), LIST_READ_PARAMETERS);
  });

  it('finds an operation by its cloud id or a local name', () => {
    assert.equal(getCloudOperation('sharepoint', 'GetItems')?.operationId, 'GetItems');
    assert.equal(getCloudOperation('sharepoint', 'getItems')?.operationId, 'GetItems');
    assert.equal(getCloudOperation('sharepoint', 'GetFilesPropertiesOnly')?.operationId, 'GetFileItems');
    assert.equal(getCloudOperation('sharepoint', 'GetFileItems')?.operationId, 'GetFileItems');
  });

  it('has no entry for an operation without a known parameter list, or for another connector', () => {
    assert.equal(getCloudOperation('sharepoint', 'GetItem'), undefined);
    assert.equal(getCloudOperation('sharepoint', 'HttpRequest'), undefined);
    assert.equal(getCloudOperation('dataverse', 'GetItems'), undefined);
    assert.equal(getCloudOperation('dataverse', 'GetItem'), undefined);
    assert.equal(getCloudOperation('excelonlinebusiness', 'GetItems'), undefined);
    assert.equal(findUndefinedCloudParameters('dataverse', 'GetItem', ['$select', 'anything']), undefined);
  });
});

describe('findUndefinedCloudParameters', () => {
  const names = (connector: string, operation: string, keys: string[], emitted = false) =>
    findUndefinedCloudParameters(connector, operation, keys, { emitted })!.undefined.map((p) => `${p.key}=>${p.cloudName}`);

  it('accepts every defined parameter and every local name of one', () => {
    assert.deepEqual(names('sharepoint', 'GetItems', LIST_READ_PARAMETERS), []);
    assert.deepEqual(names('sharepoint', 'GetItems', ['siteUrl', 'listId', 'filter', 'orderby', 'top']), []);
    assert.deepEqual(names('sharepoint', 'GetFilesPropertiesOnly', ['siteId', 'table', 'folderPath', 'viewScopeOption']), []);
  });

  it('reports $select, $skip and $expand under either spelling', () => {
    assert.deepEqual(names('sharepoint', 'GetItems', ['dataset', 'table', '$select', '$skip', '$expand']), ['$select=>$select', '$skip=>$skip', '$expand=>$expand']);
    assert.deepEqual(names('sharepoint', 'GetFileItems', ['select', 'skip', 'expand']), ['select=>$select', 'skip=>$skip', 'expand=>$expand']);
  });

  it('reports a nested object under the name the cloud reports: its first path segment', () => {
    assert.deepEqual(names('sharepoint', 'GetItems', ['parameters/folderPath', 'parameters/$top']), ['parameters/folderPath=>parameters', 'parameters/$top=>parameters']);
  });

  it('reports a local-only name that is emitted unchanged', () => {
    assert.deepEqual(names('sharepoint', 'GetFilesPropertiesOnly', ['includeNestedItems']), ['includeNestedItems=>includeNestedItems']);
  });

  it('compares names without regard to case, as the cloud does', () => {
    assert.deepEqual(names('sharepoint', 'GetItems', ['Dataset', 'TABLE', '$Top', '$FILTER', 'folderpath']), []);
    assert.deepEqual(names('sharepoint', 'GetItems', ['$Select']), ['$Select=>$Select']);
    assert.deepEqual(names('dataverse', 'ListRecords', ['entityName', 'fetchxml', '$SKIP', 'orderBy', 'skipToken']), ['$SKIP=>$SKIP', 'orderBy=>orderBy', 'skipToken=>skipToken']);
  });

  it('Dataverse ListRecords: only the names measured as refused are reported', () => {
    // defined, including two the reference table does not make obvious
    assert.deepEqual(names('dataverse', 'ListRecords', ['entityName', '$select', '$filter', '$orderby', '$expand', '$top', '$skiptoken', 'fetchXml', 'partitionId', 'x-ms-odata-metadata-full', 'accept']), []);
    assert.deepEqual(names('dataverse', 'ListRows', ['entityName', '$skip', '$apply', '$count']), ['$skip=>$skip', '$apply=>$apply', '$count=>$count']);
    assert.deepEqual(names('dataverse', 'ListRecords', ['select', 'filter', 'orderby', 'expand', 'top', 'skip', 'skiptoken', 'apply', 'count']).length, 9);
    // the list is not complete, so a name nothing is known about is left alone
    assert.deepEqual(names('dataverse', 'ListRecords', ['entityName', 'prefer', 'somethingElse']), []);
    const checked = findUndefinedCloudParameters('dataverse', 'ListRecords', ['$apply', 'select'])!;
    assert.match(undefinedCloudParameterMessage(checked.operation, checked.undefined[0]), /Dataverse ListRecords \("List rows"\) does not define the parameter '\$apply'.*The operation defines, among others: entityName, \$select.*Aggregate and group with `fetchXml`/);
    assert.match(undefinedCloudParameterMessage(checked.operation, checked.undefined[1]), /The cloud parameter is `\$select`/);
  });

  it('Outlook SendEmailV2: IsHtml is refused under the name the cloud reports, the whole key', () => {
    assert.deepEqual(names('office365', 'SendEmailV2', ['emailMessage/To', 'emailMessage/Subject', 'emailMessage/Body', 'emailMessage/Importance', 'emailMessage/IsHtml']), ['emailMessage/IsHtml=>emailMessage/IsHtml']);
    // the local spellings the emitter renames
    assert.deepEqual(names('office365', 'sendEmail', ['to', 'subject', 'body', 'isHtml']), ['isHtml=>emailMessage/IsHtml']);
    assert.deepEqual(names('office365', 'SharedMailboxSendEmailV2', ['mailboxAddress', 'to', 'subject', 'body', 'isHtml']), ['isHtml=>emailMessage/IsHtml']);
    // the deprecated id defines IsHtml, and is not listed
    assert.equal(findUndefinedCloudParameters('office365', 'SendEmail', ['emailMessage/IsHtml']), undefined);
    // not a complete list: another property is left alone
    assert.deepEqual(names('office365', 'SendEmailV2', ['emailMessage/To', 'emailMessage/Something']), []);
    const checked = findUndefinedCloudParameters('office365', 'SendEmailV2', ['isHtml'])!;
    const message = undefinedCloudParameterMessage(checked.operation, checked.undefined[0]);
    assert.match(message, /Office 365 Outlook SendEmailV2 \("Send an email \(V2\)"\) does not define the parameter 'isHtml' \(parameter 'emailMessage\/IsHtml' in the cloud\)/);
    assert.match(message, /always send the body as HTML/);
  });

  it('skips FlowForger bookkeeping keys', () => {
    assert.deepEqual(names('sharepoint', 'GetItems', ['__legacyApiConnection', 'dataset']), []);
  });

  it('in an emitted definition nothing is renamed any more', () => {
    // A local operation name is not a cloud operationId: an action with it is not checked.
    assert.equal(findUndefinedCloudParameters('sharepoint', 'GetFilesPropertiesOnly', ['$select'], { emitted: true }), undefined);
    // A local parameter name was never renamed, so it is itself undefined in the cloud.
    assert.deepEqual(names('sharepoint', 'GetItems', ['dataset', 'listId', 'top'], true), ['listId=>listId', 'top=>top']);
    assert.deepEqual(names('sharepoint', 'GetItems', LIST_READ_PARAMETERS, true), []);
  });

  it('the message names the cloud error, the defined parameters and what to use instead', () => {
    const checked = findUndefinedCloudParameters('sharepoint', 'GetItems', ['select'])!;
    const message = undefinedCloudParameterMessage(checked.operation, checked.undefined[0]);
    assert.match(message, /SharePoint GetItems \("Get items"\) does not define the parameter 'select' \(parameter '\$select' in the cloud\)/);
    assert.match(message, /WorkflowOperationParametersExtraParameter/);
    assert.match(message, /does not contain a definition for parameter '\$select'/);
    assert.match(message, /The operation defines: dataset, table, \$filter, \$orderby, \$top, folderPath, viewScopeOption, view\./);
    assert.match(message, /pass `view`/);
    assert.match(message, /HttpRequest/);
  });
});
