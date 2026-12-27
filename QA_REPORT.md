# QA report, 27 December 2026

Audit of everything in this repository except `backup/ui-v1` (the old interface, kept on purpose).

Priority: **P0** data loss or exposure, or anything that stops the product working; **P1** wrong or unsafe behaviour a user would hit; **P2** a real fault with a narrower reach; **P3** polish. Only faults that were fixed or are still open are listed.

## How it was checked
- Code review of security, business logic and front end.
- `npm test`: 146 tests before, 157 after (11 new in `test/audit.test.js`). Result is under "Test results".
- Headless Edge against a throwaway copy with sample data: 34 screens at 1280px and 375px, light and dark; every tab and view switch at 1280px; the post window; the screens as editor, approver and viewer. Checked for script errors, error messages, sideways scrolling, unnamed controls, broken images and stray text, and screenshots were looked at.
- Bio page, printable report, client review page and sales page at 1280px and 375px.
- Extension: read through only. Launchers: Windows version line and macOS syntax only; neither was double-clicked.

## Fixed: safety and security
| # | P | Problem | Cause | Fix |
|---|---|---|---|---|
| S1 | P1 | A new contact, person or client link could inherit a deleted one's messages, comments or decisions (contacts could cross workspaces) | Row numbers are reused and references were left behind | References cleared or filtered by workspace; old orphans cleared at startup |
| S2 | P1 | A client link could comment on posts it does not show | No check on the post | Only waiting posts, or ones that link already spoke on |
| S3 | P2 | A bad AI key or unreachable service gave a confusing failure; an old key could stay unsealed | Missing validation and error handling | Validated, explained, sealed at load |
| S4 | P2 | Some private address ranges were not blocked for outgoing requests | Incomplete block list | Added 198.18/15, 192.0.0/24, NAT64 and 6to4 |
| S5 | P3 | A badly encoded address caused a server error | Decoding not guarded | Treated as not found |

## Fixed: publishing and data
| # | P | Problem | Fix |
|---|---|---|---|
| L1 | P1 | Editing a part-sent post during its retry wait sent it twice to the accounts already done | Editing is refused; duplicate instead |
| L2 | P1 | A Telegram broadcast to a contact with no address went to the public channel | Counted as "by hand"; the sender refuses |
| L3 | P1 | Extra pictures or a video were silently dropped and the post showed as published | Refused when saving and before sending; Telegram now sends video, and long text follows the file |
| L4 | P1 | Stopping the app mid-send could send the post again | Marked as sending, then held for a person to check; shutdown waits up to 25 seconds |
| L5 | P2 | The link added to a post was not counted against the length limit | Counted when saving and in the Compose checks |
| L6 | P2 | Imports turned "12,345" or "n/a" into 0, and blank text or account could match the wrong row | Read or reported; blanks match nothing |
| L7 | P2 | Engagement rate divided all engagements by only the posts that had view figures | Both sides use the same posts |
| L8 | P2 | Approving long after the planned time posted at once | Stays approved, waiting for a new date |
| L9 | P2 | Deleted posts and categories stayed referenced; lists over the limit dropped the newest | References cleared; newest first |
| L10 | P3 | Odd input caused server errors; impossible dates accepted; search ignored `_` and `%`; skipped clock-change times moved the wrong way; some feed characters shown raw | Plain refusals and corrected handling; indexes added for the busiest lookups |

## Fixed: interface
| # | P | Problem | Fix |
|---|---|---|---|
| F1 | P1 | A quick double click could send an action twice | Identical requests in flight are joined |
| F2 | P2 | Viewers and approvers were offered buttons that only fail | Hidden or explained |
| F3 | P2 | The post window showed "nullnull" | Empty parts left out |
| F4 | P2 | Lost focus, unlabelled fields, file pickers and dialogs hard to use by keyboard | Focus kept, labels linked, Tab order fixed |
| F5 | P2 | Some accent colours and faint text were hard to read | Contrast adjusted for each theme |
| F6 | P2 | Video attachments showed as broken pictures; drafts in Settings could go stale; Enter in the client name box approved a post | Corrected |
| F7 | P3 | Dialogs stayed open after changing screen; key shortcuts and timers could be dropped while loading; text symbols used as icons; review pages showed internal post numbers; the sales page printed with blank sections | Corrected |
| F8 | P2 | Windows and macOS launchers did not say when Node.js was too old; Windows opened the browser before the server was ready | Version check; short delay |

## Test results
157 of 157 pass on Windows with Node.js, and every changed script passes a syntax check. On a heavily loaded machine some earlier runs failed only because a child server took longer to start than the test allowed; those time limits were raised, with the assertions unchanged. The GitHub workflow also passed on Ubuntu and Windows for commit 437fc78.

## Still open or not verified
- **No network has been tried live in this audit.** Telegram video, and every adapter change, is tested against stand-ins or by reading only.
- Never tried: a live Railway deploy, phone notifications, the extension loaded in a browser, the macOS launcher on a Mac.
- Not covered: load and speed testing, screen reader testing, a full keyboard pass, Safari and Firefox.
- A client review page shows comments left through any client link on the same post. Decide whether clients should see each other's.
- Sales page: needs a business contact address in `landing/config.js`, a lawyer's check of `terms.html` with the governing country, and hosted plans stay "Coming soon" until hosting is proven.

## Scores
Judgement from the evidence above, not a measurement.

| Part | Score | Ready? |
|---|---|---|
| App (server and interface) | 82 | Yes for self-run use after a test post on each network you rely on |
| Public pages (bio, report, review, sign-in) | 85 | Yes; sign-in page not rechecked visually |
| Sales page | 75 | Not until the contact address and terms are done |
| Browser extension | 65 | Not until loaded and tried |
| Launchers | 70 | Double-click each once first |
| Hosted deployment | 55 | No: never deployed |
