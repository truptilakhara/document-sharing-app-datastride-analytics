# Architecture

Written before the code and updated where the build showed a detail was wrong (see DECISIONS.md).

## 1. Parts of the system and request flow

The app is a React single-page app (built with Vite), an Express 5 API, MongoDB through the native driver, and files on the local disk. Everything is TypeScript.

```mermaid
flowchart LR
  B[Browser: React app] -->|HTTPS, session cookie| H[helmet and CSRF header check]
  H --> R[Route table: each route states its access rule]
  R --> A[Authenticate: load session and user from database]
  A --> P[Authorize: policy.ts checks role, owner, grants, groups]
  P --> S[Route handler]
  S --> M[(MongoDB: users, sessions, groups, documents, shareLinks)]
  S --> F[(Storage folder: random file names and tmp)]
  W[Sweeper, every 60 s] --> M
  W --> F
  V[Visitor with a link] -->|token in X-Share-Token header| H
```

**Download.** The browser requests `GET /api/documents/:id/versions/:n/content`. The server finds the user from the session cookie, loads the document and asks the policy. Only then does it look up the file's random storage key inside that document and stream the file, with `Content-Disposition: attachment`, `nosniff` and `no-store`. The browser never sends or sees a file path, and the storage folder is not served directly.

**Upload.** The server checks permission before reading the file. The file goes to `storage/tmp/` with a 5 MB limit and its content is checked. Permission is then checked again, because it may have changed during a slow upload. The file is moved to a random name and recorded with one atomic database update. If any step fails, the file is removed.

## 2. Data model

| Collection | Contents | Notes |
|---|---|---|
| `users` | username, displayName, scrypt hash, role | role is read on every request |
| `sessions` | SHA-256 of cookie token, userId, expiresAt | expires automatically; holds no role |
| `groups` | name, memberIds[] | index on `memberIds` |
| `documents` | ownerId, filename, type, size, createdAt, updatedAt, `versions[]`, `lastVersion`, `grants[]`, deletedAt, deletedBy, purgeAt, linkEpoch | one document is one record |
| `shareLinks` | SHA-256 of token, documentId, versionN, linkEpoch, createdBy, expiresAt, revokedAt | the token itself is not stored |
| `meta` | storage folder id | protects against wrong cleanup |

**Why versions and grants are stored inside the document.** An access check and a new version then involve only one record. MongoDB updates a single record atomically, which gives consistency without transactions or a replica set. One update both assigns the version number and adds the version, so two uploads at the same time cannot get the same number or overwrite each other. Both lists are limited (500 versions, 200 grants), well within MongoDB's 16 MB record limit.

**Who can see what.** Admins see all documents. Others see a document if they own it, or if a grant names them or one of their groups. This condition (`visibleFilter`) is combined with search and type filters inside the database query, so lists and counts never include hidden documents.

**Speed.** There are indexes on `{ownerId, updatedAt}` and `{grants.principalId, updatedAt}` for the two parts of that condition, on `{updatedAt}` for admins, and on `{memberIds}` to find a user's groups. The list is paginated and leaves out version history. Filename search is a case-insensitive substring match over the documents the user can see. That is fine at this size; a large installation would need a search index such as Atlas Search.

## 3. Authorization

The logic lives in two files.

1. `policy.ts` contains plain functions with no database or web code. Given a user (with role and groups), a document and the time, it decides which actions are allowed. The role sets the maximum. Ownership and grants only decide what is available within it.
2. `route.ts` is the only way to add an endpoint. Every route must declare its `access`: `public`, `signedIn`, `role`, or `document` with an action. This code signs the user in, loads the document and applies the policy before the handler runs. Handlers receive the checked document and do not load documents by id themselves.

A route cannot skip the check: leaving out `access` is a type error, and a test fails if any route is missing from the permission table in the tests.

| Action | Admin | Editor owner | Editor with edit grant | Editor with view grant | Viewer (any grant, or former owner) |
|---|---|---|---|---|---|
| see in list, view, download | yes | yes | yes | yes | yes |
| upload new version | yes | yes | yes | no | no |
| share and remove sharing | view or edit | view only | no | no | no |
| delete, restore, remove permanently | yes | yes | no | no | no |
| temporary links | yes | yes | no | no | no |
| view content while in trash | yes | yes | no (name only) | no (name only) | owner only |

If a user has no connection to a document, the server answers **404**, exactly as for an id that does not exist or is malformed. If the user can see it but may not do the action, it answers **403**.

## 4. Life of a temporary link

- **Creation.** An owner or admin chooses from 1 minute to 7 days (the screen offers fixed choices). The server creates a 256-bit random token, stores only its hash and shows the link once. The link points to the version that is current at that moment, so later uploads are not shared by accident.
- **Use.** The link is `/s#<token>`. Browsers do not send the part after `#` to servers, so the token stays out of access logs and Referer headers. The page sends it in an `X-Share-Token` header. On every request the server checks that the link exists, is not ended or expired, the document is not in the trash, and **the creator is still allowed to create links** for it.
- **While someone is viewing.** The page runs a countdown based on the server's clock and checks the link every 5 seconds. When the link expires or is ended, the page removes the content and says so. The server refuses requests regardless of what the page does.
- **Ending early.** An owner or admin can see active links and end any of them. Moving the document to the trash ends all its links for good; restoring it does not bring them back.
- **Limits.** A visitor can read one version of one document. They cannot edit, share, list documents or see other versions, and they have no account or cookie.
- **Accepted risks.** The page shows the content itself (PDF drawn as images, CSV and TXT as text) with no download button. This discourages saving but cannot stop it, because the file reaches the visitor's device. The creator is told this on screen. Anyone who receives a forwarded link can use it, and an open page can take up to 5 seconds to notice that a link was ended.

## 5. Life of a deleted document

1. **Delete** records who deleted it and when, sets the permanent removal date to 7 days later, and increases `linkEpoch`, all in one update. Each link remembers the number it was created under, so this ends every link at once, including one being created at the same moment. Files, versions and sharing are not touched.
2. **In the trash**, the owner and admins can view and download all versions, restore it or remove it permanently. People it was shared with see only the name, who deleted it and when. No uploads or sharing changes are allowed.
3. **Restore** clears the deletion fields, so versions and sharing are as before. Group membership is always current, so someone removed from a group in the meantime does not get access back.
4. **Permanent removal**, by hand or after 7 days, deletes the record, then its links, then its files. Once the 7 days pass, the document is treated as gone even if the cleanup has not run yet.
5. If a restore and a permanent removal happen together, only one succeeds, because both require the document to still be in the trash.

## 6. Role and group changes for signed-in users

The cookie holds only a random session id. The server reads the user's role and groups on every request and caches neither, so a change applies on the next action. The screen reloads the user's details when they change page, return to the window or are refused an action. The server enforces the rules either way. Admins cannot change their own role, so at least one admin remains.

## 7. Failures partway through

| Failure | What happens |
|---|---|
| Connection drops during upload | the temporary file is removed and nothing is recorded |
| File check or second permission check fails | the temporary file is removed |
| Database update fails after the file is moved | the file is deleted |
| Server crashes between moving the file and recording it | the sweeper later deletes unrecorded files older than 1 hour. It does this only if the storage folder and database carry the same id, so connecting the wrong or an empty database cannot delete everything |
| Document is deleted during an upload | the update is refused, the file is deleted and the user is told |
| Crash after removing a record but before its files | the same cleanup removes the files |
| File missing from disk | the download shows an error and the server logs it |

The rule is to **write the file before the record, and delete the record before the file**. A crash can leave an unused file, but not a record pointing to nothing. One gap remains: files are not forced to disk (fsync), so a power cut could damage a file just written.

## 8. Running on AWS

- **Servers:** the container on ECS Fargate with at least two copies, behind a load balancer with TLS. Web files served through CloudFront.
- **Files:** a private S3 bucket with public access blocked and encryption on, plus a rule that clears temporary uploads. Only the storage module would change.
- **Private downloads:** keep sending files through the API, so removing access works at once. If traffic requires it, use signed S3 URLs lasting about 30 seconds and accept that short window.
- **Database:** MongoDB Atlas in private networking with backups. DocumentDB only after testing that it supports the update style used here.
- **Secrets:** AWS Secrets Manager, passed to the containers at start. Their permissions cover only this bucket. No keys in images.
- **Deployment:** the build pipeline runs the type check and tests, pushes the image to ECR and replaces containers gradually using `/api/health`. Infrastructure is defined in Terraform or CDK, logs go to CloudWatch, and a web firewall limits login and public link requests.

## 9. Running several copies behind a load balancer

| Problem | Fix |
|---|---|
| Files are on one copy's disk | S3 or EFS |
| Failed login limit is counted per copy | shared counter in the database or Redis, or a firewall rule |
| Every copy runs the sweeper | harmless but wasteful; run it as one scheduled job |
| Cleanup of shared storage could catch a slow upload | keep the age limit and let S3 clear temporary uploads |
| Server clocks differ, affecting expiry | keep clocks synchronised |

Sessions, roles, groups, links and version numbers are already in MongoDB and need no change.

## 10. Left out, and what comes next

Left out: registration, password reset, SSO, two-factor login, renaming or deleting groups, creating users, renaming documents, virus scanning, storage quotas, an activity log, CSV inspection and S3-style storage.

Next, in this order: an activity log, S3 storage, virus scanning before files become available, quotas and shared rate limits, then faster search and pagination.
