import { z } from 'zod';
import {
  ChartSpecSchema,
  ColumnMetaSchema,
  PipelineStageSchema,
  QueryResultSchema,
  RowSchema,
} from './pipeline.js';

// ---------------------------------------------------------------------------
//  Auth
// ---------------------------------------------------------------------------

/** Role a user holds within an organization. */
export const UserRoleSchema = z.enum(['owner', 'admin', 'member']);
export type UserRole = z.infer<typeof UserRoleSchema>;

// Input normalization: trim whitespace at the validation boundary so a stray
// leading/trailing space (a common copy-paste artifact) can never reach a host,
// email, name, etc. Secrets are passed to external systems verbatim — a space
// could be significant in an external credential — so those keys are NOT trimmed.
const SECRET_KEYS = new Set([
  'password', 'apikey', 'api_key', 'clientsecret', 'client_secret', 'token', 'secret', 'serviceaccountjson',
]);
/** A string map whose keys and non-secret values are trimmed on parse. */
const trimmedRecord = z.record(z.string(), z.string()).transform((r) => {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(r)) {
    const key = k.trim();
    out[key] = SECRET_KEYS.has(key.toLowerCase()) ? v : v.trim();
  }
  return out;
});

export const UserSchema = z.object({
  id: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  /** The user's role in the active organization. */
  role: UserRoleSchema,
  active: z.boolean(),
});
export type User = z.infer<typeof UserSchema>;

/** Summary of an organization the user belongs to. */
export const OrgSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  role: UserRoleSchema,
});
export type OrgSummary = z.infer<typeof OrgSummarySchema>;

export const LoginRequestSchema = z.object({
  email: z.string().trim().email('Enter a valid email'),
  password: z.string().min(1, 'Password is required'),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** Public self-serve signup (cloud): creates an organization + owner. */
export const SignupRequestSchema = z.object({
  organizationName: z.string().trim().min(2, 'Organization name is required'),
  email: z.string().trim().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  name: z.string().trim().optional(),
});
export type SignupRequest = z.infer<typeof SignupRequestSchema>;

/** First-run setup (self-hosted): create the first admin + organization. */
export const SetupRequestSchema = SignupRequestSchema;
export type SetupRequest = z.infer<typeof SetupRequestSchema>;

/** Admin invites a member into the current organization. */
export const InviteRequestSchema = z.object({
  email: z.string().trim().email(),
  role: UserRoleSchema.default('member'),
});
export type InviteRequest = z.infer<typeof InviteRequestSchema>;

/** Invitee accepts an invitation and sets their password. */
export const AcceptInviteRequestSchema = z.object({
  token: z.string().trim().min(1),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  name: z.string().trim().optional(),
});
export type AcceptInviteRequest = z.infer<typeof AcceptInviteRequestSchema>;

// ---------------------------------------------------------------------------
//  Bring-your-own LLM — a per-org chat-model override (any OpenAI-compatible
//  endpoint). Unset → the org uses the instance default. Embeddings are not
//  overridable (the vector dimension is fixed instance-wide).
// ---------------------------------------------------------------------------

/** Admin view of the org's LLM override — never includes the API key. */
export const LlmConfigSchema = z.object({
  enabled: z.boolean(),
  baseUrl: z.string().nullable(),
  chatModel: z.string().nullable(),
  /** Whether an API key is stored (the key itself is never sent). */
  hasKey: z.boolean(),
  /** The instance default chat model used when the override is off. */
  instanceModel: z.string(),
});
export type LlmConfig = z.infer<typeof LlmConfigSchema>;

/** Omit apiKey to keep the stored one; '' clears it. */
export const UpdateLlmConfigRequestSchema = z.object({
  enabled: z.boolean().optional(),
  baseUrl: z.string().trim().optional(),
  apiKey: z.string().optional(), // secret — not trimmed
  chatModel: z.string().trim().optional(),
});
export type UpdateLlmConfigRequest = z.infer<typeof UpdateLlmConfigRequestSchema>;

/** Result of a connectivity test against the configured (or provided) model. */
export const LlmTestResultSchema = z.object({
  ok: z.boolean(),
  model: z.string().optional(),
  reply: z.string().optional(),
  error: z.string().optional(),
});
export type LlmTestResult = z.infer<typeof LlmTestResultSchema>;

// ---------------------------------------------------------------------------
//  SSO — per-org OIDC. Email/password stays the default; SSO is opt-in per org.
// ---------------------------------------------------------------------------

/** Admin view of an org's SSO config — never includes the client secret. */
export const SsoConfigSchema = z.object({
  enabled: z.boolean(),
  enforced: z.boolean(),
  domain: z.string().nullable(),
  issuer: z.string().nullable(),
  clientId: z.string().nullable(),
  defaultRole: UserRoleSchema,
  /** Whether a client secret is stored (the secret itself is never sent). */
  hasSecret: z.boolean(),
});
export type SsoConfig = z.infer<typeof SsoConfigSchema>;

/** Admin update. Omit clientSecret to keep the stored one; '' clears it. */
export const UpdateSsoConfigRequestSchema = z.object({
  enabled: z.boolean().optional(),
  enforced: z.boolean().optional(),
  domain: z.string().trim().optional(),
  issuer: z.string().trim().optional(),
  clientId: z.string().trim().optional(),
  clientSecret: z.string().optional(), // secret — not trimmed
  defaultRole: UserRoleSchema.optional(),
});
export type UpdateSsoConfigRequest = z.infer<typeof UpdateSsoConfigRequestSchema>;

/** Login-page probe: given a work email, is SSO available for its domain? */
export const SsoLookupResponseSchema = z.object({
  available: z.boolean(),
  enforced: z.boolean(),
});
export type SsoLookupResponse = z.infer<typeof SsoLookupResponseSchema>;

export const MemberSchema = z.object({
  userId: z.string(),
  email: z.string(),
  name: z.string().nullable(),
  role: UserRoleSchema,
  /** Row-security attributes (e.g. {region:'East'}) referenced by row policies. */
  attributes: z.record(z.string(), z.string()).default({}),
  createdAt: z.string(),
});
export type Member = z.infer<typeof MemberSchema>;

/** Replace a member's row-security attributes (admin-only). */
export const UpdateUserAttributesRequestSchema = z.object({
  attributes: trimmedRecord,
});
export type UpdateUserAttributesRequest = z.infer<typeof UpdateUserAttributesRequestSchema>;

/** Change a member's role within the active org (admin; owner for owner changes). */
export const UpdateMemberRoleRequestSchema = z.object({
  role: UserRoleSchema,
});
export type UpdateMemberRoleRequest = z.infer<typeof UpdateMemberRoleRequestSchema>;

/** Today's ask usage vs. the org's effective daily limits (0 = unlimited). */
export const UsageResponseSchema = z.object({
  ok: z.boolean(),
  message: z.string().optional(),
  usage: z.object({ questions: z.number(), costUsd: z.number() }),
  limits: z.object({ dailyQuestions: z.number(), dailyCostUsd: z.number() }),
});
export type UsageResponse = z.infer<typeof UsageResponseSchema>;

/** Owner-set per-org daily limit overrides (null clears → use instance default). */
export const SetOrgLimitsRequestSchema = z.object({
  dailyQuestions: z.number().int().min(0).nullable().optional(),
  dailyCostUsd: z.number().min(0).nullable().optional(),
});
export type SetOrgLimitsRequest = z.infer<typeof SetOrgLimitsRequestSchema>;

// ---------------------------------------------------------------------------
//  Scheduled reports — deliver a dashboard as an email digest on a cadence.
// ---------------------------------------------------------------------------

export const ScheduleFrequencySchema = z.enum(['daily', 'weekdays', 'weekly']);
export type ScheduleFrequency = z.infer<typeof ScheduleFrequencySchema>;

export const ScheduleSchema = z.object({
  id: z.string(),
  name: z.string(),
  dashboardId: z.string(),
  frequency: ScheduleFrequencySchema,
  hour: z.number(),
  minute: z.number(),
  weekday: z.number().nullable(),
  timezone: z.string(),
  recipients: z.array(z.string()),
  enabled: z.boolean(),
  ownerEmail: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  lastStatus: z.string().nullable(),
  nextRunAt: z.string().nullable(),
});
export type Schedule = z.infer<typeof ScheduleSchema>;
export const SchedulesResponseSchema = z.object({ schedules: z.array(ScheduleSchema) });
export type SchedulesResponse = z.infer<typeof SchedulesResponseSchema>;

export const CreateScheduleRequestSchema = z.object({
  dashboardId: z.string().trim().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  frequency: ScheduleFrequencySchema.default('daily'),
  hour: z.number().int().min(0).max(23).default(8),
  minute: z.number().int().min(0).max(59).default(0),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  timezone: z.string().trim().min(1).default('UTC'),
  recipients: z.array(z.string().trim().email()).default([]),
});
export type CreateScheduleRequest = z.infer<typeof CreateScheduleRequestSchema>;

export const UpdateScheduleRequestSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  frequency: ScheduleFrequencySchema.optional(),
  hour: z.number().int().min(0).max(23).optional(),
  minute: z.number().int().min(0).max(59).optional(),
  weekday: z.number().int().min(0).max(6).nullable().optional(),
  timezone: z.string().trim().min(1).optional(),
  recipients: z.array(z.string().trim().email()).optional(),
  enabled: z.boolean().optional(),
});
export type UpdateScheduleRequest = z.infer<typeof UpdateScheduleRequestSchema>;

/** Direct member creation (legacy admin path; invitations are preferred). */
export const CreateUserRequestSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  name: z.string().trim().optional(),
  role: UserRoleSchema.default('member'),
});
export type CreateUserRequest = z.infer<typeof CreateUserRequestSchema>;

// ---------------------------------------------------------------------------
//  Requests
// ---------------------------------------------------------------------------

/** POST /api/ask — submit a natural-language question. */
export const AskRequestSchema = z.object({
  question: z.string().trim().min(3, 'Question is too short').max(1000, 'Question is too long'),
  /** Optional: force a specific data source. If omitted, the router picks one. */
  sourceId: z.string().trim().optional(),
  /** Conversation to append to. Omit to start a new one (the server creates it). */
  conversationId: z.string().uuid().optional(),
});
export type AskRequest = z.infer<typeof AskRequestSchema>;

// ---------------------------------------------------------------------------
//  Conversations (persistent chat history)
// ---------------------------------------------------------------------------

export const ConversationSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  updatedAt: z.string(),
});
export type ConversationSummary = z.infer<typeof ConversationSummarySchema>;

export const ConversationsResponseSchema = z.object({
  conversations: z.array(ConversationSummarySchema),
});
export type ConversationsResponse = z.infer<typeof ConversationsResponseSchema>;

export const ConversationMessageSchema = z.object({
  question: z.string(),
  /** The stored answer. Null only for a legacy/partial row. */
  result: QueryResultSchema.nullable(),
});
export type ConversationMessage = z.infer<typeof ConversationMessageSchema>;

export const ConversationDetailSchema = z.object({
  id: z.string(),
  title: z.string(),
  messages: z.array(ConversationMessageSchema),
});
export type ConversationDetail = z.infer<typeof ConversationDetailSchema>;

// ---------------------------------------------------------------------------
//  Audit log (governance) — GET /api/audit
// ---------------------------------------------------------------------------

export const AuditDecisionSchema = z.enum(['answered', 'chat', 'blocked', 'error']);
export type AuditDecision = z.infer<typeof AuditDecisionSchema>;

export const AuditEntrySchema = z.object({
  id: z.string(),
  createdAt: z.string(),
  userEmail: z.string().nullable(),
  question: z.string(),
  sourceName: z.string().nullable(),
  engine: z.string().nullable(),
  generatedQuery: z.string().nullable(),
  decision: AuditDecisionSchema,
  detail: z.string().nullable(),
  rowCount: z.number().nullable(),
  costUsd: z.number().nullable(),
  latencyMs: z.number().nullable(),
});
export type AuditEntry = z.infer<typeof AuditEntrySchema>;

export const AuditResponseSchema = z.object({
  entries: z.array(AuditEntrySchema),
});
export type AuditResponse = z.infer<typeof AuditResponseSchema>;

/** Aggregate usage over a recent window — the admin analytics view. */
export const UsageStatsSchema = z.object({
  days: z.number(),
  totals: z.object({
    total: z.number(),
    answered: z.number(),
    blocked: z.number(),
    errored: z.number(),
    chat: z.number(),
    costUsd: z.number(),
    avgLatencyMs: z.number(),
  }),
  byUser: z.array(z.object({ userEmail: z.string().nullable(), count: z.number(), costUsd: z.number() })),
  bySource: z.array(z.object({ sourceName: z.string(), count: z.number() })),
  byDay: z.array(z.object({ day: z.string(), count: z.number() })),
});
export type UsageStats = z.infer<typeof UsageStatsSchema>;

// ---------------------------------------------------------------------------
//  Accuracy tests (evals) — /api/evals
// ---------------------------------------------------------------------------

export const EvalStatusSchema = z.enum(['pending', 'pass', 'fail', 'error']);
export type EvalStatus = z.infer<typeof EvalStatusSchema>;

/** A saved accuracy test (list view — the confirmed rows are not returned). */
export const EvalCaseSchema = z.object({
  id: z.string(),
  sourceId: z.string().nullable(),
  sourceName: z.string().nullable(),
  question: z.string(),
  expectedRowCount: z.number(),
  lastStatus: EvalStatusSchema,
  lastNote: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  createdByEmail: z.string().nullable(),
  createdAt: z.string(),
});
export type EvalCase = z.infer<typeof EvalCaseSchema>;

/** Confirm an answer as correct — saved as a golden test. */
export const CreateEvalRequestSchema = z.object({
  question: z.string().min(1),
  sourceId: z.string().nullable().optional(),
  sourceName: z.string().nullable().optional(),
  columns: z.array(z.string()),
  rows: z.array(RowSchema),
});
export type CreateEvalRequest = z.infer<typeof CreateEvalRequestSchema>;

export const EvalsResponseSchema = z.object({ cases: z.array(EvalCaseSchema) });
export type EvalsResponse = z.infer<typeof EvalsResponseSchema>;

export const EvalRunResponseSchema = z.object({
  passed: z.number(),
  total: z.number(),
  cases: z.array(EvalCaseSchema),
});
export type EvalRunResponse = z.infer<typeof EvalRunResponseSchema>;

/** POST /api/sources/:id/reindex — re-introspect + re-embed a source's schema. */
export const ReindexParamsSchema = z.object({
  id: z.string().min(1),
});
export type ReindexParams = z.infer<typeof ReindexParamsSchema>;

// ---------------------------------------------------------------------------
//  Data-source registry (GET /api/sources)
// ---------------------------------------------------------------------------

/** Connector id backing a data source (e.g. "postgres", "mongodb", "sqlite", …). */
export const EngineSchema = z.string();
export type Engine = z.infer<typeof EngineSchema>;

/** Governed access scope for non-admin members (enforced at validation). */
export const RowRuleSchema = z.object({
  table: z.string(),
  column: z.string(),
  attribute: z.string(),
});
export type RowRule = z.infer<typeof RowRuleSchema>;

export const AccessScopeSchema = z.object({
  tables: z.array(z.string()).optional(),
  deniedColumns: z.array(z.string()).optional(),
  /** Row-level security: filter a table's rows to the member's attribute value. */
  rowRules: z.array(RowRuleSchema).optional(),
});
export type AccessScope = z.infer<typeof AccessScopeSchema>;

/** Who can see/query a source: 'everyone' or 'admins' only. */
export const SourceVisibilitySchema = z.enum(['everyone', 'admins']);
export type SourceVisibility = z.infer<typeof SourceVisibilitySchema>;

export const DataSourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  engine: EngineSchema,
  /** Admin-authored notes describing the data and how it should be used. */
  instructions: z.string().nullable(),
  /** Connection string with any password masked — safe to show in the UI. */
  connectionSummary: z.string().nullable(),
  /** Member access scope (null = full access). */
  accessScope: AccessScopeSchema.nullable(),
  /** Who can see/query this source. */
  visibility: SourceVisibilitySchema,
  /** Number of schema chunks (tables/collections) currently embedded. */
  indexedChunks: z.number(),
  lastIndexedAt: z.string().nullable(),
});
export type DataSource = z.infer<typeof DataSourceSchema>;

export const ListSourcesResponseSchema = z.object({
  sources: z.array(DataSourceSchema),
});
export type ListSourcesResponse = z.infer<typeof ListSourcesResponseSchema>;

export const ReindexResponseSchema = z.object({
  sourceId: z.string(),
  indexedChunks: z.number(),
  /** Incremental breakdown — how many tables were (re)embedded vs skipped. */
  added: z.number(),
  updated: z.number(),
  unchanged: z.number(),
  removed: z.number(),
  tookMs: z.number(),
});
export type ReindexResponse = z.infer<typeof ReindexResponseSchema>;

// ---------------------------------------------------------------------------
//  Indexed-schema detail (GET /api/sources/:id/schema) — the admin trust view
// ---------------------------------------------------------------------------

export const IndexedColumnSchema = z.object({
  name: z.string(),
  dataType: z.string(),
  nullable: z.boolean(),
  isPrimaryKey: z.boolean(),
  /** "table.column" if this column is a foreign key, else null. */
  references: z.string().nullable(),
});
export type IndexedColumn = z.infer<typeof IndexedColumnSchema>;

export const IndexedTableSchema = z.object({
  name: z.string(),
  /** The AI-generated description that was embedded for retrieval. */
  description: z.string(),
  approxRowCount: z.number().nullable(),
  columns: z.array(IndexedColumnSchema),
});
export type IndexedTable = z.infer<typeof IndexedTableSchema>;

export const SchemaDetailResponseSchema = z.object({
  sourceId: z.string(),
  engine: EngineSchema,
  /** The AI-generated one-line summary used for routing. */
  sourceDescription: z.string().nullable(),
  lastIndexedAt: z.string().nullable(),
  tables: z.array(IndexedTableSchema),
});
export type SchemaDetailResponse = z.infer<typeof SchemaDetailResponseSchema>;

/** A connector type in the catalog (GET /api/connectors). */
export const ConnectorFieldSchema = z.object({
  key: z.string(),
  label: z.string(),
  type: z.enum(['text', 'password', 'number', 'boolean', 'textarea', 'file']),
  required: z.boolean().optional(),
  placeholder: z.string().optional(),
  help: z.string().optional(),
  default: z.string().optional(),
});
export const ConnectorSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.enum(['database', 'warehouse', 'file', 'api', 'document', 'custom']),
  mode: z.enum(['structured', 'document', 'api']),
  status: z.enum(['stable', 'beta', 'coming-soon']),
  description: z.string(),
  fields: z.array(ConnectorFieldSchema),
});
export type Connector = z.infer<typeof ConnectorSchema>;

/** Create/test a data source from the connection UI. */
export const CreateSourceRequestSchema = z.object({
  connectorId: z.string().trim(),
  name: z.string().trim().min(1, 'Give the source a name'),
  currency: z.string().trim().optional(),
  /** Admin-authored context about the data — used by the LLM for better answers. */
  instructions: z.string().trim().optional(),
  config: trimmedRecord.default({}),
});
export type CreateSourceRequest = z.infer<typeof CreateSourceRequestSchema>;

/** Edit an existing source's admin-editable fields. */
export const UpdateSourceRequestSchema = z.object({
  name: z.string().trim().min(1).optional(),
  currency: z.string().trim().optional(),
  instructions: z.string().trim().optional(),
  /** Set the governed access scope (null clears it → full access). */
  accessScope: AccessScopeSchema.nullable().optional(),
  /** Change who can see/query this source. */
  visibility: SourceVisibilitySchema.optional(),
});
export type UpdateSourceRequest = z.infer<typeof UpdateSourceRequestSchema>;

// ---------------------------------------------------------------------------
//  Metrics — admin-defined, authoritative definitions of a business concept
//  (e.g. "revenue") for one source, injected into query generation so the same
//  concept is computed the same way every time.
// ---------------------------------------------------------------------------

export const MetricSchema = z.object({
  id: z.number(),
  name: z.string(),
  description: z.string().nullable(),
  definition: z.string(),
  createdByEmail: z.string().nullable(),
  createdAt: z.string(),
});
export type Metric = z.infer<typeof MetricSchema>;

export const MetricsResponseSchema = z.object({ metrics: z.array(MetricSchema) });
export type MetricsResponse = z.infer<typeof MetricsResponseSchema>;

/** Create or replace a metric (unique per source + name). */
export const UpsertMetricRequestSchema = z.object({
  name: z.string().trim().min(1, 'Give the metric a name').max(80),
  description: z.string().trim().max(300).optional(),
  definition: z.string().trim().min(1, 'Describe how to compute it').max(2000),
});
export type UpsertMetricRequest = z.infer<typeof UpsertMetricRequestSchema>;

// ---------------------------------------------------------------------------
//  Dashboards — a saved grid of self-refreshing tiles. A tile is a saved
//  mini-conversation: a frozen query (re-run to refresh) plus a chat thread to
//  refine it. Visibility is per-owner ('private') or shared org-wide ('org').
// ---------------------------------------------------------------------------

export const DashboardVisibilitySchema = z.enum(['private', 'org']);
export type DashboardVisibility = z.infer<typeof DashboardVisibilitySchema>;

export const TileWidthSchema = z.enum(['sm', 'md', 'lg', 'xl']);
export type TileWidth = z.infer<typeof TileWidthSchema>;

/** How a tile renders: a single KPI 'number', a 'table', a 'chart', or 'text'. */
export const TilePresentationSchema = z.enum(['number', 'table', 'chart', 'text']);
export type TilePresentation = z.infer<typeof TilePresentationSchema>;

/** A tile's metadata (no live rows — those come from running/refreshing it). */
export const TileSchema = z.object({
  id: z.number(),
  dashboardId: z.number(),
  title: z.string(),
  question: z.string(),
  sourceId: z.string(),
  engine: z.string(),
  presentation: TilePresentationSchema,
  vegaSpec: z.string().nullable(),
  columns: z.array(ColumnMetaSchema).nullable(),
  width: TileWidthSchema,
  position: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Tile = z.infer<typeof TileSchema>;

export const DashboardSummarySchema = z.object({
  id: z.number(),
  title: z.string(),
  visibility: DashboardVisibilitySchema,
  ownerEmail: z.string().nullable(),
  isOwner: z.boolean(),
  tileCount: z.number(),
  updatedAt: z.string(),
});
export type DashboardSummary = z.infer<typeof DashboardSummarySchema>;

export const DashboardsResponseSchema = z.object({ dashboards: z.array(DashboardSummarySchema) });
export type DashboardsResponse = z.infer<typeof DashboardsResponseSchema>;

/** A dashboard with its tiles (metadata only; rows are fetched per tile). */
export const DashboardDetailSchema = DashboardSummarySchema.extend({
  tiles: z.array(TileSchema),
});
export type DashboardDetail = z.infer<typeof DashboardDetailSchema>;

export const CreateDashboardRequestSchema = z.object({
  title: z.string().trim().min(1, 'Give the dashboard a name').max(120),
  visibility: DashboardVisibilitySchema.optional(),
});
export type CreateDashboardRequest = z.infer<typeof CreateDashboardRequestSchema>;

export const UpdateDashboardRequestSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  visibility: DashboardVisibilitySchema.optional(),
});
export type UpdateDashboardRequest = z.infer<typeof UpdateDashboardRequestSchema>;

/** Add a tile by typing a fresh question (the builder path). */
export const AddTileRequestSchema = z.object({
  question: z.string().trim().min(1, 'Ask a question').max(1000),
  title: z.string().trim().max(120).optional(),
  width: TileWidthSchema.optional(),
});
export type AddTileRequest = z.infer<typeof AddTileRequestSchema>;

/** Pin an existing chat answer as a tile (references a stored turn). */
export const PinTileRequestSchema = z.object({
  conversationId: z.string().trim(),
  messageIndex: z.number().int().min(0),
  title: z.string().trim().max(120).optional(),
  width: TileWidthSchema.optional(),
});
export type PinTileRequest = z.infer<typeof PinTileRequestSchema>;

/** Edit a tile's presentation-only fields (not its query). */
export const UpdateTileRequestSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  width: TileWidthSchema.optional(),
  position: z.number().int().min(0).optional(),
});
export type UpdateTileRequest = z.infer<typeof UpdateTileRequestSchema>;

/** Refine a tile conversationally ("remove that column", "make it a bar chart"). */
export const TileChatRequestSchema = z.object({
  message: z.string().trim().min(1, 'Say what to change').max(1000),
});
export type TileChatRequest = z.infer<typeof TileChatRequestSchema>;

/** The live result of running/refreshing a tile. */
export const TileDataSchema = z.object({
  columns: z.array(ColumnMetaSchema),
  rows: z.array(RowSchema),
  vegaSpec: z.string().nullable(),
  narration: z.string().nullable(),
});
export type TileData = z.infer<typeof TileDataSchema>;

/** A tile-chat message (the refine thread). */
export const TileMessageSchema = z.object({
  id: z.number(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  createdAt: z.string(),
});
export type TileMessage = z.infer<typeof TileMessageSchema>;

// ---------------------------------------------------------------------------
//  Server-Sent Events streamed from POST /api/ask
//  Discriminated union on `type`; the client switches on it.
// ---------------------------------------------------------------------------

/** Emitted first: the conversation this message belongs to (created if new), so
 *  the client can adopt the id and refresh its history list. */
export const ConversationEventSchema = z.object({
  type: z.literal('conversation'),
  conversationId: z.string(),
  title: z.string(),
});

/** Emitted once, early: how this message is being answered. Lets the UI adapt
 *  before any rows arrive (chat vs table vs prose vs chart, and any download). */
export const ModeEventSchema = z.object({
  type: z.literal('mode'),
  kind: z.enum(['data', 'chat']),
  presentation: z.enum(['table', 'text', 'chart']),
  download: z.enum(['none', 'csv', 'excel']).default('none'),
});

/** A pipeline stage started or finished (drives the progress UI). */
export const StageEventSchema = z.object({
  type: z.literal('stage'),
  stage: PipelineStageSchema,
  status: z.enum(['start', 'end']),
  detail: z.string().optional(),
});

/** The (possibly intermediate) SQL the LLM produced, per attempt. */
export const SqlEventSchema = z.object({
  type: z.literal('sql'),
  sql: z.string(),
  attempt: z.number(),
});

/** Which source(s) the planner chose. `engine` is "postgres" | "mongodb" |
 *  "federated" (a cross-source query). */
export const RouteEventSchema = z.object({
  type: z.literal('route'),
  sourceId: z.string(),
  sourceName: z.string(),
  engine: z.string(),
});

/** Partial rows preview as soon as execution succeeds (before narration). */
export const RowsEventSchema = z.object({
  type: z.literal('rows'),
  columns: z.array(ColumnMetaSchema),
  rows: z.array(RowSchema),
  rowCount: z.number(),
  chart: ChartSpecSchema.nullable(),
  /** True if the user's question explicitly asked for a chart/visualization. */
  chartRequested: z.boolean(),
});

/** Streaming tokens of the natural-language summary. */
export const NarrationDeltaEventSchema = z.object({
  type: z.literal('narration'),
  delta: z.string(),
});

/** Terminal success event carrying the complete result. */
export const ResultEventSchema = z.object({
  type: z.literal('result'),
  result: QueryResultSchema,
});

/** Terminal failure event. */
export const ErrorEventSchema = z.object({
  type: z.literal('error'),
  message: z.string(),
  stage: PipelineStageSchema.optional(),
});

export const StreamEventSchema = z.discriminatedUnion('type', [
  ConversationEventSchema,
  ModeEventSchema,
  StageEventSchema,
  SqlEventSchema,
  RouteEventSchema,
  RowsEventSchema,
  NarrationDeltaEventSchema,
  ResultEventSchema,
  ErrorEventSchema,
]);
export type StreamEvent = z.infer<typeof StreamEventSchema>;

/** Convenience: the SSE `event:` name we use for all pipeline messages. */
export const SSE_EVENT_NAME = 'message' as const;
