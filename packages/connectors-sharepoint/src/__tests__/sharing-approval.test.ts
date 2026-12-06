import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { SharePointConnector } from '../index.js';
import type { RunContext } from '@flowforger/engine';

// Sharing, content approval and "Resolve person" in the cloud's form, as measured by
// conformance/flows/sp-sharing.ff.ts, sp-approval.ff.ts and sp-resolve-person.ff.ts.

function makeCtx(): RunContext {
  return {
    variables: {},
    actions: new Map(),
    now: () => new Date(),
    sleep: async () => {},
    log: () => {},
    secrets: () => undefined,
    connector: () => {
      throw new Error('not needed');
    },
  } as unknown as RunContext;
}

const SITE = 'https://tenant.sharepoint.com/sites/test';
const LIST = '11111111-2222-3333-4444-555555555555';
const ETAG = '"{ACEF8FEC-0604-4FF6-98D9-5247891E2F01},1"';
const NOT_FOUND = 'The specified item was not found. Check that it has not been deleted, and that you provided the correct site and list/library';

interface Call { url: string; method: string; body?: any; headers: Record<string, string> }
let calls: Call[] = [];
/** URL substring → response. First matching route wins. */
let routes: Array<{ match: string; body: unknown; status?: number }> = [];

function response(body: unknown, status = 200) {
  const text = body === undefined ? '' : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Map([['content-type', 'application/json']]),
    text: async () => text,
    json: async () => body,
    arrayBuffer: async () => new TextEncoder().encode(text).buffer,
  };
}

let connector: SharePointConnector;
let ctx: RunContext;
beforeEach(() => {
  calls = [];
  routes = [];
  (globalThis as any).fetch = async (url: string, opts: any) => {
    let body: unknown;
    try {
      body = opts?.body ? JSON.parse(opts.body) : undefined;
    } catch {
      body = opts?.body;
    }
    calls.push({ url, method: opts?.method || 'GET', body, headers: opts?.headers ?? {} });
    const route = routes.find((r) => decodeURIComponent(url).includes(r.match));
    if (!route) throw new Error(`No mocked route for ${url}`);
    return response(route.body, route.status);
  };
  connector = new SharePointConnector({ token: 'test-token' });
  ctx = makeCtx();
});

const call = (part: string) => calls.find((c) => decodeURIComponent(c.url).includes(part));
async function failure(operation: string, inputs: Record<string, unknown>) {
  const err = await connector.invoke(operation, inputs, ctx).then(
    () => assert.fail(`${operation} should fail`),
    (e) => e,
  );
  return connector.errorOutputs(operation, err) as { statusCode: number; body: any };
}

describe('CreateSharingLink', () => {
  const inputs = { dataset: SITE, table: LIST, id: 7, 'permission/type': 'view', 'permission/scope': 'organization' };
  const permission = { id: 'p1', roles: ['read'], link: { scope: 'organization', type: 'view', webUrl: 'https://x', status: 'Created' } };

  it("calls SharePoint's v2.0 createLink for the library item and answers with its status and body", async () => {
    routes = [{ match: 'driveItem/createLink', body: permission, status: 201 }];
    const result = await connector.invoke('CreateSharingLink', inputs, ctx);
    assert.deepEqual(result, { $connectorResponse: true, statusCode: 201, body: permission });
    assert.equal(calls[0].url, `${SITE}/_api/v2.0/sites/root/lists/${LIST}/items/7/driveItem/createLink`);
    assert.equal(calls[0].method, 'POST');
    assert.deepEqual(calls[0].body, { type: 'view', scope: 'organization' });
  });

  it('answers 200 when the same kind of link already exists', async () => {
    routes = [{ match: 'driveItem/createLink', body: { ...permission, link: { ...permission.link, status: 'Updated' } }, status: 200 }];
    const result: any = await connector.invoke('CreateSharingLink', inputs, ctx);
    assert.equal(result.statusCode, 200);
  });

  it('sends an expiration date, and reads the short local spellings', async () => {
    routes = [{ match: 'driveItem/createLink', body: permission, status: 201 }];
    await connector.invoke('CreateSharingLink', { dataset: SITE, table: LIST, itemId: 7, linkType: 'edit', scope: 'anonymous', 'permission/expirationDateTime': '2030-01-01' }, ctx);
    assert.deepEqual(calls[0].body, { type: 'edit', scope: 'anonymous', expirationDateTime: '2030-01-01' });
  });

  it("fails with the v2.0 API's own error body", async () => {
    routes = [{ match: 'driveItem/createLink', body: { error: { code: 'itemNotFound', message: 'Item not found', innerError: { code: 'x' } } }, status: 404 }];
    assert.deepEqual(await failure('CreateSharingLink', inputs), { statusCode: 404, body: { error: { code: 'itemNotFound', message: 'Item not found' } } });
  });

  it('needs the library and the item ID', async () => {
    await assert.rejects(() => connector.invoke('CreateSharingLink', { dataset: SITE, id: 7, 'permission/type': 'view' }, ctx), /requires dataset, table and id/);
  });
});

describe('GrantAccess and UnshareItem', () => {
  const item = { match: `lists(guid'${LIST}')/items(7)?$select=EncodedAbsUrl`, body: { EncodedAbsUrl: `${SITE}/Docs/a%20b.txt` } };

  it('shares the item through SP.Web.ShareObject with the role as given', async () => {
    routes = [item, { match: 'SP.Web.ShareObject', body: { StatusCode: 0, ErrorMessage: null } }];
    const result = await connector.invoke('GrantAccess', {
      dataset: SITE, table: LIST, id: 7,
      'parameter/recipients': 'anna@contoso.com;ben@contoso.com',
      'parameter/roleValue': 'role:1073741827',
      'parameter/emailBody': 'please review',
      'parameter/sendEmail': false,
    }, ctx);
    assert.equal(result, undefined);
    const share = call('SP.Web.ShareObject')!;
    assert.equal(share.url, `${SITE}/_api/SP.Web.ShareObject`);
    assert.equal(share.body.url, `${SITE}/Docs/a%20b.txt`);
    assert.equal(share.body.roleValue, 'role:1073741827');
    assert.deepEqual(JSON.parse(share.body.peoplePickerInput), [{ Key: 'anna@contoso.com' }, { Key: 'ben@contoso.com' }]);
    assert.equal(share.body.sendEmail, false);
    assert.equal(share.body.emailBody, 'please review');
  });

  it('notifies the recipients unless told not to', async () => {
    routes = [item, { match: 'SP.Web.ShareObject', body: { StatusCode: 0, ErrorMessage: null } }];
    await connector.invoke('GrantAccess', { dataset: SITE, table: LIST, id: 7, 'parameter/recipients': 'anna@contoso.com', 'parameter/roleValue': 'role:1073741826' }, ctx);
    assert.equal(call('SP.Web.ShareObject')!.body.sendEmail, true);
  });

  it('stops sharing through SP.Web.UnshareObject and answers without a body', async () => {
    routes = [item, { match: 'SP.Web.UnshareObject', body: { StatusCode: 0, ErrorMessage: null } }];
    for (const operation of ['UnshareItem', 'StopSharing']) {
      assert.equal(await connector.invoke(operation, { dataset: SITE, table: LIST, id: 7 }, ctx), undefined);
    }
    assert.deepEqual(call('SP.Web.UnshareObject')!.body, { url: `${SITE}/Docs/a%20b.txt` });
  });

  it('fails with 400 and the cloud message when the item does not exist', async () => {
    routes = [{ match: 'items(987654)', body: { 'odata.error': { code: '-2130575338, System.ArgumentException', message: { value: 'Item does not exist.' } } }, status: 404 }];
    const grant = await failure('GrantAccess', { dataset: SITE, table: LIST, id: 987654, 'parameter/recipients': 'a@b.c', 'parameter/roleValue': 'role:1073741826' });
    assert.deepEqual(grant, { statusCode: 400, body: { status: 400, message: NOT_FOUND } });
    assert.deepEqual(await failure('UnshareItem', { dataset: SITE, table: LIST, id: 987654 }), { statusCode: 400, body: { status: 400, message: NOT_FOUND } });
    assert.ok(!call('SP.Web.'), 'nothing is shared or unshared');
  });

  it("reports SharePoint's own sharing error", async () => {
    routes = [item, { match: 'SP.Web.ShareObject', body: { StatusCode: -1, ErrorMessage: 'Role is not valid.' } }];
    const out = await failure('GrantAccess', { dataset: SITE, table: LIST, id: 7, 'parameter/recipients': 'a@b.c', 'parameter/roleValue': 'view' });
    assert.deepEqual(out, { statusCode: 400, body: { status: 400, message: 'Role is not valid.' } });
  });
});

describe('SetApprovalStatus', () => {
  const FILE_REF = '/sites/test/FFC Approvals/w.txt';
  const fileItem = (status: number) => ({
    match: `lists(guid'${LIST}')/items(7)?$select=OData__ModerationStatus`,
    body: { OData__ModerationStatus: status, FileRef: FILE_REF, EncodedAbsUrl: `${SITE}/FFC%20Approvals/w.txt`, FSObjType: 0, File: { ETag: ETAG } },
  });
  const listItem = (status: number) => ({
    match: `lists(guid'${LIST}')/items(7)?$select=OData__ModerationStatus`,
    body: { OData__ModerationStatus: status, FileRef: '/sites/test/Lists/FFC Approval Items/7_.000', EncodedAbsUrl: `${SITE}/Lists/FFC%20Approval%20Items/7_.000`, FSObjType: 0 },
  });
  const LINK = `${SITE}/FFC%20Approvals/w.txt?etag=%22%7bACEF8FEC-0604-4FF6-98D9-5247891E2F01%7d%2c1%22`;
  const base = { dataset: SITE, table: LIST, id: 7 };
  const PENDING = 2, APPROVED = 0, DENIED = 1;

  it('approves a pending file with its ETag and answers ETag, ApprovalLink and ContentApprovalStatus', async () => {
    routes = [fileItem(PENDING), { match: '/approve(comment=@c)', body: undefined, status: 200 }];
    const result = await connector.invoke('SetApprovalStatus', { ...base, approvalAction: 'Approve', comments: "it's fine", entityTag: ETAG }, ctx);
    assert.deepEqual(result, { ETag: ETAG, ApprovalLink: LINK, ContentApprovalStatus: 'None' });
    const approve = decodeURIComponent(call('/approve(comment=@c)')!.url);
    assert.ok(approve.includes(`GetFileByServerRelativePath(decodedurl=@f)/approve(comment=@c)?@f='${FILE_REF}'&@c='it''s fine'`), approve);
  });

  it('rejects a pending file through deny, and matches the action without regard to case', async () => {
    routes = [fileItem(PENDING), { match: '/deny(comment=@c)', body: undefined, status: 200 }];
    await connector.invoke('SetApprovalStatus', { ...base, approvalAction: 'reject', comments: 'no', entityTag: ETAG }, ctx);
    assert.ok(call('/deny(comment=@c)'));
  });

  it('sets a list item through its moderation columns and answers without an ETag', async () => {
    routes = [listItem(PENDING), { match: `lists(guid'${LIST}')/items(7)`, body: undefined, status: 204 }];
    const result = await connector.invoke('SetContentApprovalStatus', { ...base, approvalAction: 'Reject', comments: 'not ok' }, ctx);
    assert.deepEqual(result, { ApprovalLink: 'https://tenant.sharepoint.com/sites/test/Lists/FFC Approval Items/7_.000', ContentApprovalStatus: 'None' });
    const merge = calls[1];
    assert.equal(merge.headers['X-HTTP-Method'], 'MERGE');
    assert.deepEqual(merge.body, { OData__ModerationStatus: 1, OData__ModerationComments: 'not ok' });
  });

  it('puts a denied item back to pending on Submit', async () => {
    routes = [listItem(DENIED), { match: `lists(guid'${LIST}')/items(7)`, body: undefined, status: 204 }];
    await connector.invoke('SetApprovalStatus', { ...base, approvalAction: 'Submit' }, ctx);
    assert.deepEqual(calls[1].body, { OData__ModerationStatus: 2, OData__ModerationComments: '' });
  });

  it('an action that would not change the state succeeds and changes nothing, without an ETag', async () => {
    for (const [status, approvalAction] of [[APPROVED, 'Approve'], [DENIED, 'Reject'], [PENDING, 'Submit']] as const) {
      calls = [];
      routes = [fileItem(status)];
      const result = await connector.invoke('SetApprovalStatus', { ...base, approvalAction, comments: 'ignored' }, ctx);
      assert.deepEqual(result, { ETag: ETAG, ApprovalLink: LINK, ContentApprovalStatus: 'None' });
      assert.equal(calls.length, 1, 'only the item was read');
    }
  });

  it('refuses the transitions the cloud refuses, as a 502 with the error inside', async () => {
    for (const [status, state, approvalAction] of [[APPROVED, 'Approved', 'Reject'], [APPROVED, 'Approved', 'Submit'], [DENIED, 'Denied', 'Approve']] as const) {
      calls = [];
      routes = [fileItem(status)];
      const out = await failure('SetApprovalStatus', { ...base, approvalAction, entityTag: ETAG });
      assert.equal(out.statusCode, 502);
      assert.equal(out.body.error.code, 502);
      assert.equal(out.body.error.message, 'BadGateway');
      assert.match(out.body.error.clientRequestId, /^[0-9a-f-]{36}$/);
      assert.deepEqual(out.body.error.innerError, { status: 500, message: `The current state of the item is ${state} and the following action ${approvalAction} cannot be implemented"` });
      assert.equal(calls.length, 1, 'nothing was changed');
    }
  });

  it('needs the current ETag of a file for an action that changes its state', async () => {
    const expected = {
      status: 409,
      message: JSON.stringify({
        Etag: ETAG,
        Message: 'The ETag of this item does not match the one used for setting content approval status. The contents of the item may have changed before the action was completed.',
        Succeeded: false,
        ApprovalErrorCode: 'etagMismatch',
        ApprovalLink: LINK,
        PublishStartDate: null,
        ScheduledVersion: null,
        ContentApprovalStatus: 'None',
        ModerationStatus: 'None',
      }),
    };
    for (const entityTag of [undefined, '"{00000000-0000-0000-0000-000000000000},9"']) {
      calls = [];
      routes = [fileItem(PENDING)];
      assert.deepEqual(await failure('SetApprovalStatus', { ...base, approvalAction: 'Reject', entityTag }), { statusCode: 409, body: expected });
      assert.equal(calls.length, 1);
    }
  });

  it("reports SharePoint's refusal to publish a file as the gateway's 502", async () => {
    routes = [
      fileItem(DENIED),
      { match: '/publish(comment=@c)', status: 500, body: { 'odata.error': { code: '-2146232832, Microsoft.SharePoint.SPException', message: { lang: 'en-US', value: 'You can only publish, unpublish  documents in a minor version enabled list' } } } },
    ];
    const out = await failure('SetApprovalStatus', { ...base, approvalAction: 'Submit', entityTag: ETAG });
    assert.equal(out.statusCode, 502);
    assert.equal(out.body.error.innerError.message, 'You can only publish, unpublish  documents in a minor version enabled list');
  });

  it('fails for an action that does not exist and for an item that does not exist', async () => {
    const bad = await failure('SetApprovalStatus', { ...base, approvalAction: 'Publish' });
    assert.equal(bad.statusCode, 502);
    assert.equal(bad.body.error.innerError.message, 'DataConnector:SetApprovalStatus - Approval action is not set to a valid value\r\nParameter name: action');
    assert.equal(calls.length, 0);

    routes = [{ match: 'items(987654)', status: 404, body: { 'odata.error': { code: '-2130575338, System.ArgumentException', message: { value: 'Item does not exist.' } } } }];
    const missing = await failure('SetApprovalStatus', { dataset: SITE, table: LIST, id: 987654, approvalAction: 'Approve' });
    assert.equal(missing.statusCode, 404);
    assert.deepEqual(JSON.parse(missing.body.message), {
      Etag: null, Message: NOT_FOUND, Succeeded: false, ApprovalErrorCode: 'itemNotfound', ApprovalLink: null,
      PublishStartDate: null, ScheduledVersion: null, ContentApprovalStatus: 'None', ModerationStatus: 'None',
    });
  });

  it('GetContentApprovalStatus is not a cloud operation', async () => {
    await assert.rejects(() => connector.invoke('GetContentApprovalStatus', base, ctx), /not an operation of the cloud connector.*\{ModerationStatus\}/);
  });
});

describe('items of a list with content approval', () => {
  it('carry {ModerationStatus} and {ModerationComment} after {FullPath}, not the raw columns', async () => {
    routes = [
      { match: '/fields?', body: { value: [] } },
      { match: '?$select=BaseType', body: { BaseType: 0 } },
      {
        match: `/items(7)`,
        body: {
          Id: 7, ID: 7, Title: 'W', OData__ModerationStatus: 0, OData__ModerationComments: 'item ok', OData__UIVersionString: '1.0',
          FileRef: '/sites/test/Lists/A/7_.000', FileLeafRef: '7_.000', FileDirRef: '/sites/test/Lists/A', FSObjType: 0, owshiddenversion: 2,
        },
      },
    ];
    const item: any = await connector.invoke('GetItem', { dataset: SITE, table: LIST, id: 7 }, ctx);
    assert.equal(item['{ModerationStatus}'], 'Approved');
    assert.equal(item['{ModerationComment}'], 'item ok');
    assert.ok(!('OData__ModerationStatus' in item) && !('OData__ModerationComments' in item));
    const keys = Object.keys(item);
    assert.equal(keys[keys.indexOf('{FullPath}') + 1], '{ModerationStatus}');
    assert.equal(keys[keys.indexOf('{FullPath}') + 2], '{ModerationComment}');
  });

  it('leave {ModerationComment} out when there is none, and name every state', async () => {
    for (const [status, name] of [[1, 'Denied'], [2, 'Pending'], [3, 'Draft'], [4, 'Scheduled']] as const) {
      routes = [
        { match: '/fields?', body: { value: [] } },
        { match: '?$select=BaseType', body: { BaseType: 0 } },
        { match: `/items(7)`, body: { Id: 7, ID: 7, OData__ModerationStatus: status, OData__ModerationComments: null, FileRef: '/sites/test/Lists/A/7_.000', FileLeafRef: '7_.000', FileDirRef: '/sites/test/Lists/A', FSObjType: 0 } },
      ];
      const item: any = await new SharePointConnector({ token: 't' }).invoke('GetItem', { dataset: SITE, table: LIST, id: 7 }, ctx);
      assert.equal(item['{ModerationStatus}'], name);
      assert.ok(!('{ModerationComment}' in item));
    }
  });
});

describe('SearchForUser ("Resolve person")', () => {
  const field = (type: string) => ({ match: `/fields/getbyinternalnameortitle('Owner')`, body: { TypeAsString: type, SelectionGroup: 0, SelectionMode: 0 } });
  const picker = (entities: unknown[]) => ({ match: 'clientPeoplePickerSearchUser', body: { value: JSON.stringify(entities) } });
  const anna = { Key: 'i:0#.f|membership|anna@contoso.com', DisplayText: 'Anna Example', EntityData: { Email: 'anna@contoso.com' } };
  const inputs = { dataset: SITE, table: LIST, entityId: 'Owner', searchValue: 'anna@contoso.com' };

  it('answers with the one user found, as a person column value', async () => {
    routes = [field('User'), picker([anna])];
    for (const operation of ['SearchForUser', 'ResolvePerson']) {
      assert.deepEqual(await connector.invoke(operation, inputs, ctx), {
        '@odata.type': '#Microsoft.Azure.Connectors.SharePoint.SPListExpandedUser',
        Claims: 'i:0#.f|membership|anna@contoso.com',
        DisplayName: 'Anna Example',
        Email: 'anna@contoso.com',
        Picture: `${SITE}/_layouts/15/UserPhoto.aspx?Size=L&AccountName=anna@contoso.com`,
      });
    }
    const query = call('clientPeoplePickerSearchUser')!.body.queryParams;
    assert.equal(query.QueryString, 'anna@contoso.com');
    assert.equal(query.AllowEmailAddresses, false);
  });

  it('searches a claims string by its last part, and takes the column by id', async () => {
    const id = '53fa64bb-fbb2-406e-bc9c-f2f0d409d0c1';
    routes = [{ match: `/fields(guid'${id}')`, body: { TypeAsString: 'UserMulti', SelectionMode: 1 } }, picker([anna])];
    await connector.invoke('SearchForUser', { ...inputs, entityId: id, searchValue: 'i:0#.f|membership|anna@contoso.com' }, ctx);
    const query = call('clientPeoplePickerSearchUser')!.body.queryParams;
    assert.equal(query.QueryString, 'anna@contoso.com');
    assert.equal(query.PrincipalType, 15, 'a people-and-groups column also finds groups');
  });

  it('fails with 404 unless exactly one user is found', async () => {
    const found: Array<[unknown[], number]> = [[[], 0], [[anna, { ...anna, Key: 'x' }], 2]];
    for (const [entities, count] of found) {
      routes = [field('User'), picker(entities)];
      assert.deepEqual(await failure('SearchForUser', inputs), { statusCode: 404, body: { status: 404, message: `Did not resolve to exactly one entity value. Number of values found: ${count}` } });
    }
  });

  it('fails for a column that is not a person column, and for one that does not exist', async () => {
    routes = [field('Text')];
    assert.deepEqual(await failure('SearchForUser', inputs), { statusCode: 400, body: { status: 400, message: 'Field reference is not supported.' } });
    routes = [{ match: `/fields/getbyinternalnameortitle('Owner')`, status: 400, body: { 'odata.error': { code: '-2147024809, System.ArgumentException', message: { value: "Column 'Owner' does not exist." } } } }];
    assert.deepEqual(await failure('SearchForUser', inputs), { statusCode: 404, body: { status: 404, message: 'Field Not Found' } });
  });
});
