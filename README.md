# Secure Document Workspace

Upload, version, share and delete PDF/CSV/TXT documents under role and per-document permissions.
TypeScript · Express 5 · React (Vite) · MongoDB · files on local disk.

Documents: [ARCHITECTURE.md](ARCHITECTURE.md) · [THREAT_MODEL.md](THREAT_MODEL.md) · [DECISIONS.md](DECISIONS.md) · [Known limitations](KNOWN_LIMITATIONS.md) · [Screenshots](docs/screenshots)

## Run with Docker (one command)

```
docker compose up --build
```

Open http://localhost:4000. This starts MongoDB and the app and seeds the demo users. To use another port, set `APP_PORT`.
Remove everything including data with `docker compose down -v`.

## Run locally

Needs Node 22 or newer (built on 26; the image uses 24) and MongoDB on `127.0.0.1:27017` (tested with 8.3; no replica set needed).

```
npm ci
npm run seed
npm run build
npm start
```

Open http://localhost:4000. For development with hot reload use `npm run dev` and open http://localhost:5173; it creates any missing demo accounts by itself (`npm start` does not, so run `npm run seed` first).
Settings are optional; see [.env.example](.env.example).

## Demo accounts

| User    | Password         | Role   |
| ------- | ---------------- | ------ |
| alice   | alice-demo-123   | Admin  |
| bob     | bob-demo-123     | Editor |
| charlie | charlie-demo-123 | Editor |
| david   | david-demo-123   | Viewer |

These are public demo credentials. Do not seed them into a real deployment.

## Tests

```
npm test
```

Needs the local MongoDB; each test file creates and drops its own `ds_test_*` database and temp folder.
Without a local MongoDB: `docker compose run --rm --build tests`.

| File                     | Proves                                                                                                       |
| ------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `tests/matrix.test.ts`   | every API route against 12 kinds of person, active and trashed documents; fails if a route is not listed     |
| `tests/security.test.ts` | identifier guessing, invisibility in list/search/counts, sharing rules, role changes, groups, sessions, CSRF |
| `tests/files.test.ts`    | type and size validation, versions, 15 simultaneous uploads, failure cleanup                                 |
| `tests/trash.test.ts`    | tombstones, exact restore, purge, restore/purge race, 7-day expiry                                           |
| `tests/links.test.ts`    | view-only scope, expiry, early ending, trash, creator losing rights                                          |

End-to-end walkthrough in a real browser (regenerates the screenshots, about 90 s, needs Microsoft Edge or `BROWSER_CHANNEL=chrome`):

```
npm run build && npm run demo
```

## Demo screenshots

| Flow                                                   | Files in `docs/screenshots` |
| ------------------------------------------------------ | --------------------------- |
| Login, empty state, rejected file, list                | 01–04                       |
| Versions and sharing                                   | 05                          |
| Temporary link: create, view, ended early, **expired** | 06, 07, 08, **14**          |
| Access restriction                                     | 09, **10**                  |
| Trash, tombstone, restore                              | **11, 12, 13**              |
| Admin, immediate role change, mobile                   | 15, 16, 17                  |

## Assumptions (where the brief is silent)

1. "Editors can share but only give view access" means an editor who owns a document grants view only; only admins grant edit.
2. "Can edit" means "may upload new versions". It does not allow delete, share or links.
3. Admins cannot be restricted by grants, and an admin can upload a version to any document.
4. A demoted owner keeps ownership but, as a viewer, can only view (including their own trashed documents).
5. Stored grants survive role changes; the role caps them while it applies.
6. Trashed documents are frozen: no uploads, sharing changes or links until restored.
7. For grant holders a trashed document stays in the main list as a name-only entry; owners and admins find it under Trash.
8. A link shows the version current when it was created. Maximum lifetime is 7 days.
9. A link stops while its creator lacks the right to create it, and resumes if the right returns before expiry. Deleting the document ends links permanently.
10. Any owner or admin of a document can end any of its links.
11. A new version must have the same type as the document; the document keeps its original name.
12. Simultaneous uploads are both accepted; the one committed last becomes current.
13. CSV and TXT must be UTF-8. "5 MB" means 5 × 1024 × 1024 bytes.
14. Editors can see all user and group names in order to share. Only admins see group membership and manage roles.
15. Admins cannot change their own role.

## View-only decision for temporary links

The link page shows the document itself (PDF drawn as images, CSV and TXT as text) without a download button or the browser's PDF toolbar, and removes it when the link expires or is ended. This discourages saving but **cannot prevent it**: the file reaches the visitor's device, so developer tools, screenshots or a camera still work. Converting pages to watermarked images on the server would make copying harder, but could not stop photographs. The choice here is to say so clearly and keep links short-lived.
