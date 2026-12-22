# Putting PostAcross on Railway

This runs PostAcross all the time at an address on the internet, so scheduled posts go out even when your computer is off, and clients, webhooks and sign-in redirects can reach it. Plan on 30 to 40 minutes the first time.

PostAcross keeps everything in one database file and one folder of pictures, and runs one process. So it needs **one service with a volume (a disk that survives restarts)**, and it must never be scaled to more than one copy.

> Not yet tried on a live Railway deploy: these steps follow Railway's documented settings. If a screen differs, the idea is the same.

## 1. Get your own copy on GitHub
Fork the PostAcross repository, or upload this folder to a repository of your own. **Check that no `data` folder or `.key` file is in it.** The included `.gitignore` keeps them out.

## 2. Make the Railway service
1. In Railway: New Project > Deploy from GitHub repo > pick the repository.
2. Open the service > **Settings > Volumes > Add Volume**, mount path `/data`.
3. Open **Variables** and add these (use the Raw editor to paste):

| Variable | Value |
|---|---|
| `POSTACROSS_DATA` | `/data` |
| `POSTACROSS_PASSWORD` | A long password, at least 12 characters. You type it into the browser sign-in box. |
| `POSTACROSS_KEY` | 64 random hex characters (see below). Protects your connected accounts' tokens. |
| `POSTACROSS_PLAN` | Optional. `standard`, `team`, `pro` or `ultimate` caps channels and people for a copy you host for someone else (5/1, 10, 30, 100 channels; people unlimited from Team). Leave unset for no limits. |
| `POSTACROSS_HOSTED` | `1` |

Make the key in PowerShell on your computer:
```powershell
-join ((1..32) | ForEach-Object { '{0:x2}' -f (Get-Random -Maximum 256) })
```
**Save the password and the key in your password manager.** If the key is lost, every connected account has to be reconnected.

4. **Settings > Networking > Generate Domain** (or add your own domain). Railway then sets `RAILWAY_PUBLIC_DOMAIN` for you and PostAcross uses it for sign-in redirects, short links and review links. To use your own domain, also add the variable `POSTACROSS_PUBLIC_URL` = `https://your.domain`.
5. Deploy. The health check is `/health`. In the log you should see "PostAcross is running".

If the deploy fails with a message about the password or `POSTACROSS_ALLOW_PRIVATE`, that is the safety check: fix the variable and redeploy.

## 3. First sign-in
Open the address. Your browser asks for a sign-in: leave the user name blank (or type anything) and enter `POSTACROSS_PASSWORD`. Ten wrong tries lock that address for 15 minutes.

## 4. Update the network apps
Everything that has a redirect or webhook address must now use the new address instead of the tunnel or `localhost`:
- LinkedIn, Meta, X, Threads, Pinterest, YouTube/Google, TikTok: change each app's redirect address to `https://YOUR-ADDRESS/oauth/<name>/callback` (the Accounts screen shows the exact one when you press Connect).
- WhatsApp: set Meta's webhook to `https://YOUR-ADDRESS/webhooks/whatsapp`.
- Then press **Reconnect** on each account.
- In Settings > Publishing, check the public address matches.

## 5. Your existing local data
There is no one-click import yet. The simple route is to start fresh on Railway and reconnect your accounts. Your local `data` folder stays untouched on your computer as a backup.

## Backups
- PostAcross saves a copy of the database every day to `/data/backups` and keeps 7. That protects against mistakes, not against losing the disk.
- In Railway, turn on **volume backups** (Volume > Backups) for real protection. Pictures live on the volume too.
- Keep `POSTACROSS_KEY` outside Railway as well.

## Rules for running it live
- Keep it to **one instance**. Do not turn on replicas or serverless: the database is a single file.
- Do not set `POSTACROSS_ALLOW_PRIVATE`.
- Until an owner sets a personal password (Settings > Team), everyone who has the shared password can act as any team member. Set one so each person signs in with their own password and role.
- Keep the uploaded-picture address in mind: pictures are public by address so Instagram can fetch them.

Hosting for someone else? See `HOSTING-CUSTOMERS.md`.
