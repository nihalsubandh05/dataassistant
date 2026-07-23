import { MongoEngine } from './mongodb.js';
import { registerConnector, type ConnectorPlugin } from './plugin.js';
import { PostgresEngine } from './postgres.js';
import { SqliteConnector } from './sqlite.js';

const enc = (v: string) => encodeURIComponent(v ?? '');

/**
 * The built-in connector catalog. Sources with a `create` are runnable today;
 * the rest are first-class catalog entries (with real config forms) that the UI
 * lists and that are wired to implement — "connect anything" is a plugin, not a
 * rewrite. Adding one is: register a plugin + supply a runtime connector.
 */
const CONNECTORS: ConnectorPlugin[] = [
  // ---------------------------------------------------------------- databases
  {
    id: 'postgres',
    name: 'PostgreSQL',
    category: 'database',
    mode: 'structured',
    status: 'stable',
    description: 'Query a PostgreSQL database in natural language. Connect a read-only role.',
    fields: [
      { key: 'host', label: 'Host', type: 'text', required: true, placeholder: 'db.example.com' },
      { key: 'port', label: 'Port', type: 'number', default: '5432' },
      { key: 'database', label: 'Database', type: 'text', required: true },
      { key: 'username', label: 'Username (read-only role)', type: 'text', required: true },
      { key: 'password', label: 'Password', type: 'password', required: true },
      { key: 'sslmode', label: 'SSL', type: 'boolean', help: 'Require TLS' },
    ],
    buildConnectionString: (v) =>
      `postgres://${enc(v.username!)}:${enc(v.password!)}@${v.host}:${v.port || '5432'}/${v.database}` +
      (v.sslmode === 'true' ? '?sslmode=require' : ''),
    create: (source) => new PostgresEngine(source),
  },
  {
    id: 'mongodb',
    name: 'MongoDB',
    category: 'database',
    mode: 'structured',
    status: 'stable',
    description: 'Query a MongoDB database with generated aggregation pipelines. Use a read-only user.',
    fields: [
      { key: 'host', label: 'Host', type: 'text', required: true },
      { key: 'port', label: 'Port', type: 'number', default: '27017' },
      { key: 'database', label: 'Database', type: 'text', required: true },
      { key: 'username', label: 'Username (read-only)', type: 'text', required: true },
      { key: 'password', label: 'Password', type: 'password', required: true },
      { key: 'authSource', label: 'Auth source', type: 'text', default: 'admin' },
    ],
    buildConnectionString: (v) =>
      `mongodb://${enc(v.username!)}:${enc(v.password!)}@${v.host}:${v.port || '27017'}/${v.database}` +
      `?authSource=${v.authSource || 'admin'}`,
    create: (source) => new MongoEngine(source),
  },
  {
    id: 'sqlite',
    name: 'SQLite',
    category: 'database',
    mode: 'structured',
    status: 'stable',
    description: 'Query a SQLite database file. Opened read-only.',
    fields: [{ key: 'path', label: 'Database file path', type: 'text', required: true, placeholder: '/data/app.db' }],
    buildConnectionString: (v) => `sqlite:${v.path}`,
    create: (source) => new SqliteConnector(source),
  },
  {
    id: 'postgres-compatible',
    name: 'Postgres-compatible (Redshift, CockroachDB, Timescale…)',
    category: 'database',
    mode: 'structured',
    status: 'beta',
    description: 'Any database that speaks the PostgreSQL wire protocol. Paste a read-only connection URL.',
    fields: [
      { key: 'connectionUrl', label: 'Connection URL', type: 'text', required: true, placeholder: 'postgres://user:pass@host:5439/db' },
    ],
    buildConnectionString: (v) => v.connectionUrl!,
    create: (source) => new PostgresEngine(source),
  },
  {
    id: 'mysql',
    name: 'MySQL / MariaDB',
    category: 'database',
    mode: 'structured',
    status: 'coming-soon',
    description: 'Query a MySQL or MariaDB database. Uses the shared SQL pipeline.',
    fields: [
      { key: 'host', label: 'Host', type: 'text', required: true },
      { key: 'port', label: 'Port', type: 'number', default: '3306' },
      { key: 'database', label: 'Database', type: 'text', required: true },
      { key: 'username', label: 'Username (read-only)', type: 'text', required: true },
      { key: 'password', label: 'Password', type: 'password', required: true },
    ],
  },

  // ---------------------------------------------------------------- warehouses
  {
    id: 'snowflake',
    name: 'Snowflake',
    category: 'warehouse',
    mode: 'structured',
    status: 'coming-soon',
    description: 'Query a Snowflake warehouse with generated SQL.',
    fields: [
      { key: 'account', label: 'Account', type: 'text', required: true },
      { key: 'warehouse', label: 'Warehouse', type: 'text', required: true },
      { key: 'database', label: 'Database', type: 'text', required: true },
      { key: 'schema', label: 'Schema', type: 'text', default: 'PUBLIC' },
      { key: 'username', label: 'Username', type: 'text', required: true },
      { key: 'password', label: 'Password', type: 'password', required: true },
    ],
  },
  {
    id: 'bigquery',
    name: 'Google BigQuery',
    category: 'warehouse',
    mode: 'structured',
    status: 'coming-soon',
    description: 'Query a BigQuery dataset with generated SQL.',
    fields: [
      { key: 'projectId', label: 'Project ID', type: 'text', required: true },
      { key: 'dataset', label: 'Dataset', type: 'text', required: true },
      { key: 'serviceAccountJson', label: 'Service account JSON', type: 'textarea', required: true },
    ],
  },
  {
    id: 'databricks',
    name: 'Databricks',
    category: 'warehouse',
    mode: 'structured',
    status: 'coming-soon',
    description: 'Query a Databricks SQL warehouse.',
    fields: [
      { key: 'host', label: 'Server hostname', type: 'text', required: true },
      { key: 'httpPath', label: 'HTTP path', type: 'text', required: true },
      { key: 'token', label: 'Access token', type: 'password', required: true },
    ],
  },

  // ------------------------------------------------------------------- files
  {
    id: 'files',
    name: 'Files — CSV, Excel, Parquet',
    category: 'file',
    mode: 'structured',
    status: 'coming-soon',
    description: 'Upload a spreadsheet or data file and query it in SQL (via an embedded engine).',
    fields: [{ key: 'file', label: 'File (.csv, .xlsx, .parquet)', type: 'file', required: true }],
  },
  {
    id: 'google-sheets',
    name: 'Google Sheets',
    category: 'file',
    mode: 'structured',
    status: 'coming-soon',
    description: 'Connect a Google Sheet and ask questions about it.',
    fields: [{ key: 'shareUrl', label: 'Share URL', type: 'text', required: true }],
  },

  // -------------------------------------------------------------------- api
  {
    id: 'rest-api',
    name: 'REST API',
    category: 'api',
    mode: 'api',
    status: 'coming-soon',
    description: 'Pull data from your own read-only API endpoints. The model fills in parameters; only GET calls are allowed.',
    fields: [
      { key: 'baseUrl', label: 'Base URL', type: 'text', required: true, placeholder: 'https://api.example.com' },
      { key: 'authHeader', label: 'Authorization header', type: 'password', help: 'Optional, e.g. Bearer …' },
      { key: 'openapiUrl', label: 'OpenAPI spec URL', type: 'text', help: 'Optional — describes available endpoints' },
    ],
  },

  // -------------------------------------------------------------- documents
  {
    id: 'documents',
    name: 'Documents — PDF, DOCX, TXT',
    category: 'document',
    mode: 'document',
    status: 'coming-soon',
    description: 'Ask questions across unstructured documents. Answered by retrieval over the text, not a query.',
    fields: [{ key: 'files', label: 'Documents', type: 'file', required: true }],
  },

  // ---------------------------------------------------------------- custom
  {
    id: 'custom-connector',
    name: 'Custom connector (your own plugin)',
    category: 'custom',
    mode: 'structured',
    status: 'coming-soon',
    description:
      'Bring any source. Self-hosted: drop a module that implements the connector interface. Cloud: define a read-only source via config (a sandboxed custom connector is on the roadmap).',
    fields: [
      { key: 'name', label: 'Source name', type: 'text', required: true },
      { key: 'config', label: 'Connector config (JSON)', type: 'textarea' },
    ],
  },
];

for (const c of CONNECTORS) registerConnector(c);
