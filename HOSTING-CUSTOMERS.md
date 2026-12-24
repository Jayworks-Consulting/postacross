# Hosting PostAcross for a customer

For when you run a copy for someone else (a hosted plan). Each customer gets their **own** service, volume and key, because PostAcross keeps everything in one database file and runs as one process. Never put two customers in one copy.

> Not yet tried with a real customer. It builds on `DEPLOY-RAILWAY.md`, which has not been tried on a live Railway deploy either. Try it with a test customer first.

## Set up a customer
1. Follow `DEPLOY-RAILWAY.md` steps 1 to 3 for a new service, with its own volume mounted at `/data`.
2. Use a **new** `POSTACROSS_KEY` and a **new** `POSTACROSS_PASSWORD` for this customer. Never reuse them across customers. Keep them in your password manager, not in the repository or in a chat.
3. Set `POSTACROSS_PLAN` to what they bought: `standard` (5 channels, one person), `team` (10), `pro` (30) or `ultimate` (100). People are unlimited from Team up. Switched-off accounts and the sample workspace do not use up channels. The customer cannot change this: they have no access to your service variables.
4. Give the service its own address (generated or the customer's own domain with `POSTACROSS_PUBLIC_URL`). Turn on **volume backups** in Railway.
5. Hand over: the address and the shared password. Ask the customer to open **Settings > Team**, give the owner an email and set a password, which switches on personal sign-in. After that the shared password is no longer needed by the customer, and you can change it.
6. The customer still needs their own developer app on the networks that require one (LinkedIn, Meta, X and so on). Offer help with approvals as the paid extra, and set each app's redirect address to the customer's address (see `DEPLOY-RAILWAY.md` step 4).

## Change a plan
Change `POSTACROSS_PLAN` in that customer's service variables and redeploy. Moving up takes effect at once. Moving down removes nothing: the customer keeps what they have and simply cannot add more channels or people until they are under the new limit. Tell them before you downgrade.

## Look after it
- The daily database copy and the volume backups protect against mistakes. Check that a backup restores before the first customer relies on it.
- Update by redeploying from the repository. Keep a note of which version each customer is on.
- Watch each service's `/health` and its log.
- One instance only: never turn on replicas.

## When a customer leaves
1. Ask them to download their data from **Settings > Data and backup** (an export file, with no tokens or passwords in it).
2. Stop the service. Keep the volume for the period your terms promise, then delete it, and tell them when.
3. Tell them to remove the connection from each network's developer app, since their sealed tokens were stored on your volume.

## What this does not do
- Limits are only enforced on copies you host. A copy someone runs themselves has none, because the code is open source.
- Nothing here takes payment or switches a plan automatically. Billing is set up with a payment provider, and you change `POSTACROSS_PLAN` by hand.
