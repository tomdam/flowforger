/**
 * Cloud Operation Parameter Catalog
 *
 * The parameters a cloud connector operation defines. Power Automate refuses to save a flow
 * whose connector action passes any other parameter:
 *
 *   Flow save failed with code 'WorkflowOperationParametersExtraParameter' and message
 *   'The API operation does not contain a definition for parameter '$select'.'
 *
 * One list per operation, used by everything that names a parameter:
 *   - `@flowforger/validator` (`CONNECTOR_PARAM_UNDEFINED`, IR and Logic Apps JSON)
 *   - `@flowforger/dsl-language-service` (`DSL052`, and the parameter lists the editor shows)
 *   - the local connectors, which refuse the same parameters at run time, so a flow cannot
 *     work locally and then fail to save
 *
 * Every entry is measured against the cloud: `conformance/save-rules/connector-params.mjs` holds
 * one case per accepted and per refused name, and `connector-params.cloud.json` the verdicts
 * (recorded Dec 2 2026; replayed by the validator's `save-rules.test.ts`). What those runs showed:
 *   - any name the operation does not define is refused, on save, with the error above;
 *   - the error names the first path segment of the key (`parameters` for `parameters/folderPath`),
 *     or the whole key when that segment is a body parameter the operation does define
 *     (`emailMessage/IsHtml`): properties of a body parameter are checked like any other name;
 *   - names are matched without regard to case (`$Top`, `fetchxml` are accepted);
 *   - Microsoft's connector reference does not list every parameter: Dataverse "List rows"
 *     accepts `accept`, which its table omits. The reference also prints body parameters without
 *     their path prefix (`method` for `parameters/method`, `item` for `item/<column>`).
 *
 * So an operation is listed as `complete` (anything else is undefined) only when the list is
 * known to be the whole definition. Otherwise it lists the names measured as `refused`, and only
 * those are reported. An operation that is not listed at all is never checked. To add one: add
 * its cases to the save-rule set, run `node conformance/harness/save-rules.mjs connector-params`,
 * and list what the cloud answered.
 */

import type { ParameterMetadata } from './metadata.js';
import { param } from './metadata.js';

export interface CloudOperationMetadata {
  /** Connector name as the DSL and the IR spell it (e.g. 'sharepoint') */
  connector: string;
  /** Connector display name for messages (e.g. 'SharePoint') */
  connectorDisplayName: string;
  /** The cloud operationId (e.g. 'GetFileItems') */
  operationId: string;
  /** The action's name in the designer (e.g. 'Get files (properties only)') */
  displayName: string;
  /** Local operation names the emitter rewrites to `operationId` (e.g. 'GetFilesPropertiesOnly') */
  localNames: string[];
  /** Parameters the cloud operation defines, by their real keys (all of them when `complete`) */
  parameters: ParameterMetadata[];
  /**
   * `parameters` is the operation's whole definition: any other name is undefined. When false,
   * the operation may define more than is listed, and only the names in `refused` are reported.
   */
  complete: boolean;
  /** Names the cloud was measured to refuse (needed when the list is not `complete`) */
  refused?: string[];
  /**
   * Body parameters whose properties are keys of their own (`emailMessage` for
   * `emailMessage/To`). For a key under one of these the cloud reports the whole key.
   */
  bodyParameters?: string[];
  /**
   * Local parameter names the emitter renames, and the key each becomes (`listId` → `table`).
   * A target may itself be undefined in the cloud (`select` → `$select`): the parameter is then
   * reported under both names. Kept equal to the emitter's own tables by a test
   * (`packages/emitter-logicapps/src/__tests__/cloud-operations.test.ts`).
   */
  localParameterNames: Record<string, string>;
  /** What to do instead, per undefined cloud name (the key's first path segment) */
  alternatives?: Record<string, string>;
  /** Microsoft's reference for the operation */
  referenceUrl: string;
}

export interface UndefinedCloudParameter {
  /** The parameter as written in the flow (`select`, `$select`, `parameters/folderPath`) */
  key: string;
  /** The key it is emitted as (`$select`, `parameters/folderPath`) */
  cloudKey: string;
  /** The name the cloud reports: the emitted key's first path segment (`$select`, `parameters`) */
  cloudName: string;
}

const SHAREPOINT_REFERENCE = 'https://learn.microsoft.com/en-us/connectors/sharepointonline/';
const DATAVERSE_REFERENCE = 'https://learn.microsoft.com/en-us/connectors/commondataserviceforapps/';

/** "Get items" and "Get files (properties only)" define the same eight parameters. */
const sharePointListReadParameters = (what: string, listLabel: string): ParameterMetadata[] => [
  param('dataset', 'string', 'Site address, e.g. https://contoso.sharepoint.com/sites/sitename'),
  param('table', 'string', `${listLabel} name or GUID`),
  param('$filter', 'string', `OData filter query restricting the ${what} returned`, false),
  param('$orderby', 'string', 'OData orderBy query', false),
  param('$top', 'number', `Total number of ${what} to retrieve (default: all)`, false),
  param('folderPath', 'string', `Limit ${what} to a folder (default: the whole ${listLabel.toLowerCase()})`, false),
  param('viewScopeOption', 'string', "Include nested items: 'RecursiveAll' (the default) or 'Default' for the folder's direct children only", false),
  param('view', 'string', 'Limit columns by view: the GUID of a list view; only its columns are returned', false),
];

/** How the emitter renames the local spellings on both list-read operations. */
const SHAREPOINT_LIST_READ_LOCAL_NAMES: Record<string, string> = {
  siteUrl: 'dataset',
  siteId: 'dataset',
  listId: 'table',
  filter: '$filter',
  orderby: '$orderby',
  top: '$top',
  skip: '$skip',
  select: '$select',
  expand: '$expand',
};

const SHAREPOINT_LIST_READ_ALTERNATIVES: Record<string, string> = {
  $select:
    "To return fewer columns, pass `view` (the GUID of a list view; only its columns come back), " +
    "or read the list with HttpRequest: `_api/web/lists(guid'<list>')/items?$select=...`.",
  $expand:
    'Lookup and person columns already come back expanded. For anything else, read the list with ' +
    "HttpRequest: `_api/web/lists(guid'<list>')/items?$select=...&$expand=...`.",
  $skip:
    'The operation cannot skip items. Read more than one page with a pagination policy ' +
    '(`runtimeConfiguration.paginationPolicy.minimumItemCount`), or page with HttpRequest.',
  includeNestedItems:
    "The cloud parameter is `viewScopeOption`: 'Default' for the folder's direct children only, 'RecursiveAll' (the default) to include sub-folders.",
  parameters:
    'Pass the parameters flat (`folderPath: ...`), not under a `parameters: { ... }` object: a nested object compiles to `parameters/<name>` keys.',
};

const DATAVERSE_SKIP = 'The operation cannot skip rows. Read more than one page with a pagination policy (`runtimeConfiguration.paginationPolicy.minimumItemCount`), or continue from a page with `$skiptoken`.';
const DATAVERSE_APPLY = 'Aggregate and group with `fetchXml` (`<fetch aggregate="true">`) instead.';
const DATAVERSE_COUNT = 'Count the rows with `length()` over the result, or with a `fetchXml` aggregate.';
const dollar = (name: string) => `The cloud parameter is \`${name}\`: nothing renames the un-prefixed spelling.`;

const DATAVERSE_LIST_ROWS_ALTERNATIVES: Record<string, string> = {
  $skip: DATAVERSE_SKIP,
  skip: DATAVERSE_SKIP,
  $apply: DATAVERSE_APPLY,
  apply: DATAVERSE_APPLY,
  $count: DATAVERSE_COUNT,
  count: DATAVERSE_COUNT,
  select: dollar('$select'),
  filter: dollar('$filter'),
  orderby: dollar('$orderby'),
  expand: dollar('$expand'),
  top: dollar('$top'),
  skiptoken: dollar('$skiptoken'),
};

const OUTLOOK_REFERENCE = 'https://learn.microsoft.com/en-us/connectors/office365/';

/** The message fields of "Send an email (V2)", as properties of its `emailMessage` body parameter. */
const outlookMessageParameters = (): ParameterMetadata[] => [
  param('emailMessage/To', 'string', 'Recipients, separated by semicolons'),
  param('emailMessage/Subject', 'string', 'Subject'),
  param('emailMessage/Body', 'string', 'Body, as HTML'),
  param('emailMessage/Cc', 'string', 'CC recipients', false),
  param('emailMessage/Bcc', 'string', 'BCC recipients', false),
  param('emailMessage/ReplyTo', 'string', 'Reply-to addresses', false),
  param('emailMessage/Importance', 'string', 'Low, Normal or High', false),
  param('emailMessage/Sensitivity', 'string', 'Sensitivity label', false),
  param('emailMessage/Attachments', 'array', 'Attachments: [{ Name, ContentBytes }]', false),
];

/** How the emitter renames the local spellings on the send operations. */
const OUTLOOK_MESSAGE_LOCAL_NAMES: Record<string, string> = {
  to: 'emailMessage/To',
  subject: 'emailMessage/Subject',
  body: 'emailMessage/Body',
  cc: 'emailMessage/Cc',
  bcc: 'emailMessage/Bcc',
  importance: 'emailMessage/Importance',
  isHtml: 'emailMessage/IsHtml',
  replyTo: 'emailMessage/ReplyTo',
  attachments: 'emailMessage/Attachments',
};

const OUTLOOK_SEND_ALTERNATIVES: Record<string, string> = {
  'emailmessage/ishtml':
    'The V2 operations always send the body as HTML: remove the parameter. For plain text, write it as HTML ' +
    "(for example replace(text, decodeUriComponent('%0A'), '<br>')). Only the deprecated SendEmail has IsHtml.",
};

const CLOUD_OPERATIONS: CloudOperationMetadata[] = [
  {
    connector: 'sharepoint',
    connectorDisplayName: 'SharePoint',
    operationId: 'GetItems',
    displayName: 'Get items',
    localNames: ['getItems'],
    parameters: sharePointListReadParameters('items', 'List'),
    complete: true,
    localParameterNames: SHAREPOINT_LIST_READ_LOCAL_NAMES,
    alternatives: SHAREPOINT_LIST_READ_ALTERNATIVES,
    referenceUrl: `${SHAREPOINT_REFERENCE}#get-items`,
  },
  {
    connector: 'sharepoint',
    connectorDisplayName: 'SharePoint',
    operationId: 'GetFileItems',
    displayName: 'Get files (properties only)',
    localNames: ['GetFilesPropertiesOnly'],
    parameters: sharePointListReadParameters('files', 'Library'),
    complete: true,
    localParameterNames: SHAREPOINT_LIST_READ_LOCAL_NAMES,
    alternatives: SHAREPOINT_LIST_READ_ALTERNATIVES,
    referenceUrl: `${SHAREPOINT_REFERENCE}#get-files-(properties-only)`,
  },
  {
    // Not `complete`: the reference table omits `accept`, so it may omit others. Reported are
    // the names measured as refused: the three OData options the local connector passes on to
    // the Web API, and the un-prefixed spellings it reads (the emitter renames none of them).
    connector: 'dataverse',
    connectorDisplayName: 'Dataverse',
    operationId: 'ListRecords',
    displayName: 'List rows',
    localNames: ['ListRows', 'listRows'],
    parameters: [
      param('entityName', 'string', 'Table name: the entity set name, e.g. accounts'),
      param('$select', 'string', 'Columns to return, comma-separated', false),
      param('$filter', 'string', 'OData filter restricting the rows returned', false),
      param('$orderby', 'string', 'Columns to sort by', false),
      param('$expand', 'string', 'Related tables to include', false),
      param('fetchXml', 'string', 'A FetchXML query, instead of the OData options', false),
      param('$top', 'number', 'Number of rows to return (default: all)', false),
      param('$skiptoken', 'string', 'The skip token of a previous page', false),
      param('partitionId', 'string', 'Partition id, for NoSQL tables', false),
      param('x-ms-odata-metadata-full', 'boolean', 'Return full OData metadata', false),
      param('accept', 'string', 'Accept header (not in the reference table; pulled flows carry it)', false),
    ],
    complete: false,
    refused: ['$skip', '$apply', '$count', 'select', 'filter', 'orderby', 'expand', 'top', 'skip', 'skiptoken', 'apply', 'count'],
    localParameterNames: {},
    alternatives: DATAVERSE_LIST_ROWS_ALTERNATIVES,
    referenceUrl: `${DATAVERSE_REFERENCE}#list-rows`,
  },
  {
    // Not `complete`: only emailMessage/IsHtml was measured as refused (with true and with false).
    // The emitter writes it for the local `isHtml`, so that spelling is reported too.
    connector: 'office365',
    connectorDisplayName: 'Office 365 Outlook',
    operationId: 'SendEmailV2',
    displayName: 'Send an email (V2)',
    localNames: ['sendEmail'],
    parameters: [...outlookMessageParameters(), param('emailMessage/From', 'string', 'Send as: a mailbox you may send from', false)],
    complete: false,
    refused: ['emailMessage/IsHtml'],
    bodyParameters: ['emailMessage'],
    localParameterNames: { ...OUTLOOK_MESSAGE_LOCAL_NAMES, from: 'emailMessage/From' },
    alternatives: OUTLOOK_SEND_ALTERNATIVES,
    referenceUrl: `${OUTLOOK_REFERENCE}#send-an-email-(v2)`,
  },
  {
    connector: 'office365',
    connectorDisplayName: 'Office 365 Outlook',
    operationId: 'SharedMailboxSendEmailV2',
    displayName: 'Send an email from a shared mailbox (V2)',
    localNames: [],
    parameters: [param('emailMessage/MailboxAddress', 'string', 'The shared mailbox to send from'), ...outlookMessageParameters()],
    complete: false,
    refused: ['emailMessage/IsHtml'],
    bodyParameters: ['emailMessage'],
    localParameterNames: {
      ...OUTLOOK_MESSAGE_LOCAL_NAMES,
      from: 'emailMessage/MailboxAddress',
      mailboxAddress: 'emailMessage/MailboxAddress',
      MailboxAddress: 'emailMessage/MailboxAddress',
    },
    alternatives: OUTLOOK_SEND_ALTERNATIVES,
    referenceUrl: `${OUTLOOK_REFERENCE}#send-an-email-from-a-shared-mailbox-(v2)`,
  },
];

/** Every operation with a known parameter list. */
export function getCloudOperations(): CloudOperationMetadata[] {
  return CLOUD_OPERATIONS;
}

/**
 * The catalog entry for a connector operation, by its cloud operationId or a local name of it.
 * Undefined when nothing is known about the operation's parameters: it is then not checked.
 */
export function getCloudOperation(connector: string, operation: string): CloudOperationMetadata | undefined {
  return CLOUD_OPERATIONS.find(
    (op) => op.connector === connector && (op.operationId === operation || op.localNames.includes(operation)),
  );
}

/** The parameter keys the cloud operation is known to define. */
export function cloudParameterNames(op: CloudOperationMetadata): string[] {
  return op.parameters.map((p) => p.name);
}

/**
 * The parameters among `keys` that the cloud operation does not define, in the order given.
 * `keys` are the parameters as the flow writes them (local names or cloud keys; a nested object
 * is `parent/child`). Returns undefined when the operation is not in the catalog. Names are
 * compared without regard to case, as the cloud compares them. For an operation whose list is
 * not `complete`, only the names measured as refused are returned.
 * Keys starting with `__` are FlowForger's own bookkeeping and are never emitted.
 *
 * `emitted`: the operation and keys are from a Logic Apps definition, where nothing is renamed
 * any more: only the cloud operationId matches, and a local name (`listId`) is itself undefined.
 */
export function findUndefinedCloudParameters(
  connector: string,
  operation: string,
  keys: Iterable<string>,
  options: { emitted?: boolean } = {},
): { operation: CloudOperationMetadata; undefined: UndefinedCloudParameter[] } | undefined {
  const op = getCloudOperation(connector, operation);
  if (!op || (options.emitted && op.operationId !== operation)) return undefined;
  const defined = new Set(cloudParameterNames(op).map((name) => name.toLowerCase()));
  const refused = new Set((op.refused ?? []).map((name) => name.toLowerCase()));
  const bodyParameters = new Set((op.bodyParameters ?? []).map((name) => name.toLowerCase()));
  const found: UndefinedCloudParameter[] = [];
  for (const key of keys) {
    if (key.startsWith('__')) continue;
    const renamed = !options.emitted && Object.prototype.hasOwnProperty.call(op.localParameterNames, key);
    const cloudKey = renamed ? op.localParameterNames[key] : key;
    if (defined.has(cloudKey.toLowerCase())) continue;
    const root = cloudKey.split('/')[0];
    const cloudName = bodyParameters.has(root.toLowerCase()) ? cloudKey : root;
    if (!op.complete && !refused.has(cloudName.toLowerCase())) continue;
    found.push({ key, cloudKey, cloudName });
  }
  return { operation: op, undefined: found };
}

/**
 * One message for an undefined parameter, shared by the validator, the editor and the local
 * connector: what the cloud does with it, what the operation does define, and what to use instead.
 */
export function undefinedCloudParameterMessage(op: CloudOperationMetadata, p: UndefinedCloudParameter): string {
  const written = p.key === p.cloudName ? `'${p.key}'` : `'${p.key}' (parameter '${p.cloudName}' in the cloud)`;
  const alternative = op.alternatives?.[p.cloudName] ?? op.alternatives?.[p.cloudName.toLowerCase()];
  const defines = op.parameters.length > 12 ? '' : `${op.complete ? 'The operation defines' : 'The operation defines, among others'}: ${cloudParameterNames(op).join(', ')}.`;
  return (
    `${op.connectorDisplayName} ${op.operationId} ("${op.displayName}") does not define the parameter ${written}. ` +
    `Power Automate refuses to save a flow that passes it (WorkflowOperationParametersExtraParameter: ` +
    `"The API operation does not contain a definition for parameter '${p.cloudName}'"). ` +
    defines +
    (alternative ? ` ${alternative}` : '')
  );
}
