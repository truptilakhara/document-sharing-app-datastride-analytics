# Threat model

1. **Guessing document ids (defended).** Every route checks access. Hidden, missing and malformed ids all give the same 404, and users never supply file paths.
2. **Gaining extra rights (mostly defended).** The role limits everything and is read on each request; uploads are checked again before saving. A very small gap remains between the check and the change for delete and share.
3. **Harmful files (partly defended).** Type and content checks, a 5 MB limit, random file names and download-only responses. No virus scan, and CSV formulas are not neutralised for spreadsheet users.
4. **Web attacks (defended).** Protections against script injection, forged requests and database query injection: escaping, a content security policy, a strict cookie, a required header and input validation.
5. **Password guessing and session theft (partly defended).** Hashed passwords and session ids, 8-hour sessions and a limit on failed logins. Trying one password across many users is not limited, and there is no two-factor login.
6. **Leaked temporary link (partly defended).** The token is long, stored only as a hash, kept out of logs, short-lived and can be ended. Until then anyone holding it can view and copy, with no record of who did.
7. **Filling the disk or flooding requests (not handled).** Only per-file and per-document limits exist. Real use needs quotas and rate limiting.
8. **Careless mistakes (defended).** Delete needs a second click and can be undone for 7 days; sharing and links are listed and easy to remove. Permanent removal cannot be undone.
9. **Admin or server operator misuse (not handled).** No activity log or encryption of stored files. HTTPS and secure cookies must be turned on outside a local machine.
