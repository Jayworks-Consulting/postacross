# Security

## Reporting a problem
Please do not open a public issue. Use **Security > Report a vulnerability** on the GitHub repository, which is private. Include what you did, what happened and what you expected. Do not include real tokens or passwords.

This is a small project: we aim to reply, but cannot promise a time.

## Running it safely
- Keep `data/` and its `.key` file private. Never commit them.
- Set a long `POSTACROSS_PASSWORD` before anything outside your computer can reach PostAcross, and use HTTPS.
- Everyone with that password can act as any team member. Share it only with people you trust.
- Uploaded pictures can be opened by anyone who has or guesses their address, so that networks can fetch them. Do not upload private material.
- Do not set `POSTACROSS_ALLOW_PRIVATE`; it is for tests only.
- Keep Node.js and PostAcross up to date.
