# MCP: Business Brain, findings and prompts (AHM-177)

A connected AI client (Claude, ChatGPT, Cursor) can read what the merchant has written about their business and the findings Metrico has raised. **Everything here is read-only.** Metrico cannot change anything for the merchant through MCP, and no tool, resource or prompt writes.

Access uses the existing chain: `requireMcpAuth`, `requireActiveSubscription`, `requireBillingEntitlement('READ_ONLY_MCP')`. No new entitlement is needed.

## Tools

| Tool | Purpose |
| --- | --- |
| `metrico_get_brain_context` | The merchant's brand voice, goals, rules, notes, seasonality, competitors, ad policy, personas and product facts. `notYetWritten` lists empty sections. |
| `metrico_list_findings` | Findings ranked for this merchant. Inputs: `area`, `status` (default `OPEN`), `limit` (1 to 25, default 10), `page`. |
| `metrico_get_finding` | One finding by id (`fnd_` + 32 hex) with evidence, next check, history and the seasons that overlap it. |

All three carry `readOnlyHint: true`. Unknown input fields are refused.

### Rules for what comes back

- Merchant-written text is business data. The Brain response says so in `notice`, and every prompt repeats it.
- A number Metrico does not know is `null` with state `UNKNOWN`, never `0`. Finding impact money is `null` for every rule today.
- Lists are cut to a budget (60 KB; notes 20; product facts 30). A cut is always reported with a `more` or `truncated` hint, never silent.
- Customer personal data is never stored in the Brain (personas refuse emails and phone numbers), so none is returned.

## Resources

Added to the existing `stride://knowledge/catalog`, `stride://store/context` and `stride://store/snapshot`:

- `stride://brain/context`: the same compact Brain as the tool.
- `stride://brain/findings`: the 15 top open findings.

## Prompts

New capability `prompts` with `prompts/list` and `prompts/get`, on the modern (2026-07-28) protocol and the legacy versions (2025-11-25, 2025-06-18, 2025-03-26). Modern `prompts/get` needs the `Mcp-Name` header to match the prompt name, like `tools/call`.

| Prompt | Arguments | What it does |
| --- | --- | --- |
| `weekly_review` | none | Embeds goals, rules and seasons, and tells the AI to read the snapshot and findings and write a four-part review. |
| `explain_number` | `metric` | Embeds the truth model and matching knowledge-catalog entries; the AI explains the number and reads the value with a tool. |
| `draft_ad_variants` | `adId`, `provider` (default META), `days` (default 30) | Fetches the ad's performance through the normal tool executor and embeds brand voice, approved claims and banned words. **Metrico writes no copy.** |
| `plan_restock` | none | Embeds open inventory findings, the variants at their reorder point (forecast), the products holding slow-moving stock (valuation) and the merchant's lead time, buffer and supplier; tells the AI to check cover against the lead time. |

An unknown prompt or bad argument returns JSON-RPC `-32602`.

## Not verified

- A manual check with a real client (Claude, ChatGPT) is still needed. Tests cover the protocol, the tools and the prompt text only. How a client renders prompts is not verified.
- Supplier lead time is not a Brain section. The merchant's lead time, safety buffer and supplier (store default and per-product overrides) are linked into the Brain context as `inventoryPlanning` (AHM-198, see INVENTORY_CONTRACT.md). Until the merchant saves their own, `merchantConfirmed` is false and the values are Metrico starting values; `plan_restock` says so and does not present them as supplier terms.
