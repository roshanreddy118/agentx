# AgentX · The Firm

An agent-run due-diligence service. You hand the firm a company domain; its agents run
the whole job and deliver the brief:

| Tool | Job |
|---|---|
| **CrustData** | Company enrichment, people sourcing, open-role scanning |
| **Olostep** | Website scrape (markdown) |
| **Gemini 2.5 Flash** | Synthesises the due-diligence brief from all sources |

The UI is styled as an internal ops tool at a professional services firm: left rail of
engagements, client due-diligence sheet in the middle, live work log on the right.

## Run locally

```bash
cp .env.example .env.local   # fill in the three keys
npm install
npm run dev                  # http://localhost:3000
```

## Verify providers

```bash
node scripts/verify.mjs
```

Checks Olostep (scrape example.com), CrustData (enrich stripe.com) and Gemini with the
real keys from `.env.local`.

## Eval — measured evidence

```bash
node scripts/eval.mjs
```

Golden set of 5 well-known domains: asserts CrustData enrich returns the right company,
measures latency per call, and smoke-checks that Gemini emits the brief sections and
parseable judgment flags. Latest run: 5/5 correct, avg enrich 1.4s, synthesis ~2s.

## Architecture

- `lib/olostep.ts` — `POST /v1/scrapes` wrapper (Bearer auth)
- `lib/crustdata.ts` — company enrich / person search / job search
  (requires `x-api-version: 2025-11-01`)
- `lib/gemini.ts` — `generateContent` on `gemini-2.5-flash`
- `app/api/engage/route.ts` — runs all data tools in parallel, then Gemini synthesis
- `app/api/ask/route.ts` — follow-up Q&A: Gemini answers grounded in the engagement's
  case file (with [CrustData]/[Website]/[Brief] citations); no new research, no person
- `app/page.tsx` — the engagement desk UI

All API keys are server-side only (`.env.local`, gitignored). No key ever reaches the
browser.

## Notes on the CrustData API surface (learned live)

- Person search filter field: `experience.employment_details.company_domains`,
  operator `(.)` (array-contains)
- Job search filter field: `company.basic_info.primary_domain`
- Enrich `fields` values: `basic_info`, `funding`, `headcount`, `revenue`, `locations`
  (not `funding_summary` etc.)

## Demo script (60s)

1. Type `stripe.com` → Engage
2. Work log lights up right rail (5 tools)
3. Client sheet fills: logo, headcount, founding year, revenue
4. Scroll: people sourced, open roles, then the brief
5. Partner review gate: approve/override the flagged judgment items, issue the brief
6. Ledger: 90 seconds vs. a $2,000+ traditional firm bill — download the deliverable
7. Client follow-up: ask "what's their biggest concentration risk?" — the agent answers
   from the case file with citations, no person involved
8. Run a second domain (e.g. `linear.app`) — left rail keeps both engagements
