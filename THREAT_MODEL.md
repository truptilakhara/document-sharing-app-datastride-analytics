# Threat model

1. **Reaching others' documents by id** — defended: every route is authorized centrally; unrelated, unknown and malformed ids give the same 404; storage keys are random and never accepted from clients.
2. **Escalation** (viewer writes, editor grants edit, stale rights, forged grant) — defended: role is a ceiling read from the database on every request; upload rights are re-checked after the body arrives and inside the version write. Not closed: the few-millisecond gap between check and write for delete and share.
3. **Malicious files** (disguised type, HTML/script, huge, path or header tricks) — defended: extension plus content check, 5 MB cap, random disk names, attachment download, `nosniff`, sandbox CSP. Not handled: virus scanning, hostile-but-valid PDFs, CSV formula injection when opened in a spreadsheet (needs scanning or rewriting user content).
4. **Web attacks** (XSS, CSRF, NoSQL and regex injection) — defended: React escaping, CSP, HttpOnly SameSite=Strict cookie plus custom header, schema validation, escaped search, `$literal` in update pipelines.
5. **Password guessing and session theft** — partly: scrypt, 10-failure throttle per IP and username, hashed session ids, 8 h expiry. Not handled: password spraying across many usernames, MFA, "sign out everywhere"; demo passwords are public by design.
6. **Leaked or forwarded temporary link** — partly: 256-bit token, hash stored, kept out of server logs, short lifetime, revocable, one version only. Accepted: whoever holds it can view and copy until it ends; no access log.
7. **Resource abuse** (filling the disk, slow or repeated uploads, flooding public links) — mostly not handled: only per-file and per-document limits. Production needs quotas and a rate limiter or WAF.
8. **Careless user** (wrong delete, wrong share) — defended: two-click delete, 7-day trash, visible grants and links with one-click removal. "Delete forever" cannot be undone.
9. **Insider or operator** (admin misuse, disk or database access, plain HTTP) — not handled: no audit log, no encryption at rest; TLS and `COOKIE_SECURE=true` are required outside localhost.
