# Live testing checklist

Work from top to bottom and tick as you go. The posts you make here are **real**, so use test Pages and accounts where you can.

Never paste passwords, tokens or secrets into a bug report or a chat.

## Before you start

- [ ] Copy your `data` folder somewhere safe (with PostAcross stopped).
- [ ] Start PostAcross and create a workspace for testing. The sample workspace cannot post anywhere.
- [ ] Set your time zone in Settings.
- [ ] Have ready: one JPG, one PNG, one short MP4 (under 30 MB) and one larger one (80 to 150 MB), and a second account on each network to comment and message from.
- [ ] For Instagram, Threads, TikTok and WhatsApp: set a public https address in Settings > Publishing (tunnel or Railway), and set a long `POSTACROSS_PASSWORD` first.

On each network, the account's setup steps are on the **Accounts** screen. Copy redirect addresses from there exactly.

## The standard test

Run these on every network. "Pass" means you saw the result **on the network itself**, not only in PostAcross.

| # | Do this | Pass when |
|---|---|---|
| A | Connect the account, then ⋯ menu > **Test connection** | It shows as ready and the right name appears |
| B | Post now: text only (skip where media is required) | It appears, with line breaks and emoji intact |
| C | Post now: one picture | The picture appears, not cropped or broken |
| D | Schedule a post 10 minutes ahead and leave PostAcross running | It goes out within a minute or so of the time, once only |
| E | Post something that should fail (too long, or a missing picture) | You get a clear message and nothing half-posted |

Delete your test posts on the network afterwards.

## 1. Practice run (no real posting)

- [ ] Add a **Sandbox** account and run B, C and D. If these fail, stop and report it.

## 2. LinkedIn profile

Redirect: `/oauth/linkedin/callback`. Needs both "Share on LinkedIn" and "Sign In with LinkedIn using OpenID Connect".

- [ ] A, B, C, D, E
- [ ] Post with a link: the link works and clicks are counted
- [ ] First comment appears under the post
- [ ] Note the connection date. It lasts about 60 days, then needs Reconnect.
- [ ] A post with one short MP4 video (200 MB at most): it appears and plays

## 3. LinkedIn company Page

Wait until LinkedIn shows Community Management API as **approved**. Use a separate developer app.

- [ ] A, B, C, D, E
- [ ] The post is from the Page, not from you

## 4. Facebook Page

Redirect: `/oauth/meta/callback`. If the sign-in window fails, use ⋯ menu > **Paste access token**.

- [ ] A, B, C, D, E
- [ ] First comment (if refused, note the exact message; it may need a permission we do not request)

## 5. Instagram

Business or Creator account linked to the Page. Needs the public address. A picture or video is required.

- [ ] A, C, D
- [ ] E: try text with no picture; it should be refused before posting
- [ ] A video post
- [ ] First comment

## 6. X

Redirect: `/oauth/x/callback`. App set to "Read and write". **Check your plan and any cost before testing.**

- [ ] A, B, C, D
- [ ] E: more than 280 characters is refused
- [ ] Four pictures in one post
- [ ] A day later, post again: the connection should renew by itself
- [ ] A post with one short MP4 video (200 MB at most): it appears and plays

## 7. Quick ones

| Network | Setup | Tests |
|---|---|---|
| [ ] Mastodon | Access token with write:statuses and write:media | A to E |
| [ ] Bluesky | App password (never your main password) | A to E; check links are clickable |
| [ ] Telegram | Bot token; bot is admin of the channel | A to D |
| [ ] Discord | Channel webhook address | A to D |
| [ ] Webhook | Zapier, Make or n8n trigger | The data arrives with the text and picture address |

## 8. Threads

Redirect: `/oauth/threads/callback`. Use the Threads App ID and Secret, and add yourself as a tester.

- [ ] A, B, C, D
- [ ] The reply-control setting on the post is respected

## 9. Pinterest

Redirect: `/oauth/pinterest/callback`. A new app has trial access.

- [ ] A, C, D
- [ ] The board list loads, and the pin lands on the chosen board
- [ ] Title and link are correct
- [ ] While signed out, check the pin is visible to others

- [ ] A video pin, once with a cover picture attached and once without

## 10. YouTube

Redirect: `/oauth/youtube/callback`. Set the Google consent screen to "In production". Upload as **Private** first.

- [ ] A
- [ ] Upload a short video: title, visibility, tags and "made for kids" are right
- [ ] Note whether YouTube forces it to stay private (your app may need an audit)
- [ ] D with a video

## 11. Google Business Profile

Only after Google approves API access. Redirect: `/oauth/google/callback`.

- [ ] A, B, C
- [ ] The button and its link work

## 12. TikTok

Redirect: `/oauth/tiktok/callback`. Needs the public address.

- [ ] A
- [ ] Send a video: it arrives in your TikTok inbox
- [ ] PostAcross shows it under "Needs you", not as published
- [ ] Finish it in the TikTok app, then "Mark as posted"

## 13. WhatsApp

Webhook: `/webhooks/whatsapp`. Permanent token, App Secret, verify token.

- [ ] Meta accepts the webhook address
- [ ] A message from your second number appears in the Inbox
- [ ] Your reply arrives on the phone
- [ ] Create a template, see it approved, send it
- [ ] After 24 hours of silence, a free-text reply is refused with a clear message

## 14. Messages, results and alerts

Do these on each connected network that offers them.

- [ ] Switch on auto-replies for one account. Comment a keyword from your second account: one reply arrives, not repeated
- [ ] Send a direct message: it reaches the Inbox and you can answer
- [ ] An older comment, from before you switched on, is left alone
- [ ] Broadcast to yourself only
- [ ] After 6 hours, compare Analytics figures and follower count with the network's own
- [ ] Settings > Alerts: send a test by email, Telegram and ntfy

## Phone app and notifications

Needs your public https address.

- [ ] Android (Chrome): menu > "Install app". The icon opens PostAcross full screen
- [ ] iPhone (Safari): Share > "Add to Home Screen", then open it from the icon
- [ ] Enter the password inside the installed app, and check it is remembered
- [ ] Settings > Alerts > "Turn on for this device", allow, then "Send a test"
- [ ] With the app closed, make a post need approval: a notification arrives within about five minutes
- [ ] Tapping it opens Approvals

## Team sign-in

- [ ] Set an owner password (Settings > Team), add a second person with their own
- [ ] In a private window, sign in as them: their role limits apply
- [ ] Limit that person to one workspace: they cannot see the others
- [ ] With an AI key saved: write a post from a short brief, suggest ideas, and suggest a reply in the Inbox
- [ ] Ten wrong passwords locks that email for 15 minutes
- [ ] On your phone and in the installed app, signing in is remembered
- [ ] After signing in on your public address, "Reconnect" one account

## Stories and the browser extension

- [ ] Facebook story: one picture, then one video
- [ ] Instagram story: one picture, then one video (needs the public address)
- [ ] Load the `extension` folder, click its button on any page: Compose opens with the title and address

## 15. Sharing and automation

- [ ] Client review link opens on your phone, off your home network; approve a post from it
- [ ] LinkedIn company Page (after approval): tick the whole-Page box, reconnect, and compare impressions with the Page's own analytics
- [ ] Facebook and Instagram: in Analytics, switch on figures and tick the extra permission; a day later "Whole Page and account figures" on the followers tab matches Meta Business Suite (the Page needs 100 likes)
- [ ] RSS auto-draft: a new article becomes a draft within an hour or two
- [ ] API key: list accounts and create a draft
- [ ] Connect Claude or another assistant to `/mcp` with a drafts-only key and ask for a draft

## 16. Competitors

- [ ] Paste a Bluesky profile address: posts appear and match the profile
- [ ] Paste a Mastodon profile address: posts appear and match the profile
- [ ] Paste an Instagram business profile (first switch on figures for your own Instagram account, tick the extra permission and reconnect): posts appear, or note Meta's exact message
- [ ] Add a LinkedIn competitor's post by hand, then paste several from a spreadsheet
- [ ] "Where to head next" makes sense against what you can see on those profiles

## Results

| Network | Date | Passed | Failed | Exact error message (no secrets) |
|---|---|---|---|---|
| LinkedIn profile | | | | |
| LinkedIn Page | | | | |
| Facebook | | | | |
| Instagram | | | | |
| X | | | | |
| Mastodon | | | | |
| Bluesky | | | | |
| Telegram | | | | |
| Discord | | | | |
| Threads | | | | |
| Pinterest | | | | |
| YouTube | | | | |
| Google Business | | | | |
| TikTok | | | | |
| WhatsApp | | | | |

## Reporting a problem

Send: the network, the test letter or step, what you expected, what happened, and the exact message. For each network that passes, the README note about what has not been tried live should be updated.
