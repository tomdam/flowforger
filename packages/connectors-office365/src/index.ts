/**
 * Office 365 Connector for FlowForger
 *
 * Implements Office 365 Outlook operations using Microsoft Graph API.
 * Requires a Microsoft Graph API token with appropriate permissions:
 * - Mail.Read, Mail.Send, Mail.ReadWrite for email operations
 * - Calendars.Read, Calendars.ReadWrite for calendar operations
 * - Contacts.Read, Contacts.ReadWrite for contact operations
 */

import type { BaseConnector, RunContext } from '@flowforger/engine';
import {
  BaseHttpClient,
  parseStringList,
  HttpError,
  findUndefinedCloudParameters,
  undefinedCloudParameterMessage,
} from '@flowforger/connectors-shared';

export interface Office365ConnectorOptions {
  /** Microsoft Graph API access token */
  token: string;
  /** Optional: Graph API base URL (defaults to https://graph.microsoft.com/v1.0) */
  baseUrl?: string;
}

export interface EmailRecipient {
  emailAddress: {
    address: string;
    name?: string;
  };
}

export interface EmailAttachment {
  '@odata.type': string;
  name: string;
  contentBytes: string;
  contentType?: string;
}

export interface SendEmailInputs {
  /** Email subject */
  subject: string;
  /** Email body (HTML or text) */
  body: string;
  /** Is the body HTML? Defaults to true */
  isHtml?: boolean;
  /** To recipients - comma-separated emails or array */
  to: string | string[] | EmailRecipient[];
  /** CC recipients - comma-separated emails or array */
  cc?: string | string[] | EmailRecipient[];
  /** BCC recipients - comma-separated emails or array */
  bcc?: string | string[] | EmailRecipient[];
  /** Email importance: low, normal, high */
  importance?: 'low' | 'normal' | 'high';
  /** Reply-to address */
  replyTo?: string;
  /** Attachments */
  attachments?: EmailAttachment[];
  /** From mailbox (for shared mailboxes) */
  from?: string;
}

export interface ReplyToEmailInputs {
  messageId: string;
  /** The reply text (the designer's replyParameters/Body) */
  body: string;
  replyAll?: boolean;
  mailboxAddress?: string;
  /** Overrides of the reply's recipients/subject/importance (replyParameters/To, …) */
  to?: string | string[] | EmailRecipient[];
  cc?: string | string[] | EmailRecipient[];
  bcc?: string | string[] | EmailRecipient[];
  subject?: string;
  importance?: 'low' | 'normal' | 'high' | string;
  attachments?: EmailAttachment[];
}

export interface GetEmailsInputs {
  /** Folder ID or well-known name (inbox, drafts, sentitems, deleteditems) */
  folderPath?: string;
  /** Number of emails to fetch */
  top?: number;
  /** Search query */
  searchQuery?: string;
  /** Filter query (OData) */
  filter?: string;
  /** Order by field */
  orderBy?: string;
  /** Include attachments? */
  includeAttachments?: boolean;
  /** Mailbox address (for shared mailboxes) */
  mailboxAddress?: string;
  /** Fetch only unread messages */
  fetchOnlyUnread?: boolean;
}

export interface CalendarEventInputs {
  /** Event subject/title */
  subject: string;
  /** Event body/description */
  body?: string;
  /** Start date/time (ISO 8601) */
  start: string;
  /** End date/time (ISO 8601) */
  end: string;
  /** Timezone (e.g., 'Pacific Standard Time') */
  timeZone?: string;
  /** Location */
  location?: string;
  /** Required attendees - comma-separated or array */
  requiredAttendees?: string | string[];
  /** Optional attendees - comma-separated or array */
  optionalAttendees?: string | string[];
  /** Is all day event */
  isAllDay?: boolean;
  /** Reminder minutes before */
  reminderMinutes?: number;
  /** Show as: free, tentative, busy, oof, workingElsewhere, unknown */
  showAs?: string;
  /** Sensitivity: normal, personal, private, confidential */
  sensitivity?: string;
  /** Categories */
  categories?: string[];
  /** Calendar ID (defaults to primary calendar) */
  calendarId?: string;
  /** Recurrence pattern */
  recurrence?: unknown;
}

export interface ContactInputs {
  /** First name */
  givenName?: string;
  /** Last name */
  surname?: string;
  /** Display name */
  displayName?: string;
  /** Email addresses */
  emailAddresses?: Array<{ address: string; name?: string }>;
  /** Business phones */
  businessPhones?: string[];
  /** Home phones */
  homePhones?: string[];
  /** Mobile phone */
  mobilePhone?: string;
  /** Company name */
  companyName?: string;
  /** Job title */
  jobTitle?: string;
  /** Department */
  department?: string;
  /** Business address */
  businessAddress?: {
    street?: string;
    city?: string;
    state?: string;
    postalCode?: string;
    countryOrRegion?: string;
  };
  /** Personal notes */
  personalNotes?: string;
}

// Re-export HttpError for consumers
export { HttpError };

/**
 * Every accepted operation spelling → the cloud operationId it stands for.
 *
 * The keys are what a flow may carry: the ids the Power Automate designer writes
 * today (verified against https://learn.microsoft.com/en-us/connectors/office365/
 * — each action's "Operation ID:" — and against pulled flows), their deprecated
 * predecessors, and the local/typed aliases FlowForger exposed before the cloud
 * ids were adopted (`ReplyToEmailV2`, `CreateEventV4`, `getEmails`, …). The
 * emitter maps the aliases to the same cloud ids, so a flow authored either way
 * runs locally and deploys identically.
 */
export const OFFICE365_OPERATION_ALIASES: Record<string, string> = {
  // ---- mail: send ----
  SendEmailV2: 'SendEmailV2', SendEmail: 'SendEmailV2', sendEmail: 'SendEmailV2',
  SharedMailboxSendEmailV2: 'SharedMailboxSendEmailV2', SharedMailboxSendEmail: 'SharedMailboxSendEmailV2',
  // ---- mail: read ----
  GetEmailsV3: 'GetEmailsV3', GetEmailsV2: 'GetEmailsV3', GetEmails: 'GetEmailsV3', getEmails: 'GetEmailsV3',
  GetEmailV2: 'GetEmailV2', GetEmail: 'GetEmailV2', getEmail: 'GetEmailV2',
  GetAttachment_V2: 'GetAttachment_V2', GetAttachmentV2: 'GetAttachment_V2', GetAttachment: 'GetAttachment_V2', getAttachment: 'GetAttachment_V2',
  ExportEmail_V2: 'ExportEmail_V2', ExportEmailV2: 'ExportEmail_V2', ExportEmail: 'ExportEmail_V2', exportEmail: 'ExportEmail_V2',
  GetMailFolders: 'GetMailFolders', getMailFolders: 'GetMailFolders',
  // ---- mail: reply / forward ----
  ReplyToV3: 'ReplyToV3', ReplyToV2: 'ReplyToV3', ReplyTo: 'ReplyToV3',
  ReplyToEmailV2: 'ReplyToV3', ReplyToEmail: 'ReplyToV3', replyToEmail: 'ReplyToV3',
  ForwardEmail_V2: 'ForwardEmail_V2', ForwardEmailV2: 'ForwardEmail_V2', ForwardEmail: 'ForwardEmail_V2', forwardEmail: 'ForwardEmail_V2',
  // ---- mail: write ----
  DeleteEmail_V2: 'DeleteEmail_V2', DeleteEmailV2: 'DeleteEmail_V2', DeleteEmail: 'DeleteEmail_V2', deleteEmail: 'DeleteEmail_V2',
  MoveV2: 'MoveV2', Move: 'MoveV2', MoveEmailV2: 'MoveV2', MoveEmail: 'MoveV2', moveEmail: 'MoveV2',
  MarkAsRead_V3: 'MarkAsRead_V3', MarkAsRead_V2: 'MarkAsRead_V3', MarkAsRead: 'MarkAsRead_V3', MarkAsReadV3: 'MarkAsRead_V3', markAsRead: 'MarkAsRead_V3',
  Flag_V2: 'Flag_V2', Flag: 'Flag_V2', FlagV2: 'Flag_V2', flagEmail: 'Flag_V2',
  // ---- calendar ----
  V4CalendarPostItem: 'V4CalendarPostItem', V3CalendarPostItem: 'V4CalendarPostItem', V2CalendarPostItem: 'V4CalendarPostItem', CalendarPostItem: 'V4CalendarPostItem',
  CreateEventV4: 'V4CalendarPostItem', CreateEvent: 'V4CalendarPostItem', createEvent: 'V4CalendarPostItem',
  V4CalendarPatchItem: 'V4CalendarPatchItem', V3CalendarPatchItem: 'V4CalendarPatchItem', V2CalendarPatchItem: 'V4CalendarPatchItem', CalendarPatchItem: 'V4CalendarPatchItem',
  UpdateEventV4: 'V4CalendarPatchItem', UpdateEvent: 'V4CalendarPatchItem', updateEvent: 'V4CalendarPatchItem',
  V4CalendarGetItems: 'V4CalendarGetItems', V3CalendarGetItems: 'V4CalendarGetItems', V2CalendarGetItems: 'V4CalendarGetItems', CalendarGetItems: 'V4CalendarGetItems',
  GetEventsV4: 'V4CalendarGetItems', GetEvents: 'V4CalendarGetItems', getEvents: 'V4CalendarGetItems',
  GetEventsCalendarViewV3: 'GetEventsCalendarViewV3', GetEventsCalendarViewV2: 'GetEventsCalendarViewV3', GetEventsCalendarView: 'GetEventsCalendarViewV3',
  V3CalendarGetItem: 'V3CalendarGetItem', V2CalendarGetItem: 'V3CalendarGetItem', CalendarGetItem: 'V3CalendarGetItem',
  GetEventV4: 'V3CalendarGetItem', GetEvent: 'V3CalendarGetItem', getEvent: 'V3CalendarGetItem',
  CalendarDeleteItem_V2: 'CalendarDeleteItem_V2', CalendarDeleteItem: 'CalendarDeleteItem_V2',
  DeleteEventV4: 'CalendarDeleteItem_V2', DeleteEvent: 'CalendarDeleteItem_V2', deleteEvent: 'CalendarDeleteItem_V2',
  RespondToEvent_V2: 'RespondToEvent_V2', RespondToEvent: 'RespondToEvent_V2', RespondToEventV2: 'RespondToEvent_V2', respondToEvent: 'RespondToEvent_V2',
  CalendarGetTables_V2: 'CalendarGetTables_V2', CalendarGetTables: 'CalendarGetTables_V2',
  GetCalendars: 'CalendarGetTables_V2', getCalendars: 'CalendarGetTables_V2', getCalendarList: 'CalendarGetTables_V2',
  FindMeetingTimes_V2: 'FindMeetingTimes_V2', FindMeetingTimes: 'FindMeetingTimes_V2', FindMeetingTimesV2: 'FindMeetingTimes_V2', findMeetingTimes: 'FindMeetingTimes_V2',
  // ---- contacts ----
  ContactGetItems_V2: 'ContactGetItems_V2', ContactGetItems: 'ContactGetItems_V2', GetContactsV2: 'ContactGetItems_V2', GetContacts: 'ContactGetItems_V2', getContacts: 'ContactGetItems_V2',
  ContactGetItem_V2: 'ContactGetItem_V2', ContactGetItem: 'ContactGetItem_V2', GetContactV2: 'ContactGetItem_V2', GetContact: 'ContactGetItem_V2', getContact: 'ContactGetItem_V2',
  ContactPostItem_V2: 'ContactPostItem_V2', ContactPostItem: 'ContactPostItem_V2', CreateContactV2: 'ContactPostItem_V2', CreateContact: 'ContactPostItem_V2', createContact: 'ContactPostItem_V2',
  ContactPatchItem_V2: 'ContactPatchItem_V2', ContactPatchItem: 'ContactPatchItem_V2', UpdateContactV2: 'ContactPatchItem_V2', UpdateContact: 'ContactPatchItem_V2', updateContact: 'ContactPatchItem_V2',
  ContactDeleteItem_V2: 'ContactDeleteItem_V2', ContactDeleteItem: 'ContactDeleteItem_V2', DeleteContactV2: 'ContactDeleteItem_V2', DeleteContact: 'ContactDeleteItem_V2', deleteContact: 'ContactDeleteItem_V2',
  ContactGetTablesV2: 'ContactGetTablesV2', ContactGetTables: 'ContactGetTablesV2', GetContactFolders: 'ContactGetTablesV2', getContactFolders: 'ContactGetTablesV2',
  // ---- user / advanced ----
  GetMyProfile: 'GetMyProfile', getMyProfile: 'GetMyProfile',
  HttpRequest: 'HttpRequest', httpRequest: 'HttpRequest',
};

/**
 * Flatten the designer's `prefix/key` parameters (`item/subject`, `body/isRead`,
 * `replyParameters/Body`) to bare keys. Keys with other prefixes, and bare keys,
 * are kept as they are.
 */
function stripPrefixes(inputs: Record<string, unknown>, prefixes: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(inputs)) {
    const slash = key.indexOf('/');
    if (slash > 0 && prefixes.includes(key.slice(0, slash))) {
      const bare = key.slice(slash + 1);
      if (out[bare] === undefined) out[bare] = value;
    } else if (out[key] === undefined) {
      out[key] = value;
    }
  }
  return out;
}

/** Copy `from` onto `to` when the handler's own key is not set; the local key is left in place. */
function alias(inputs: Record<string, unknown>, from: string, to: string): void {
  if (inputs[to] === undefined && inputs[from] !== undefined) inputs[to] = inputs[from];
}

function aliasAll(inputs: Record<string, unknown>, pairs: Record<string, string>): Record<string, unknown> {
  for (const [from, to] of Object.entries(pairs)) alias(inputs, from, to);
  return inputs;
}

const ODATA_ALIASES: Record<string, string> = { $top: 'top', $filter: 'filter', $orderby: 'orderBy', $skip: 'skip' };

/** The designer's `item/*` keys for V4CalendarPostItem/PatchItem → the handler's `CalendarEventInputs`. */
const EVENT_ALIASES: Record<string, string> = {
  table: 'calendarId',
  id: 'eventId',
  reminderMinutesBeforeStart: 'reminderMinutes',
};

/** RespondToEvent_V2's designer values ("Accept", "Tentatively accept", "Decline") → Graph action names. */
function normalizeEventResponse(value: unknown): 'accept' | 'tentativelyAccept' | 'decline' {
  const v = String(value ?? '').replace(/\s+/g, '').toLowerCase();
  if (v === 'decline') return 'decline';
  if (v === 'tentativelyaccept' || v === 'tentative') return 'tentativelyAccept';
  return 'accept';
}

export class Office365Connector extends BaseHttpClient implements BaseConnector {
  constructor(opts: Office365ConnectorOptions) {
    super(
      opts.baseUrl?.replace(/\/$/, '') || 'https://graph.microsoft.com/v1.0',
      opts.token
    );
  }

  async invoke(operation: string, inputs: unknown, ctx: RunContext): Promise<unknown> {
    ctx.log?.({ type: 'office365.invoke', operation, inputs });

    const cloudOp = OFFICE365_OPERATION_ALIASES[operation];
    if (!cloudOp) {
      throw new Error(`Office365Connector: unknown operation '${operation}'`);
    }
    const raw = (inputs && typeof inputs === 'object' ? inputs : {}) as Record<string, unknown>;

    // A parameter the cloud operation does not define makes Power Automate refuse the flow on
    // save, so it must not work here either (only operations in the cloud parameter catalog are
    // checked: SendEmailV2 and SharedMailboxSendEmailV2 have no IsHtml, their body is always HTML).
    const checked = findUndefinedCloudParameters('office365', operation, Object.keys(raw));
    if (checked && checked.undefined.length > 0) {
      throw new Error(checked.undefined.map((p) => undefinedCloudParameterMessage(checked.operation, p)).join(' '));
    }

    switch (cloudOp) {
      // ============= Email =============
      case 'SendEmailV2':
        return this.sendEmail(this.transformEmailInputs(raw), ctx);

      case 'SharedMailboxSendEmailV2': {
        // "Send an email from a shared mailbox (V2)": the sending mailbox travels as
        // emailMessage/MailboxAddress; everything else is the SendEmailV2 message.
        const email = this.transformEmailInputs(raw);
        const mailbox = (raw['emailMessage/MailboxAddress'] ?? raw['MailboxAddress'] ?? raw['mailboxAddress'] ?? email.from) as string | undefined;
        return this.sendEmail({ ...email, from: mailbox }, ctx);
      }

      case 'GetEmailsV3':
        // GetEmailsV3's keys (folderPath, top, fetchOnlyUnread, searchQuery,
        // includeAttachments, mailboxAddress) are the handler's own.
        return this.getEmails(raw as unknown as GetEmailsInputs, ctx);

      case 'GetEmailV2':
        return this.getEmail(raw as { messageId: string; mailboxAddress?: string; includeAttachments?: boolean }, ctx);

      case 'ReplyToV3': {
        // Designer: messageId, mailboxAddress, replyParameters/{To,Cc,Bcc,Subject,Body,ReplyAll,Importance,Attachments}.
        const p = stripPrefixes(raw, ['replyParameters']);
        aliasAll(p, { Body: 'body', ReplyAll: 'replyAll', To: 'to', Cc: 'cc', Bcc: 'bcc', Subject: 'subject', Importance: 'importance', Attachments: 'attachments', comment: 'body' });
        return this.replyToEmail(p as unknown as ReplyToEmailInputs, ctx);
      }

      case 'ForwardEmail_V2': {
        // Designer: message_id, mailboxAddress, body/ToRecipients, body/Comment.
        const p = stripPrefixes(raw, ['body']);
        aliasAll(p, { message_id: 'messageId', ToRecipients: 'to', Comment: 'comment' });
        return this.forwardEmail(p as { messageId: string; to: string | string[]; comment?: string; mailboxAddress?: string }, ctx);
      }

      case 'DeleteEmail_V2':
        return this.deleteEmail(raw as { messageId: string; mailboxAddress?: string }, ctx);

      case 'MoveV2': {
        // Designer: messageId, folderPath (a folder id, or a well-known name), mailboxAddress.
        const p = aliasAll({ ...raw }, { folderPath: 'destinationId' });
        return this.moveEmail(p as { messageId: string; destinationId: string; mailboxAddress?: string }, ctx);
      }

      case 'MarkAsRead_V3': {
        // Designer: messageId, mailboxAddress, body/isRead (Learn lists the key as a bare isRead).
        const p = stripPrefixes(raw, ['body']);
        return this.markAsRead(p as { messageId: string; isRead?: boolean; mailboxAddress?: string }, ctx);
      }

      case 'GetAttachment_V2':
        return this.getAttachment(raw as { messageId: string; attachmentId: string; mailboxAddress?: string }, ctx);

      case 'ExportEmail_V2':
        return this.exportEmail(raw as { messageId: string; mailboxAddress?: string }, ctx);

      case 'GetMailFolders':
        return this.getMailFolders(raw as { mailboxAddress?: string }, ctx);

      case 'Flag_V2': {
        // Learn: messageId, mailboxAddress, flagStatus (the designer's nesting is unverified, so
        // body/ and flag/ prefixes are accepted too).
        const p = stripPrefixes(raw, ['body', 'flag']);
        return this.flagEmail(p as { messageId: string; flagStatus: 'flagged' | 'complete' | 'notFlagged'; mailboxAddress?: string }, ctx);
      }

      // ============= Calendar =============
      case 'V4CalendarPostItem': {
        // Designer: table (calendar id), item/{subject,start,end,timeZone,location,requiredAttendees,...}.
        const p = aliasAll(stripPrefixes(raw, ['item', 'body']), EVENT_ALIASES);
        return this.createEvent(p as unknown as CalendarEventInputs, ctx);
      }

      case 'V4CalendarPatchItem': {
        const p = aliasAll(stripPrefixes(raw, ['item', 'body']), EVENT_ALIASES);
        return this.updateEvent(p as unknown as { eventId: string; calendarId?: string } & Partial<CalendarEventInputs>, ctx);
      }

      case 'V4CalendarGetItems': {
        // Designer: table, $filter, $orderby, $top, $skip.
        const p = aliasAll({ ...raw }, { table: 'calendarId', ...ODATA_ALIASES });
        return this.getEvents(p as { calendarId?: string; startDateTime?: string; endDateTime?: string; top?: number; filter?: string; orderBy?: string }, ctx);
      }

      case 'GetEventsCalendarViewV3': {
        // Designer: calendarId, startDateTimeUtc, endDateTimeUtc, $filter, $orderby, $top, $skip, search.
        const p = aliasAll({ ...raw }, { startDateTimeUtc: 'startDateTime', endDateTimeUtc: 'endDateTime', ...ODATA_ALIASES });
        return this.getEvents(p as { calendarId?: string; startDateTime?: string; endDateTime?: string; top?: number; filter?: string; orderBy?: string }, ctx);
      }

      case 'V3CalendarGetItem': {
        // Designer: table, id.
        const p = aliasAll({ ...raw }, { table: 'calendarId', id: 'eventId' });
        return this.getEvent(p as { eventId: string; calendarId?: string }, ctx);
      }

      case 'CalendarDeleteItem_V2': {
        // Designer: calendar, event.
        const p = aliasAll({ ...raw }, { calendar: 'calendarId', event: 'eventId', table: 'calendarId', id: 'eventId' });
        return this.deleteEvent(p as { eventId: string; calendarId?: string }, ctx);
      }

      case 'RespondToEvent_V2': {
        // Learn: event_id, response, Comment, SendResponse.
        const p = aliasAll(stripPrefixes(raw, ['body']), { event_id: 'eventId', Comment: 'comment', SendResponse: 'sendResponse' });
        p.response = normalizeEventResponse(p.response);
        return this.respondToEvent(p as { eventId: string; response: 'accept' | 'tentativelyAccept' | 'decline'; comment?: string; sendResponse?: boolean }, ctx);
      }

      case 'CalendarGetTables_V2':
        return this.getCalendars(ctx);

      case 'FindMeetingTimes_V2': {
        // Learn: RequiredAttendees, OptionalAttendees, MeetingDuration, Start, End, MaxCandidates, ...
        const p = aliasAll(stripPrefixes(raw, ['body']), {
          RequiredAttendees: 'attendees', MeetingDuration: 'durationMinutes', Start: 'startDateTime', End: 'endDateTime', MaxCandidates: 'maxCandidates',
        });
        return this.findMeetingTimes(p as { attendees?: string | string[]; durationMinutes?: number; startDateTime?: string; endDateTime?: string; maxCandidates?: number }, ctx);
      }

      // ============= Contacts =============
      case 'ContactGetItems_V2': {
        // Designer: folder, $filter, $orderby, $top, $skip.
        const p = aliasAll({ ...raw }, { folder: 'folderId', ...ODATA_ALIASES });
        return this.getContacts(p as { top?: number; filter?: string; orderBy?: string; folderId?: string }, ctx);
      }

      case 'ContactGetItem_V2': {
        const p = aliasAll({ ...raw }, { folder: 'folderId', id: 'contactId' });
        return this.getContact(p as { contactId: string; folderId?: string }, ctx);
      }

      case 'ContactPostItem_V2': {
        const p = aliasAll(stripPrefixes(raw, ['item']), { folder: 'folderId' });
        return this.createContact(p as unknown as ContactInputs & { folderId?: string }, ctx);
      }

      case 'ContactPatchItem_V2': {
        const p = aliasAll(stripPrefixes(raw, ['item']), { folder: 'folderId', id: 'contactId' });
        return this.updateContact(p as unknown as { contactId: string; folderId?: string } & ContactInputs, ctx);
      }

      case 'ContactDeleteItem_V2': {
        const p = aliasAll({ ...raw }, { folder: 'folderId', id: 'contactId' });
        return this.deleteContact(p as { contactId: string; folderId?: string }, ctx);
      }

      case 'ContactGetTablesV2':
        return this.getContactFolders(ctx);

      // ============= User / advanced =============
      case 'GetMyProfile':
        return this.getMyProfile(ctx);

      case 'HttpRequest': {
        // Learn: Uri, Method, Body, ContentType, CustomHeader1..5 ("Name: value").
        const p = aliasAll({ ...raw }, { Uri: 'uri', Method: 'method', Body: 'body' });
        const headers: Record<string, string> = { ...((p.headers as Record<string, string>) || {}) };
        if (typeof p.ContentType === 'string' && p.ContentType) headers['Content-Type'] = p.ContentType;
        for (let i = 1; i <= 5; i++) {
          const h = p[`CustomHeader${i}`];
          if (typeof h !== 'string') continue;
          const colon = h.indexOf(':');
          if (colon > 0) headers[h.slice(0, colon).trim()] = h.slice(colon + 1).trim();
        }
        return this.httpRequest(
          { method: String(p.method ?? 'GET'), uri: String(p.uri ?? ''), body: p.body, headers: Object.keys(headers).length ? headers : undefined },
          ctx
        );
      }

      default:
        throw new Error(`Office365Connector: unknown operation '${operation}'`);
    }
  }

  // ============= Helper Methods =============

  /**
   * Transform Power Automate style email parameters to our expected format.
   * Power Automate uses 'emailMessage/To', 'emailMessage/Subject', etc.
   */
  private transformEmailInputs(inputs: Record<string, unknown>): SendEmailInputs {
    // Check if it's already in the expected format
    if (inputs.to || inputs.subject || inputs.body) {
      return inputs as unknown as SendEmailInputs;
    }

    // Transform Power Automate format
    const result: SendEmailInputs = {
      to: (inputs['emailMessage/To'] || inputs['To'] || '') as string,
      subject: (inputs['emailMessage/Subject'] || inputs['Subject'] || '') as string,
      body: (inputs['emailMessage/Body'] || inputs['Body'] || '') as string,
    };

    // Optional fields
    if (inputs['emailMessage/Cc'] || inputs['Cc']) {
      result.cc = (inputs['emailMessage/Cc'] || inputs['Cc']) as string;
    }
    if (inputs['emailMessage/Bcc'] || inputs['Bcc']) {
      result.bcc = (inputs['emailMessage/Bcc'] || inputs['Bcc']) as string;
    }
    if (inputs['emailMessage/Importance'] || inputs['Importance']) {
      const importance = ((inputs['emailMessage/Importance'] || inputs['Importance']) as string).toLowerCase();
      if (importance === 'low' || importance === 'normal' || importance === 'high') {
        result.importance = importance;
      }
    }
    if (inputs['emailMessage/ReplyTo'] || inputs['ReplyTo']) {
      result.replyTo = (inputs['emailMessage/ReplyTo'] || inputs['ReplyTo']) as string;
    }
    if (inputs['emailMessage/From'] || inputs['From']) {
      result.from = (inputs['emailMessage/From'] || inputs['From']) as string;
    }
    if (inputs['emailMessage/IsHtml'] != null || inputs['IsHtml'] != null) {
      result.isHtml = Boolean(inputs['emailMessage/IsHtml'] ?? inputs['IsHtml']);
    }
    if (inputs['emailMessage/Attachments'] || inputs['Attachments']) {
      result.attachments = (inputs['emailMessage/Attachments'] || inputs['Attachments']) as EmailAttachment[];
    }

    return result;
  }

  private parseRecipients(recipients: string | string[] | EmailRecipient[]): EmailRecipient[] {
    if (!recipients) return [];

    if (Array.isArray(recipients)) {
      return recipients.map((r) => {
        if (typeof r === 'string') {
          return { emailAddress: { address: r.trim() } };
        }
        return r;
      });
    }

    // Use shared utility for string parsing
    return parseStringList(recipients).map(email => ({
      emailAddress: { address: email },
    }));
  }

  private parseAttendees(attendees: string | string[] | undefined, type: 'required' | 'optional'): Array<{ emailAddress: { address: string }; type: string }> {
    return parseStringList(attendees).map(email => ({
      emailAddress: { address: email },
      type,
    }));
  }

  private getUserPath(mailboxAddress?: string): string {
    const mailbox = mailboxAddress || 'me';
    return mailbox === 'me' ? '/me' : `/users/${encodeURIComponent(mailbox)}`;
  }

  // ============= Email Operations =============

  async sendEmail(inputs: SendEmailInputs, ctx: RunContext): Promise<{ success: boolean }> {
    const message: Record<string, unknown> = {
      subject: inputs.subject,
      body: {
        contentType: inputs.isHtml !== false ? 'HTML' : 'Text',
        content: inputs.body,
      },
      toRecipients: this.parseRecipients(inputs.to),
    };

    if (inputs.cc) message.ccRecipients = this.parseRecipients(inputs.cc);
    if (inputs.bcc) message.bccRecipients = this.parseRecipients(inputs.bcc);
    if (inputs.importance) message.importance = inputs.importance;
    if (inputs.replyTo) message.replyTo = this.parseRecipients(inputs.replyTo);

    if (inputs.attachments?.length) {
      message.attachments = inputs.attachments.map(att => ({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: att.name,
        contentBytes: att.contentBytes,
        contentType: att.contentType || 'application/octet-stream',
      }));
    }

    const endpoint = inputs.from
      ? `/users/${encodeURIComponent(inputs.from)}/sendMail`
      : '/me/sendMail';

    await this.post(endpoint, ctx.log, { body: { message, saveToSentItems: true } });
    return { success: true };
  }

  async getEmails(inputs: GetEmailsInputs, ctx: RunContext): Promise<unknown[]> {
    const params: string[] = [];

    params.push(`$top=${inputs.top || 10}`);

    if (inputs.filter) {
      params.push(`$filter=${encodeURIComponent(inputs.filter)}`);
    } else if (inputs.fetchOnlyUnread) {
      params.push(`$filter=${encodeURIComponent('isRead eq false')}`);
    }

    if (inputs.searchQuery) {
      // $search and $orderby cannot be combined in Graph API
      params.push(`$search="${encodeURIComponent(inputs.searchQuery)}"`);
    } else {
      params.push(`$orderby=${encodeURIComponent(inputs.orderBy || 'receivedDateTime desc')}`);
    }

    const queryString = `?${params.join('&')}`;
    const userPath = this.getUserPath(inputs.mailboxAddress);

    let endpoint: string;
    if (inputs.folderPath) {
      const wellKnownFolders = ['inbox', 'drafts', 'sentitems', 'deleteditems', 'junkemail', 'archive'];
      const folder = inputs.folderPath.toLowerCase();
      endpoint = wellKnownFolders.includes(folder)
        ? `${userPath}/mailFolders/${folder}/messages${queryString}`
        : `${userPath}/mailFolders/${encodeURIComponent(inputs.folderPath)}/messages${queryString}`;
    } else {
      endpoint = `${userPath}/messages${queryString}`;
    }

    const result = await this.get<{ value: unknown[] }>(endpoint, ctx.log);
    return result.value || [];
  }

  async getEmail(inputs: { messageId: string; mailboxAddress?: string; includeAttachments?: boolean }, ctx: RunContext): Promise<unknown> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    let endpoint = `${userPath}/messages/${encodeURIComponent(inputs.messageId)}`;
    if (inputs.includeAttachments) endpoint += '?$expand=attachments';
    return this.get(endpoint, ctx.log);
  }

  async replyToEmail(inputs: ReplyToEmailInputs, ctx: RunContext): Promise<{ success: boolean }> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    const action = inputs.replyAll ? 'replyAll' : 'reply';
    const endpoint = `${userPath}/messages/${encodeURIComponent(inputs.messageId)}/${action}`;

    // Graph's reply/replyAll take a comment plus an optional partial message that
    // overrides recipients, subject, importance or adds attachments.
    const message: Record<string, unknown> = {};
    if (inputs.to) message.toRecipients = this.parseRecipients(inputs.to);
    if (inputs.cc) message.ccRecipients = this.parseRecipients(inputs.cc);
    if (inputs.bcc) message.bccRecipients = this.parseRecipients(inputs.bcc);
    if (inputs.subject) message.subject = inputs.subject;
    if (inputs.importance) message.importance = String(inputs.importance).toLowerCase();
    if (inputs.attachments?.length) {
      message.attachments = inputs.attachments.map(att => ({
        '@odata.type': '#microsoft.graph.fileAttachment',
        name: att.name ?? (att as unknown as { Name?: string }).Name,
        contentBytes: att.contentBytes ?? (att as unknown as { ContentBytes?: string }).ContentBytes,
        contentType: att.contentType || 'application/octet-stream',
      }));
    }

    const body: Record<string, unknown> = { comment: inputs.body ?? '' };
    if (Object.keys(message).length) body.message = message;
    await this.post(endpoint, ctx.log, { body });
    return { success: true };
  }

  async forwardEmail(inputs: { messageId: string; to: string | string[]; comment?: string; mailboxAddress?: string }, ctx: RunContext): Promise<{ success: boolean }> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    const endpoint = `${userPath}/messages/${encodeURIComponent(inputs.messageId)}/forward`;
    await this.post(endpoint, ctx.log, {
      body: {
        comment: inputs.comment || '',
        toRecipients: this.parseRecipients(inputs.to),
      },
    });
    return { success: true };
  }

  async deleteEmail(inputs: { messageId: string; mailboxAddress?: string }, ctx: RunContext): Promise<{ success: boolean }> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    await this.delete(`${userPath}/messages/${encodeURIComponent(inputs.messageId)}`, ctx.log);
    return { success: true };
  }

  async moveEmail(inputs: { messageId: string; destinationId: string; mailboxAddress?: string }, ctx: RunContext): Promise<unknown> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    return this.post(`${userPath}/messages/${encodeURIComponent(inputs.messageId)}/move`, ctx.log, {
      body: { destinationId: inputs.destinationId },
    });
  }

  async markAsRead(inputs: { messageId: string; isRead?: boolean; mailboxAddress?: string }, ctx: RunContext): Promise<unknown> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    return this.patch(`${userPath}/messages/${encodeURIComponent(inputs.messageId)}`, ctx.log, {
      body: { isRead: inputs.isRead !== false },
    });
  }

  async getAttachment(inputs: { messageId: string; attachmentId: string; mailboxAddress?: string }, ctx: RunContext): Promise<unknown> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    return this.get(`${userPath}/messages/${encodeURIComponent(inputs.messageId)}/attachments/${encodeURIComponent(inputs.attachmentId)}`, ctx.log);
  }

  async exportEmail(inputs: { messageId: string; mailboxAddress?: string }, ctx: RunContext): Promise<unknown> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    return this.get(`${userPath}/messages/${encodeURIComponent(inputs.messageId)}/$value`, ctx.log, {
      headers: { Accept: 'message/rfc822' },
    });
  }

  async getMailFolders(inputs: { mailboxAddress?: string }, ctx: RunContext): Promise<unknown[]> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    const result = await this.get<{ value: unknown[] }>(`${userPath}/mailFolders?$top=100`, ctx.log);
    return result.value || [];
  }

  async flagEmail(inputs: { messageId: string; flagStatus: 'flagged' | 'complete' | 'notFlagged'; mailboxAddress?: string }, ctx: RunContext): Promise<unknown> {
    const userPath = this.getUserPath(inputs.mailboxAddress);
    return this.patch(`${userPath}/messages/${encodeURIComponent(inputs.messageId)}`, ctx.log, {
      body: { flag: { flagStatus: inputs.flagStatus } },
    });
  }

  // ============= Calendar Operations =============

  async createEvent(inputs: CalendarEventInputs, ctx: RunContext): Promise<unknown> {
    const event: Record<string, unknown> = {
      subject: inputs.subject,
      start: { dateTime: inputs.start, timeZone: inputs.timeZone || 'UTC' },
      end: { dateTime: inputs.end, timeZone: inputs.timeZone || 'UTC' },
    };

    if (inputs.body) event.body = { contentType: 'HTML', content: inputs.body };
    if (inputs.location) event.location = { displayName: inputs.location };

    const attendees = [
      ...this.parseAttendees(inputs.requiredAttendees, 'required'),
      ...this.parseAttendees(inputs.optionalAttendees, 'optional'),
    ];
    if (attendees.length) event.attendees = attendees;

    if (inputs.isAllDay) event.isAllDay = true;
    if (inputs.reminderMinutes != null) {
      event.reminderMinutesBeforeStart = inputs.reminderMinutes;
      event.isReminderOn = inputs.reminderMinutes > 0;
    }
    if (inputs.showAs) event.showAs = inputs.showAs;
    if (inputs.sensitivity) event.sensitivity = inputs.sensitivity;
    if (inputs.categories) event.categories = inputs.categories;
    if (inputs.recurrence) event.recurrence = inputs.recurrence;

    const endpoint = inputs.calendarId
      ? `/me/calendars/${encodeURIComponent(inputs.calendarId)}/events`
      : '/me/calendar/events';

    return this.post(endpoint, ctx.log, { body: event });
  }

  async getEvents(inputs: { calendarId?: string; startDateTime?: string; endDateTime?: string; top?: number; filter?: string; orderBy?: string }, ctx: RunContext): Promise<unknown[]> {
    const params: string[] = [];

    if (inputs.startDateTime && inputs.endDateTime) {
      params.push(`startDateTime=${encodeURIComponent(inputs.startDateTime)}`);
      params.push(`endDateTime=${encodeURIComponent(inputs.endDateTime)}`);
    }
    if (inputs.top) params.push(`$top=${inputs.top}`);
    if (inputs.filter) params.push(`$filter=${encodeURIComponent(inputs.filter)}`);
    if (inputs.orderBy) params.push(`$orderby=${encodeURIComponent(inputs.orderBy)}`);

    const queryString = params.length ? `?${params.join('&')}` : '';

    // A start/end window is a calendarView (Graph ignores those parameters on /events).
    const calendarPath = inputs.calendarId
      ? `/me/calendars/${encodeURIComponent(inputs.calendarId)}`
      : '/me/calendar';
    const endpoint = inputs.startDateTime && inputs.endDateTime
      ? (inputs.calendarId ? `${calendarPath}/calendarView${queryString}` : `/me/calendarView${queryString}`)
      : `${calendarPath}/events${queryString}`;

    const result = await this.get<{ value: unknown[] }>(endpoint, ctx.log);
    return result.value || [];
  }

  async getEvent(inputs: { eventId: string; calendarId?: string }, ctx: RunContext): Promise<unknown> {
    const endpoint = inputs.calendarId
      ? `/me/calendars/${encodeURIComponent(inputs.calendarId)}/events/${encodeURIComponent(inputs.eventId)}`
      : `/me/calendar/events/${encodeURIComponent(inputs.eventId)}`;
    return this.get(endpoint, ctx.log);
  }

  async updateEvent(inputs: { eventId: string; calendarId?: string } & Partial<CalendarEventInputs>, ctx: RunContext): Promise<unknown> {
    const updates: Record<string, unknown> = {};

    if (inputs.subject) updates.subject = inputs.subject;
    if (inputs.body) updates.body = { contentType: 'HTML', content: inputs.body };
    if (inputs.start) updates.start = { dateTime: inputs.start, timeZone: inputs.timeZone || 'UTC' };
    if (inputs.end) updates.end = { dateTime: inputs.end, timeZone: inputs.timeZone || 'UTC' };
    if (inputs.location) updates.location = { displayName: inputs.location };
    if (inputs.isAllDay != null) updates.isAllDay = inputs.isAllDay;
    if (inputs.reminderMinutes != null) {
      updates.reminderMinutesBeforeStart = inputs.reminderMinutes;
      updates.isReminderOn = inputs.reminderMinutes > 0;
    }
    if (inputs.showAs) updates.showAs = inputs.showAs;
    if (inputs.sensitivity) updates.sensitivity = inputs.sensitivity;
    if (inputs.categories) updates.categories = inputs.categories;

    const attendees = [
      ...this.parseAttendees(inputs.requiredAttendees, 'required'),
      ...this.parseAttendees(inputs.optionalAttendees, 'optional'),
    ];
    if (attendees.length) updates.attendees = attendees;

    const endpoint = inputs.calendarId
      ? `/me/calendars/${encodeURIComponent(inputs.calendarId)}/events/${encodeURIComponent(inputs.eventId)}`
      : `/me/calendar/events/${encodeURIComponent(inputs.eventId)}`;

    return this.patch(endpoint, ctx.log, { body: updates });
  }

  async deleteEvent(inputs: { eventId: string; calendarId?: string }, ctx: RunContext): Promise<{ success: boolean }> {
    const endpoint = inputs.calendarId
      ? `/me/calendars/${encodeURIComponent(inputs.calendarId)}/events/${encodeURIComponent(inputs.eventId)}`
      : `/me/calendar/events/${encodeURIComponent(inputs.eventId)}`;
    await this.delete(endpoint, ctx.log);
    return { success: true };
  }

  async respondToEvent(inputs: { eventId: string; response: 'accept' | 'tentativelyAccept' | 'decline'; comment?: string; sendResponse?: boolean }, ctx: RunContext): Promise<{ success: boolean }> {
    const endpoint = `/me/calendar/events/${encodeURIComponent(inputs.eventId)}/${inputs.response}`;
    await this.post(endpoint, ctx.log, {
      body: { comment: inputs.comment || '', sendResponse: inputs.sendResponse !== false },
    });
    return { success: true };
  }

  async getCalendars(ctx: RunContext): Promise<unknown[]> {
    const result = await this.get<{ value: unknown[] }>('/me/calendars', ctx.log);
    return result.value || [];
  }

  async findMeetingTimes(inputs: { attendees?: string | string[]; durationMinutes?: number; startDateTime?: string; endDateTime?: string; maxCandidates?: number }, ctx: RunContext): Promise<unknown> {
    const body: Record<string, unknown> = {
      meetingDuration: `PT${inputs.durationMinutes || 30}M`,
      maxCandidates: inputs.maxCandidates || 10,
    };

    if (inputs.attendees) {
      body.attendees = parseStringList(inputs.attendees).map(email => ({
        emailAddress: { address: email },
        type: 'required',
      }));
    }

    if (inputs.startDateTime && inputs.endDateTime) {
      body.timeConstraint = {
        timeslots: [{
          start: { dateTime: inputs.startDateTime, timeZone: 'UTC' },
          end: { dateTime: inputs.endDateTime, timeZone: 'UTC' },
        }],
      };
    }

    return this.post('/me/findMeetingTimes', ctx.log, { body });
  }

  // ============= Contact Operations =============

  async getContacts(inputs: { top?: number; filter?: string; orderBy?: string; folderId?: string }, ctx: RunContext): Promise<unknown[]> {
    const params: string[] = [];
    if (inputs.top) params.push(`$top=${inputs.top}`);
    if (inputs.filter) params.push(`$filter=${encodeURIComponent(inputs.filter)}`);
    if (inputs.orderBy) params.push(`$orderby=${encodeURIComponent(inputs.orderBy)}`);

    const queryString = params.length ? `?${params.join('&')}` : '';
    const endpoint = inputs.folderId
      ? `/me/contactFolders/${encodeURIComponent(inputs.folderId)}/contacts${queryString}`
      : `/me/contacts${queryString}`;

    const result = await this.get<{ value: unknown[] }>(endpoint, ctx.log);
    return result.value || [];
  }

  async getContact(inputs: { contactId: string; folderId?: string }, ctx: RunContext): Promise<unknown> {
    const endpoint = inputs.folderId
      ? `/me/contactFolders/${encodeURIComponent(inputs.folderId)}/contacts/${encodeURIComponent(inputs.contactId)}`
      : `/me/contacts/${encodeURIComponent(inputs.contactId)}`;
    return this.get(endpoint, ctx.log);
  }

  async createContact(inputs: ContactInputs & { folderId?: string }, ctx: RunContext): Promise<unknown> {
    const contact: Record<string, unknown> = {};

    if (inputs.givenName) contact.givenName = inputs.givenName;
    if (inputs.surname) contact.surname = inputs.surname;
    if (inputs.displayName) contact.displayName = inputs.displayName;
    if (inputs.companyName) contact.companyName = inputs.companyName;
    if (inputs.jobTitle) contact.jobTitle = inputs.jobTitle;
    if (inputs.department) contact.department = inputs.department;
    if (inputs.personalNotes) contact.personalNotes = inputs.personalNotes;

    if (inputs.emailAddresses) {
      contact.emailAddresses = inputs.emailAddresses.map(e => ({
        address: e.address,
        name: e.name || e.address,
      }));
    }

    if (inputs.businessPhones) contact.businessPhones = inputs.businessPhones;
    if (inputs.homePhones) contact.homePhones = inputs.homePhones;
    if (inputs.mobilePhone) contact.mobilePhone = inputs.mobilePhone;
    if (inputs.businessAddress) contact.businessAddress = inputs.businessAddress;

    const endpoint = inputs.folderId
      ? `/me/contactFolders/${encodeURIComponent(inputs.folderId)}/contacts`
      : '/me/contacts';

    return this.post(endpoint, ctx.log, { body: contact });
  }

  async updateContact(inputs: { contactId: string; folderId?: string } & ContactInputs, ctx: RunContext): Promise<unknown> {
    const updates: Record<string, unknown> = {};

    if (inputs.givenName !== undefined) updates.givenName = inputs.givenName;
    if (inputs.surname !== undefined) updates.surname = inputs.surname;
    if (inputs.displayName !== undefined) updates.displayName = inputs.displayName;
    if (inputs.companyName !== undefined) updates.companyName = inputs.companyName;
    if (inputs.jobTitle !== undefined) updates.jobTitle = inputs.jobTitle;
    if (inputs.department !== undefined) updates.department = inputs.department;
    if (inputs.personalNotes !== undefined) updates.personalNotes = inputs.personalNotes;

    if (inputs.emailAddresses) {
      updates.emailAddresses = inputs.emailAddresses.map(e => ({
        address: e.address,
        name: e.name || e.address,
      }));
    }

    if (inputs.businessPhones) updates.businessPhones = inputs.businessPhones;
    if (inputs.homePhones) updates.homePhones = inputs.homePhones;
    if (inputs.mobilePhone !== undefined) updates.mobilePhone = inputs.mobilePhone;
    if (inputs.businessAddress) updates.businessAddress = inputs.businessAddress;

    const endpoint = inputs.folderId
      ? `/me/contactFolders/${encodeURIComponent(inputs.folderId)}/contacts/${encodeURIComponent(inputs.contactId)}`
      : `/me/contacts/${encodeURIComponent(inputs.contactId)}`;

    return this.patch(endpoint, ctx.log, { body: updates });
  }

  async deleteContact(inputs: { contactId: string; folderId?: string }, ctx: RunContext): Promise<{ success: boolean }> {
    const endpoint = inputs.folderId
      ? `/me/contactFolders/${encodeURIComponent(inputs.folderId)}/contacts/${encodeURIComponent(inputs.contactId)}`
      : `/me/contacts/${encodeURIComponent(inputs.contactId)}`;
    await this.delete(endpoint, ctx.log);
    return { success: true };
  }

  async getContactFolders(ctx: RunContext): Promise<unknown[]> {
    const result = await this.get<{ value: unknown[] }>('/me/contactFolders', ctx.log);
    return result.value || [];
  }

  // ============= User Profile =============

  async getMyProfile(ctx: RunContext): Promise<unknown> {
    return this.get('/me', ctx.log);
  }

  // ============= Generic HTTP Request =============

  async httpRequest(inputs: { method: string; uri: string; body?: unknown; headers?: Record<string, string> }, ctx: RunContext): Promise<unknown> {
    return this.request(
      inputs.method.toUpperCase(),
      inputs.uri,
      ctx.log,
      { body: inputs.body, headers: inputs.headers }
    );
  }
}

export default Office365Connector;

// Export metadata for language service
export { office365Metadata, office365Scopes } from './metadata.js';
