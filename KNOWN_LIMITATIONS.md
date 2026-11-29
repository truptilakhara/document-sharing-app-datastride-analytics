# Known limitations

- No audit log, CSV inspection service or S3-compatible storage (optional extras not attempted).
- No registration, password change, user creation, or group rename/delete.
- Delete, share and link creation check rights just before writing; a role change landing in that instant can let one in-flight request through.
- Orphan files from a crash remain for up to about an hour. No fsync, so power loss could truncate a just-written file.
- If the storage folder and database get out of step (one wiped or swapped), orphan cleanup disables itself with a warning and needs a manual fix (restore the pair, or delete `storage/storage-id` and the `meta` record).
- Automatic purge runs every 60 s, so files can outlive the 7 days by about a minute (they are already inaccessible).
- Login throttling is in memory, per process, and keyed on the direct client IP (no proxy configuration).
- A download already streaming when access is removed or a link expires is allowed to finish.
- An open link page notices early ending within about 5 s. If the device is offline it keeps the content until the expiry time.
- "View only" cannot stop copying. The link viewer shows at most 100 PDF pages or 1,000 CSV rows, and PDFs using non-embedded or unusual fonts may render imperfectly.
- Open workspace screens do not update live; buttons catch up on navigation, window focus or the next refused action. The server enforces changes immediately.
- Search is a substring scan over the caller's visible documents; pagination is offset based.
- Limits: 500 versions and 200 shares per document.
- Accessibility has not been audited with assistive technology; only Edge was exercised in the browser walkthrough.
