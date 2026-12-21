# Vault Finance MCP server

Lets Claude (Claude Code, Claude Desktop or any MCP client) read and organize
your finances in Vault through a **scoped, expiring API token**. It runs on your
own computer over stdio and talks to your Vault server over the LAN or Tailscale;
nothing is exposed to the internet.

## What Claude can and can't do

The server enforces this, not the MCP process. Two token scopes:

| Scope | Can | Can't |
|---|---|---|
| `organize` (default) | read accounts, transactions, reports, budgets, bills, goals…; create/rename/delete categories, add rules, recategorize, set budgets, bills, goals, buckets; rename accounts; trigger a bank sync | sign in, mint tokens, manage devices or members, link/unlink banks, change bank/AI settings, import or delete transactions, delete accounts, update the server, export CSV |
| `read` | everything readable above | change anything |

Tokens expire (default 180 days, max 365) and can be revoked at any time.
Only a SHA-256 hash of the secret is stored on the server.

## Setup

1. **Make a token** (owner only), on the server:

   ```bash
   docker compose exec server vault api-token create Claude          # organize scope
   docker compose exec server vault api-token create Claude --read-only
   docker compose exec server vault api-tokens                       # list
   docker compose exec server vault api-token revoke <id>
   ```

   or with an owner session: `POST /api/v1/api-tokens {"name":"Claude","scope":"organize"}`.
   The token (`vfk_…`) is shown once.

2. **Build**: `pnpm install && pnpm --filter @vault/mcp build`

3. **Run** with these environment variables:

   | Variable | Example |
   |---|---|
   | `VAULT_URL` | `https://vault.local:8443` |
   | `VAULT_TOKEN` | `vfk_…` — keep it in a keyring or secrets manager, not in a config file |
   | `VAULT_CERT_SHA256` | the server certificate's SHA-256 (the same pin the desktop app shows/keeps). Required for the default self-signed certificate; the token is sent only after it matches. |

   Example launcher that reads the token from the GNOME/KDE keyring:

   ```bash
   #!/bin/bash
   export VAULT_URL=https://vault.local:8443
   export VAULT_CERT_SHA256=<server cert sha256>
   VAULT_TOKEN=$(secret-tool lookup service vault-finance client claude-mcp) || exit 1
   export VAULT_TOKEN
   exec node /path/to/vault-finance/apps/mcp/dist/index.js
   ```

   Store the token once with
   `secret-tool store --label="Vault Finance – Claude" service vault-finance client claude-mcp`,
   then register the launcher: `claude mcp add --scope user vault-finance -- /path/to/launcher`.

## Tools

`vault_list_accounts`, `vault_list_categories`, `vault_search_transactions`,
`vault_merchant_summary` (merchants grouped with totals and current categories —
the starting point for designing categories), `vault_create_category`,
`vault_update_category`, `vault_delete_category`, `vault_update_transaction`,
`vault_recategorize_merchant`, `vault_list_rules`, `vault_add_rule`,
`vault_delete_rule`, `vault_autocategorize`, plus `vault_get` (any readable route)
and `vault_change` (any organizing route) for budgets, bills, goals and the rest.

## Check

```bash
VAULT_URL=http://127.0.0.1:<port> VAULT_TOKEN=vfk_… pnpm --filter @vault/mcp smoke
```

runs against a server with test data: reads, creates a category and rule,
auto-categorizes, and checks that a sign-in route is refused.
