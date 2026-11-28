# User management update

Settings now uses a single selectable account table, with search, role/status filters and Add User, View, Edit, Delete and Refresh controls. Selection survives filtering and refresh when the account still exists, even when hidden by filters; the selection summary identifies that case. Enter/Space toggle a focused row. Add/Edit/View and delete confirmation use separate dialogs.

The existing `GET /api/users` and `POST /api/users` paths are retained. `PUT /api/users/:id` updates account details and optionally resets a password; `DELETE /api/users/:id` archives the account. Every endpoint requires an administrator. The shared service also rechecks the acting administrator inside the transaction, validates employee references, locks account rows in ID order, and checks that at least one active administrator remains. The signed-in account cannot delete itself. Full name, username, employee link, role and status are validated; a password change requires `password` and matching `password_confirm`. bcrypt remains at cost 12 and passwords are limited to 72 UTF-8 bytes.

Archived accounts are omitted from the management list, cannot sign in, and retain their original IDs and usernames for historical references. Their usernames remain reserved. Account deletion never deletes an employee or changes asset assignments. Creation, updates, role changes, password resets and deletion are audited in the same transaction; audit payloads contain no passwords or hashes. Deactivation and password/role changes increment an account's session revision. HTTP requests revalidate the revision and current role; affected inventory sockets are disconnected and socket requests also revalidate access.

## Migration and release preparation

Apply `migrations/006_user_management.sql` to the intended database **before starting the updated application**. It adds nullable `users.deleted_at` and `users.session_version` (default 0), can be rerun, and does not remove records. Existing project migrations, including employee archival migration 004, must already be applied. New installations also need migration 006 after their base schema. This work does not apply migrations automatically.

Existing sessions without the new revision must sign in again. Changes to an administrator's own role/status/password may sign them out after saving. Supported roles remain the schema's `admin`, `it_staff`, and `viewer`; this release does not alter role enums or existing permission assignments.

Run locally:

```powershell
node --test tests/user-management.test.cjs tests/user-management-ui.test.cjs tests/version-route.test.cjs
node --check server.js
```

The automated tests use fixture accounts, real bcrypt, local Express HTTP servers and Chromium. Database transactions/locks are simulated, including two concurrent administrator demotions and audit rollback. They do not connect to or change production/local MySQL data. Apply the migration to a disposable copy of the database and perform a MySQL smoke check before production rollout; database-engine locking and migration execution are not covered by these fixture tests.

Files for this change:

- `server.js`
- `services/user-management.js`, `services/account-session.js`
- `migrations/006_user_management.sql`
- `public/settings.html`, `public/css/settings.css`
- `public/js/settings.js`, `public/js/settings-users.js`
- `tests/user-management.test.cjs`, `tests/user-management-ui.test.cjs`
- `tests/employee-delete.test.cjs` (uses the shared session validation helper)
- `docs/user-management.md`

Stage only these files (review any earlier changes already present in `public/settings.html`), review the diff, then commit and push to `main`:

```powershell
git add -- server.js services/user-management.js services/account-session.js migrations/006_user_management.sql public/settings.html public/css/settings.css public/js/settings.js public/js/settings-users.js tests/user-management.test.cjs tests/user-management-ui.test.cjs tests/employee-delete.test.cjs docs/user-management.md
git diff --cached --stat
git diff --cached --check
git commit -m "Add secure user management editing and account archival"
git push origin main
```

## Approved deployment steps

1. Back up the intended production database and current application files using the existing procedure.
2. Pull the reviewed commit into `C:\prima-it-asset-management-source` and compare it to the approved commit.
3. During the approved maintenance window, stop `PrimaAssetManagement`, apply migration 006 to the intended MySQL database, and copy the listed runtime files from the source folder into `C:\prima-it-asset-management`. Include both new service modules and `settings-users.js`. Preserve `.env`, certificates, uploads and unrelated runtime data. Dependencies are unchanged.
4. Start `PrimaAssetManagement` and sign in again. Confirm the version endpoint, existing asset navigation and Settings account workflows. Verify a viewer cannot call account mutation endpoints. Verify the last administrator cannot be demoted/deactivated and that deleting an account preserves its linked employee and assets.

Nothing in this change deploys files, restarts NSSM or modifies production automatically. If rolling back code, retain the additive columns and archived rows; do not restore deleted account access or reset records as part of a code rollback.
