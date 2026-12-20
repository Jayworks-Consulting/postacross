# Security

## Reporting a problem
Please do not open a public issue. Use **Security > Report a vulnerability** on the GitHub repository, which is private. Include what you did, what happened and what you expected. Do not include real tokens or passwords.

This is a small project: we aim to reply, but cannot promise a time.

## Running it safely
- Keep `data/` and its `.key` file private. Never commit them.
- Set a long `POSTACROSS_PASSWORD` before anything outside your computer can reach PostAcross, and use HTTPS.
- Everyone with that password can act as any team member, so share it only with people you trust. To give each person their own password and role, turn on team sign-in (Settings > Team).
- Anyone who has the full address of an uploaded file can open it, so that networks can fetch it. The address includes a long random part. Do not upload private material.
- Do not set `POSTACROSS_ALLOW_PRIVATE`; it is for tests only.
- Keep Node.js and PostAcross up to date.
