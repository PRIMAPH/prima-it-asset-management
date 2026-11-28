# PRIMA SQL injection and database hardening audit

Audit date: 2026-11-18. Scope: `server.js`, every JavaScript service, authentication/session checks, all API route registrations, and the separate Python analytics service. Frontend files, database schemas, migrations and credentials were not changed by this work. Pre-existing workspace changes were preserved.

## Source backup

Before editing, the current `server.js`, `package.json`, entire `services` directory and Python entry point were copied to `.cache/security-backup-20261118-091742/`. `manifest.json` records SHA-256 hashes. This ignored local directory contains source only, not `.env`, certificates, database exports or application records. Keep this backup locally; restore individual files carefully because it includes the user's pre-existing work.

## Findings and changes

| Finding | Protection |
| --- | --- |
| Existing value placeholders used mysql2 `query()`, which formats values into SQL text. Several endpoints accepted unexpected object/array values, and optional body fields were not consistently typed. Object expansion and dependence on SQL escaping were unnecessary risks. | `services/database-security.js` preserves the existing query interface but sends every parameter array through mysql2 `execute()`. Values are transmitted separately from SQL. Unexpected objects, nested arrays, functions and non-finite numbers are rejected. Optional undefined values retain the previous NULL behavior. Strings, dates, buffers, booleans and finite numbers remain supported. |
| Raw database errors were included in many JSON responses, including health/login; some failures occurred before route-level catches. | Pool acquisition, queries and transaction operations replace driver errors with a generic error, retaining only conflict codes needed by existing business rules. HTTP error responses strip diagnostic properties, replace server-error messages, and handle rejected async routes, parser and upload errors centrally. Python analytics errors are generic too. |
| Several numeric filters and identifiers relied on coercion, and duplicate query fields, malformed pagination and unexpected body shapes were not consistently rejected. | Shared validation checks query scalar types/lengths, date filters, pagination, reference IDs, costs, dates, supported arrays and scalar request-body fields. Route IDs require safe positive decimal integers. Employee business codes remain text on employee/user APIs. Inventory socket IDs receive the same strict numeric syntax. Existing module-specific validation remains in place. |
| Backup restore validated table/column structure but not each cell's type. | Cells must be null or scalar strings, booleans or finite numbers before restore starts deleting/inserting. Binary cells still decode from base64. |
| Multiple-statement policy was implicit. | The application pool explicitly sets `multipleStatements: false`, uses utf8mb4, caps queued connections at 100 and cached prepared statements at 256 per connection. |
| No common request throttling/header layer. | In-memory per-IP limits: 1,200 API requests/minute, 30 login attempts/15 minutes, and 30 combined backup import/export and audit-clear requests/15 minutes. Static files and Socket.IO transport are not throttled by the API limiter. Expired buckets are removed; maps are bounded. Responses include Retry-After when limited. |
| Python analytics had literal root/empty-password connection defaults and returned driver messages. | Connection settings now honor DB_HOST, DB_USER, DB_PASSWORD and DB_NAME environment variables. Legacy defaults remain for compatibility; no account or credential was changed. |
| Stored SMTP errors could expose infrastructure details in settings and audit views. | New failure records use generic messages, and the public settings projection hides old raw last_error text. Historical audit data is not rewritten. |

No direct concatenation of request values into SQL syntax was found in the audited runtime paths. This is a source-review result, not proof that every future change is safe. No new dependency was added. Input escaping or a blacklist of SQL words is not used as the injection defense: `O'Brien`, Unicode and malicious-looking strings remain valid text values when the field allows text.

## Module and dynamic-SQL review

| Module | Review outcome |
| --- | --- |
| Login, account/session authentication, user management | Username, account IDs and writes use bound values; login types/lengths are checked before database access. Existing roles, last-admin rules, password hashing and session invalidation are preserved. |
| Employees and custodians | Searches and reference IDs remain bound. Employee business codes are not confused with numeric primary keys. The foreign-key dependency query obtains schema/table/column names from information_schema; its single identifier-placeholder template now validates those identifiers and prepares the remaining business-code value. |
| Assets and allocation | Search/filter values, creation retry tokens, counter allocation and writes use bound values. Transactions and allocation/assignment services are unchanged. |
| Inventory and scanner | Scope tables come from the existing fixed Department/Location/Category/Custodian mapping, after scope enum validation. Snapshot WHERE fragments are fixed server strings. Asset tags and scan codes remain text parameters. Socket joins validate IDs. |
| Assignments, returns and employee archival | Existing transactional state changes, locking, availability checks and history writes are retained; all value arrays use prepared execution. |
| Maintenance and repairs, including legacy update | SQL clauses and ordering are fixed. Values are bound through the shared adapter; malformed IDs/costs/dates are rejected. |
| Disposal and clearance | IN lists contain generated `?` placeholders only, with normalized asset IDs in separate arrays. Filters and mutations remain parameterized. |
| Reports, PDF generation and email exports | WHERE clauses are assembled only from fixed literals; searches and names are bound. ORDER BY clauses are fixed. The SQL changes do not alter PDF HTML generation. |
| Employee/asset file imports | Existing row conversion, validation, duplicate reporting and transactions remain; database writes now use execute. Multipart text fields are validated after parsing. |
| Backup export/restore | Table and column allowlists come from live database metadata. Uploaded tables/columns must exactly match this allowlist. Identifier syntax checks supplement the allowlist. Row placeholders are generated from column counts; uploaded values never become SQL syntax. No backup import was executed during testing. |
| Asset image updates | The update-column list contains only fixed asset_image/receipt_image assignments. Multipart text fields are validated after parsing. |
| Audit logs and settings | Filters are bound, pagination is validated, and ordering is fixed. User-supplied sort identifiers/directions are rejected because existing APIs offer no dynamic sorting. Report-settings startup DDL is static. |
| Python analytics | All seven SQL statements are static; no request value enters SQL. Its service authentication/network exposure requires separate operational review. |

## Headers and compatibility

Responses set nosniff, SAMEORIGIN framing, strict-origin-when-cross-origin referrer policy and a CSP restricting object embedding, base URLs and framing. HTTPS responses also set HSTS for one year. Express's identifying header is disabled. CSP deliberately does not introduce script-src or camera restrictions that could break current inline code, external libraries, scanning, print frames or PDF flows. This is a compatibility-focused policy, not a complete XSS policy.

Malformed inputs now return 400, overloaded clients 429, and server failures use generic messages without the former raw `error` field. These intentional security changes mean exact behavior for invalid/error requests is not preserved. Valid APIs and business rules are intended to remain compatible; see testing limits below.

## Deployment recommendations — not executed

1. Create a dedicated runtime MySQL account restricted to the application host and application schema. Normally grant only SELECT, INSERT, UPDATE and DELETE on application tables. Never give the runtime account global privileges, GRANT OPTION, FILE, SUPER, CREATE USER, DROP or access to unrelated schemas. Verify effective grants with the DBA; this audit did not query or change account grants.
2. `ensureReportEmailSettingsTable()` currently issues CREATE TABLE IF NOT EXISTS at startup. A strictly DML-only account needs this bootstrap moved to the deployment/migration process before removing CREATE. Until that is done, use a narrowly scoped CREATE grant for that one table rather than granting global DDL. Existing migrations require a separate migration identity. No schema/bootstrap behavior was changed here.
3. Backup import/export requires broad DML access to tables in the selected schema, so use a dedicated application-only schema. Keep administrative restore behind its existing administrator/password checks. It intentionally replaces data when invoked by an administrator; this feature was preserved and was not exercised against application data.
4. Require encrypted, certificate-verified MySQL transport for remote hosts and restrict MySQL access with host/firewall rules. Configure and test CA trust explicitly with the DBA; TLS and credentials were not changed automatically.
5. Set strong SESSION_SECRET and SETTINGS_ENCRYPTION_KEY values. Existing development fallbacks remain and are unsafe production configuration. Key rotation must account for encrypted saved SMTP settings and existing sessions; do not rotate blindly.
6. The rate limiter is per process, keyed by the direct client IP. For multiple workers, add a shared limiter or gateway limit. For a reverse proxy, configure only known trusted proxy addresses; do not enable unrestricted trust proxy. Shared NAT/proxy traffic shares the limit. Tune limits from observed scanner usage before deployment.
7. Restrict the Python analytics listener to trusted callers or provide gateway authentication. It retains its prior API design and does not acquire Express authentication automatically. Export DB_* variables into that process; it does not load Node's dotenv file itself.
8. Historical audit records may contain earlier SMTP failure text. They were not rewritten because the task prohibits production-data changes. Review their access/retention separately. Dependencies were not upgraded or subjected to an external CVE audit in this SQL-focused task.

## Verification

Files changed by this security task:

- `server.js`: install the database/HTTP boundaries, explicit connection policy, multipart validation, backup-cell validation, strict inventory IDs and generic stored SMTP failures.
- `services/database-security.js`: new prepared-execution adapter and driver-error boundary.
- `services/http-security.js`: new validation, headers, throttling and final error handler.
- `python-service/main.py`: environment-based database configuration and generic analytics errors.
- `package.json`, `scripts/test-offline.cjs`, `tests/helpers/no-database.cjs`: safe offline test commands and connection guard.
- `tests/sql-injection.test.cjs`, `tests/sql-injection-mysql.test.cjs`: new security regression suites.
- `tests/asset-edit.test.cjs`: supply the new validation middleware to the existing VM test fixture; assertions and business behavior are unchanged. This test file was also backed up before editing.
- `docs/database-security.md`: this audit, operational recommendations and results.

`npm test` runs the existing offline/backend/browser suites plus security regressions. A preload blocks real mysql2 connections, removes RUN_*TEST opt-ins, and excludes two older tests that otherwise connect automatically. Do not use an unqualified `node --test tests/*.test.cjs` against an environment with production credentials: several pre-existing integration tests access the configured database.

`npm run test:security` runs the offline security suite. It covers malicious-looking strings, Unicode, apostrophes, typed parameters, pool and transaction execution, error secrecy, metadata identifiers, backup shape/cells, malformed HTTP inputs, throttling, headers and real Express route registration with database/scheduler infrastructure replaced.

The opt-in `RUN_SECURITY_MYSQL_TEST=1 node --test tests/sql-injection-mysql.test.cjs` test accepts localhost only, selects no database, and runs only literal SELECT statements. It never reads or writes application tables. It verifies binary parameter transport, equality comparisons, LIMIT/OFFSET and multi-statement refusal against real MySQL.

Final results:

| Check | Result |
| --- | --- |
| Offline security regression suite | 6 passed, 0 failed. |
| Real local MySQL, literal SELECT statements only | 1 passed, 0 failed. Apostrophes/Unicode/payloads stayed values; LIMIT/OFFSET worked; multiple statements were refused. |
| Complete offline runner, outside the browser-restricted sandbox | Node reports 49 entries: 40 passed, 1 failed, 8 skipped. Two older automatic-database tests were excluded by skip pattern; Node counts the wholly excluded repair integration file as a passing file entry, not an executed integration test. |
| Existing release metadata check | Passed. |
| Node syntax checks and diff whitespace check | Passed for changed JavaScript/source files. |
| Python runtime/syntax execution | Not run: the Windows Python alias is unavailable and the Python launcher reports no installed interpreter. Python changes were source-reviewed. |

The remaining failure is `tests/app-version.test.cjs:165`, in the mobile-navigation scenario: Puppeteer reports "Node is either not clickable or not an Element" when clicking the Employees link. This test constructs its own frontend Express fixture and does not load `server.js` or the new security middleware. It remains unresolved; the frontend was not changed to address it.

Passing browser checks include scanner navigation/lookup/camera cleanup across all 11 pages, QR decoding and multipage PDF label layout, asset editing/images, allocation choices, selection/assignment workflows, employee editing/deletion/selection, maintenance selection/submission and user management. Database transaction behavior is covered by existing in-memory fixtures, not by exercising live application records.

The initial sandbox run could not launch Chromium (even a minimal launch probe timed out). The approved rerun outside the sandbox launched successfully while retaining the MySQL connection blocker. An early runner exclusion bug attempted two database tests, but the preload rejected both before any connection; the corrected final runner excludes them. The image test fixture was updated to supply the new middleware, and source line endings were normalized to preserve its existing extraction logic. Test-generated changes to the tracked label PDF were restored.

Full output: `.cache/security-test-results-final.log`. Skipped database/runtime suites were not silently treated as functional verification. Full production workflow equivalence cannot be guaranteed by these tests; no production deployment, database reset, data migration or credential change was performed.
