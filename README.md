# <img src="public/icon.svg" alt="" width="32" height="32"> PostAcross

Free, open-source social media management that runs on your own computer or your own server. Plan and schedule posts, get approvals from your team and clients, answer messages, set up auto-replies and see your results, with your data staying with you.

No framework, no build step, no dependencies: Node.js, `node:sqlite`, plain HTML, CSS and JavaScript.

> **Project status: early.** The automated tests pass, but much of the connection to the networks has only been tested against stand-in servers. LinkedIn (profiles and company Pages), Meta (Facebook and Instagram) and X have been connected to the real services, though posting has not been checked on every one. Competitor post reading, Threads, Pinterest, YouTube, Google Business, TikTok, WhatsApp, alerts and automatic results have not been confirmed live. Try with a test account first.

## Team sign-in
Under Settings > Team, give an owner an email and choose "Set a password". From then on each person signs in with their own email and password, and their role applies. You can limit each person to certain workspaces; for clients who only need to approve posts, a review link is simpler. Locked out? Start with `POSTACROSS_SIGNIN=off`.

## Stories and sharing
Facebook and Instagram posts can go out as a story (one picture or video, no caption). This has not been tried against the live services yet. Video posts to X and LinkedIn are also new and untried live (one video per post). Videos can be up to 200 MB, though each network sets its own limits; Pinterest video pins are also new and untried. The `extension` folder holds a small browser extension that starts a post from the page you are reading.

## On your phone

With a public https address, PostAcross can be installed like an app (Android: menu > Install app; iPhone: Share > Add to Home Screen) and can send notifications, which you switch on per device under Settings > Alerts. Notifications show counts only. They have been tried with a desktop browser, not yet confirmed on a phone.

## What it does

- **Publishing:** calendar, weekly queue, bulk upload from CSV, per-network text and settings, first comment, image cropping, evergreen recycling, RSS to drafts.
- **Teamwork:** several workspaces (one per brand or client), roles, approvals, client review links that need no account.
- **Engagement:** one inbox, contacts, keyword auto-replies, broadcasts, listening.
- **Results:** analytics, best times from your own posts, competitor research (what others posted and what drew a response, through official services or typed by you), campaigns with tracked links, printable reports, link in bio.
- **For builders:** a public API and an MCP connection for AI assistants.

## Install

You need [Node.js](https://nodejs.org) 22.13 or newer.

1. Download the code (the green **Code** button > Download ZIP, or `git clone`) and unpack it.
2. **Windows:** double-click `start.bat`. **Mac:** open Terminal in the folder, run `chmod +x start.command` once, then double-click `start.command` (not yet tried on a Mac). **Linux or any:** `node server.js`.
3. Open http://localhost:3611 and choose **Explore a sample workspace** (test accounts, demo numbers clearly labelled) or **Create my workspace**.

To run it all the time at a public address, see [DEPLOY-RAILWAY.md](DEPLOY-RAILWAY.md).

Data lives in `data/` (database, uploaded media, the key that protects your account tokens). Back it up by copying the folder while the app is stopped.

Options (environment variables): `PORT` (3611), `HOST` (127.0.0.1), `POSTACROSS_DATA`, `POSTACROSS_PASSWORD` (set it before exposing the app online), `POSTACROSS_HOSTS` (extra allowed host names), `POSTACROSS_SOURCE_URL` (where users can get your source code).

## Updating

Stop PostAcross, **copy your `data` folder somewhere safe**, replace the program files with the new version (or `git pull`), and start it again. The database is upgraded on start. Never delete `data/`.

## Testing

```powershell
npm test
```
Tests use temporary folders and never touch `data/`.

## How posts actually go out

Be clear about this: PostAcross posts directly only where you have given it a token or your own developer app, and it never claims a post went out when it did not. Each account is connected one of these ways:

- **Direct:** LinkedIn (your own profile, or a company Page once LinkedIn approves your app for the Community Management API; through a developer app you create: Accounts > "LinkedIn set-up steps" lists the exact steps and redirect URL), Facebook Pages and Instagram professional accounts (through your own Meta developer app; set-up steps are in Accounts), X (your own developer app; your API plan must allow posting), Mastodon, Bluesky, Telegram, Discord. You create a token or app password yourself; no approval needed. Text, images, links and first comments are supported.
- **Direct, newer and not yet tried against the live services:** Threads, Pinterest (picture and video pins), YouTube (video upload), Google Business Profile (needs Google to approve API access first) and TikTok. TikTok only sends the video to your TikTok inbox; you finish and post it in the app, so it stays under "Needs you" until you mark it posted. Each needs your own developer app; the steps are in Accounts. Threads and TikTok need a public https address.
- **WhatsApp (conversations only, not tried live):** through the WhatsApp Business Platform and your own Meta app. Messages reach the Inbox through a webhook (`/webhooks/whatsapp`, needs a public https address), automations can answer, and you can reply. WhatsApp has no feed, so it is never a post target, and free-text replies work only within 24 hours of the person's last message. After that, use **message templates** (account menu > Message templates): write them in PostAcross, Meta approves them, then send one from the Inbox or in a Broadcast. Templates with pictures, links or buttons that take variables can't be sent from here yet.
- **Webhook:** PostAcross sends each post as signed JSON to Zapier, Make, n8n or your own endpoint, which posts to any network they support. Payload shown in Accounts.
- **Manual:** at the scheduled time it appears under "Needs you" with the text ready to copy; you post it and press "Mark as posted".
- **Sandbox:** posts nowhere. For practice and demos.

Scheduling needs the app (or a computer running it) to be on at the scheduled time. Posts that were due while it was off go out when it starts.

## Running it live

See `DEPLOY-RAILWAY.md` for putting PostAcross on Railway so it runs all the time at a public address. On a host it refuses to start without a strong password, answers `/health`, locks out password guessing, saves a database copy every day and can take its encryption key from `POSTACROSS_KEY`. Keep it to one running copy. To host a copy for a customer on a plan, see `HOSTING-CUSTOMERS.md`.

## Client review links

In Approvals, owners can press Client links to make a private address for a client. They open it with no account, see the posts waiting for approval, and approve, ask for changes or comment. Their name and choice are saved on the post. Clients see comments made through review links, not your team's own comments. A link can be comments-only, limited to one campaign, and expires after 7, 30 or 90 days; delete it to stop it at once. Anyone holding the address can act on it, so share it carefully. It only works from outside this computer once you set a public address (Settings > Publishing) or use a tunnel.

## Content feeds to drafts

In Library > Content feeds, open a source's menu and choose Auto-draft to turn its new articles into drafts (your wording, your accounts). Only articles that arrive after you switch it on, at most five per hourly check. They are always drafts for you to review, never posts.

## API and AI assistants

Settings > API and assistants makes keys (read only, drafts only, or full) for your own scripts and for AI assistants that speak MCP, such as Claude. The API is at `/public/v1` (accounts, posts, media) and the assistant connection at `/mcp`; both use `Authorization: Bearer <key>`. An assistant with a drafts-only key can write drafts for you to review but cannot schedule or delete anything. Nothing can post instantly through the API. Keys are stored as hashes and shown once.

## Getting messages and results in

The same applies in reverse: networks do not hand messages or analytics to a local app. You can add messages by hand, **import post results from a CSV** (export from the network), record follower counts, or let Zapier/Make/n8n push items to the ingest endpoints shown in Settings > Integrations. Automations run on every message that arrives, however it arrived.

## Honest numbers

Every figure is labelled **measured** (numbers you entered or imported, clicks counted by this app's own links), **calculated** (rates derived from those), **estimated** (sentiment from word lists) or **sample** (demo data). Nothing is predicted. Best-time suggestions come from your own results, and until there are enough they say so and show clearly marked generic starter ideas instead.

## Roles

Owner (everything), Editor (content, no settings or accounts), Approver/client (review only), Viewer (read only). Until you turn on [team sign-in](#team-sign-in), there are no personal passwords: anyone who can open PostAcross chooses who they are with "Acting as", so roles guide your team rather than stop them. For online use, set `POSTACROSS_PASSWORD`.

## Hosting it online

Short links, link-in-bio pages, media links for webhooks and advocacy links only work for other people when PostAcross is reachable at a public address. Set that address in Settings, run it behind HTTPS (Caddy, a tunnel, a small VPS), set `POSTACROSS_PASSWORD`, and set `HOST=0.0.0.0` if needed.

## Getting help

Free use comes with no promised support. Report bugs and ideas as GitHub issues; for security problems see [SECURITY.md](SECURITY.md). Jayworks Consulting can install, host and set up PostAcross for you as a paid service.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

Copyright (C) 2026 Jayworks Consulting.

PostAcross is free software: you can redistribute it and change it under the terms of the [GNU Affero General Public License, version 3](LICENSE). It comes with no warranty. If you change it and let people use your version over a network, you must offer them your source code.

Names of social networks belong to their owners. PostAcross is not affiliated with or endorsed by any of them.
