# Architecture — Secure Document Workspace

Written before the code; updated where the build proved a detail wrong (see DECISIONS.md).

## 1. Parts of the system and request flow

Stack: React (Vite) single-page app, Express 5 API, MongoDB (native driver), files on local disk, TypeScript throughout.

```mermaid
flowchart LR
  B[Browser: React SPA] -->|HTTPS, session cookie| H[helmet + CSRF header check]
  H --> R[Route table: every route declares its access rule]
  R --> A[authenticate: session -> user loaded fresh from DB]
  A --> P[authorize: policy.ts using role + ownership + grants + groups]
  P --> S[Handler / service]
  S --> M[(MongoDB: users, sessions, groups, documents, shareLinks)]
  S --> F[(Storage dir: random keys + tmp/)]
  W[Sweeper, every 60 s] --> M
  W --> F
  V[Anonymous link viewer] -->|token in X-Share-Token header| H
```

Download flow: browser requests `GET /api/documents/:id/versions/:n/content` -> session cookie resolves to a user -> the document is loaded and the policy decides -> the handler looks up the version's random storage key *inside that authorized document* -> the server streams the bytes with `Content-Disposition: attachment`, `nosniff` and `no-store`. The client never sees or supplies a storage path. The storage directory is never served statically.

Upload flow: authenticate -> authorize (before one byte is read) -> multer streams to `storage/tmp/` with a 5 MB cap -> content validation -> **authorize again** (rights may have changed during a slow upload) -> rename to a random key -> one atomic MongoDB update records it -> on any failure the file is removed.

## 2. Data model

| Collection | Contents | Notes |
|---|---|---|
| `users` | username, displayName, scrypt hash, role | role is read on every request |
| `sessions` | SHA-256 of cookie token, userId, expiresAt | TTL index; holds no role |
| `groups` | name, memberIds[] | index on `memberIds` |
| `documents` | ownerId, filename, type, size, createdAt, updatedAt, `versions[]`, `lastVersion`, `grants[]`, deletedAt, deletedBy, purgeAt, linkEpoch | one document = one record |
| `shareLinks` | SHA-256 of token, documentId, versionN, linkEpoch, createdBy, expiresAt, revokedAt | raw token never stored |
| `meta` | storage-folder id | guards orphan cleanup |

**Why versions and grants are embedded.** Every access decision and every version append then touches exactly one record, so MongoDB's single-document atomicity gives consistency without transactions (a replica set is therefore not required). Appending a version and allocating its number happen in one pipeline update, so two concurrent uploads cannot get the same number or overwrite each other. Both lists are small and bounded (500 versions, 200 grants), far below the 16 MB limit.

**Who may see what.** Admins: all documents. Everyone else:
`ownerId = me OR grants.principalId IN [me, ...ids of my groups]`.
The same filter object (`visibleFilter`) is combined with search and type filters in the database, so results and counts can never include invisible documents (nothing is filtered after the fact).

**Staying fast.** Indexes `{ownerId, updatedAt}`, `{grants.principalId, updatedAt}` (multikey) let each `$or` branch use an index; `{updatedAt}` serves admins; `{memberIds}` finds my groups in one query. The list is paginated and never returns version arrays. Filename search is an escaped case-insensitive substring match: it scans only the caller's visible set, which is fine at this scale but would move to a search index (Atlas Search) when admin-wide sets become large.

## 3. Authorization

Two layers, one place each:

1. `policy.ts` — pure functions with no I/O. `permissionsFor(actor, groupIds, document)` returns the set of allowed actions. Role is the ceiling; ownership and grants only decide what is available *under* that ceiling.
2. `route.ts` — the only way to register an endpoint. `access` is a required field of the route type: `public`, `signedIn`, `role`, or `document(action)`. The registrar authenticates, loads the document and applies the policy before the handler runs; handlers receive the already-authorized document and never fetch documents by id themselves.

A route cannot "forget" a rule: omitting `access` is a type error, and the test suite walks the exported route table and fails if any route is missing from the expected permission matrix.

| Action | Admin | Editor owner | Editor with edit grant | Editor with view grant | Viewer (any grant, or former owner) |
|---|---|---|---|---|---|
| see in list / view / download | yes | yes | yes | yes | yes |
| upload new version | yes | yes | yes | no | no |
| share / revoke | view or edit | view only | no | no | no |
| delete / restore / purge | yes | yes | no | no | no |
| temporary links | yes | yes | no | no | no |
| view content while trashed | yes | yes | no (name only) | no (name only) | owner only |

Status codes: no relationship with a document -> **404**, byte-for-byte the same as a non-existent or malformed id. Visible but not permitted -> **403**.

## 4. Life of a temporary link

- **Creation:** owner/admin picks 1 minute to 7 days (UI presets 15 min, 1 h, 24 h). Server generates 256 random bits, stores only the hash, returns the URL once. The link is pinned to the version current at creation, so later uploads are not silently published.
- **Use:** the URL is `/s#<token>`. A fragment is never sent to the server, so tokens stay out of access logs and Referer headers; the viewer sends it in an `X-Share-Token` header. Each request re-checks: token hash exists, not revoked, `expiresAt > now`, document not trashed, **creator still has the right to create links** on it.
- **Already watching:** the viewer runs a timer based on the server's clock and re-checks status every 5 s. On expiry or revocation it destroys the rendered content and shows "Link expired". The server refuses content independently of the client.
- **Early end:** owner/admin lists active links and revokes any of them. Trashing the document revokes all links permanently; restore does not resurrect public access.
- **Recipient can:** read one version of one document. **Cannot:** edit, share, list, see other versions, or learn ids. There is no account or cookie involved.
- **View-only strength (accepted risk):** content is rendered in-page (PDF drawn to canvas, CSV/TXT as text) with no download button. This deters casual saving but cannot prevent it: the recipient's machine receives the bytes, so developer tools or screenshots work. We state this to the creator in the UI. Also accepted: anyone the link is forwarded to can use it; revocation takes up to 5 s to clear an open screen.

## 5. Life of a deleted document

1. **Delete** sets `deletedAt`, `deletedBy`, `purgeAt = now + 7 days` and increments `linkEpoch` in one update. A link remembers the epoch it was made under, so this ends all links atomically, including one being created at the same moment. Files, versions and grants are untouched.
2. **While trashed:** owner/admin can view and download all versions, restore, or purge. People who had a grant see only a tombstone (name, who deleted it, when). It is frozen: no uploads or sharing changes.
3. **Restore** clears the three fields; versions and grants are exactly as before. (Group membership is live, so a person removed from a group meanwhile does not regain access.)
4. **Purge** (manual, or automatic once `purgeAt` passes) atomically removes the record, then its links, then its files. From the moment `purgeAt` passes the document is already treated as gone by every query, even if the sweeper has not run.
5. Restore and purge both filter on the current trashed state, so when they race exactly one wins.

## 6. Role and group changes for signed-in users

The cookie holds only a random session id. Role and group membership are queried on every request, nothing is cached or embedded in a token, so a change applies on the very next action. The UI refreshes the current user on navigation, on window focus and after any 403, so buttons catch up; the server is authoritative regardless. Admins cannot change their own role, which keeps at least one admin.

## 7. Partial failures

| Failure | Result and handling |
|---|---|
| Client disconnects mid-upload | multer removes the temp file; nothing recorded |
| Validation or re-authorization fails | temp file removed |
| DB update fails after the file is moved | handler deletes the file |
| Process crashes between move and DB update | unreferenced file; sweeper deletes storage files older than 1 h that no record references. It does so only if an id stored in the folder matches one stored in the database, so a wrong or wiped database cannot cause mass deletion |
| Document trashed/purged during upload | commit filter does not match; file deleted; client told |
| Crash between purge's DB delete and file delete | same orphan sweep finishes the job |
| File missing on disk | download returns an error and logs it; never serves another file |

Ordering rule: **write file before record; delete record before file.** A crash can only leave a harmless orphan, never a record pointing at nothing. Limitation: no fsync, so sudden power loss could still truncate a just-written file.

## 8. Running on AWS

- **Compute:** the container on ECS Fargate, two or more tasks, behind an ALB with TLS (ACM). Static assets on CloudFront.
- **Files:** private S3 bucket, Block Public Access, SSE-KMS, versioning off (we version ourselves), lifecycle rule for `tmp/`. Storage is behind a small interface, so only that module changes.
- **Private downloads:** keep streaming through the API (revocation is immediate). If bandwidth demands it, issue pre-signed URLs of about 30 s after authorization, accepting that short window.
- **Data:** MongoDB Atlas (or DocumentDB after testing pipeline-update compatibility) in private subnets, backups and point-in-time recovery.
- **Secrets:** AWS Secrets Manager injected as task environment; task IAM role limited to the one bucket and prefix. No keys in images.
- **Deploy:** CI runs typecheck and tests, builds the image, pushes to ECR, rolling deploy with `/api/health` checks. Infrastructure in Terraform or CDK. Logs to CloudWatch, WAF rate limits on login and public-link paths.

## 9. Several copies behind a load balancer

| Breaks | Fix |
|---|---|
| Files on one instance's disk | S3 (or EFS) |
| In-memory login rate limit is per instance | shared counter (Redis or Mongo TTL) or WAF rule |
| Every instance runs the sweeper | safe (operations are idempotent and atomic) but wasteful; move to one scheduled task |
| Orphan sweep on a shared store could race slow uploads | keep the age threshold; use S3 lifecycle on `tmp/` |
| Clock differences affect expiry | NTP; compare with one source if needed |

Sessions, roles, groups, links and version numbering already live in MongoDB and need no change.

## 10. Left out, and next

Left out: registration, password reset, SSO, MFA, group deletion/rename, user management beyond roles, renaming documents, malware scanning, per-user quotas, audit log, CSV inspection service, S3 emulator.
Next, in order: audit log; S3 storage adapter; malware scanning with a quarantine state; quotas and shared rate limiting; cursor pagination and indexed search.
