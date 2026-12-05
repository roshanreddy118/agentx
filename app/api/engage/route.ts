import { enrichCompany, searchPeople, searchJobs, CompanyData, PersonProfile, JobListing } from "@/lib/crustdata";
import { scrape } from "@/lib/olostep";
import { generate } from "@/lib/gemini";

export interface WorkStep {
  tool: string;
  status: "running" | "done" | "error";
  summary: string;
}

export interface Ledger {
  elapsedMs: number;
  agentCostUsd: number;   // rough estimate: provider credits consumed
  firmBillUsd: number;    // what a traditional firm would bill for this
}

export interface JudgmentFlag {
  id: string;
  label: string;
  detail: string;
}

export interface EngageResult {
  domain: string;
  companyData: CompanyData | null;
  people: PersonProfile[];
  jobs: JobListing[];
  scrapeMarkdown: string | null;
  brief: string;
  ledger: Ledger;
  flags: JudgmentFlag[];
  error?: string;
}

function sse(obj: unknown) {
  return `data: ${JSON.stringify(obj)}\n\n`;
}

// Rough cost model (conservative estimates, server-side only)
// Olostep scrape: ~$0.005 | CrustData enrich: ~$0.02 | CrustData people: ~$0.01 | jobs: ~$0.01
// Gemini 2.5 Flash: ~3k tokens total ≈ $0.025
const AGENT_COST_USD = 0.005 + 0.02 + 0.01 + 0.01 + 0.025; // $0.07

// What a traditional research firm would bill for the same brief.
// Scales with company complexity: analyst hours grow with headcount,
// funding history and multi-entity structure. ~$750/hr blended.
function estimateFirmBill(c: CompanyData | null): number {
  if (!c) return 900; // small/unknown entity: ~1.2 analyst hours
  const range = c.basic_info?.employee_count_range ?? "";
  const byHeadcount: Record<string, number> = {
    "1-10": 600,
    "11-50": 750,
    "51-200": 1000,
    "201-500": 1250,
    "501-1000": 1500,
    "1001-5000": 2000,
    "5001-10000": 2600,
  };
  let bill = byHeadcount[range] ?? 1500;
  if (range === "10000+") bill = 3200;

  // funding complexity: many rounds → more diligence work
  const rounds = Number(c.funding?.num_funding_rounds ?? 0);
  if (rounds > 10) bill += 400;
  else if (rounds > 5) bill += 200;

  // big hiring surface → more to verify
  const total = Number(c.headcount?.total ?? 0);
  if (total > 5000) bill += 300;

  return bill;
}

export async function POST(req: Request) {
  const { domain } = (await req.json()) as { domain?: string };
  if (!domain?.trim()) {
    return new Response(JSON.stringify({ error: "domain required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  const clean = domain.trim().replace(/^https?:\/\//, "").replace(/\/.*/, "");
  const startedAt = Date.now();

  const stream = new ReadableStream({
    async start(controller) {
      const enc = new TextEncoder();
      const send = (obj: unknown) => controller.enqueue(enc.encode(sse(obj)));

      async function run<T>(
        tool: string,
        runningMsg: string,
        fn: () => Promise<T>,
        summarize: (v: T) => string
      ): Promise<{ ok: true; value: T } | { ok: false; err: string }> {
        send({ type: "step", tool, status: "running", summary: runningMsg });
        try {
          const value = await fn();
          send({ type: "step", tool, status: "done", summary: summarize(value) });
          return { ok: true, value };
        } catch (e) {
          const err = (e as Error).message.slice(0, 120);
          send({ type: "step", tool, status: "error", summary: err });
          return { ok: false, err };
        }
      }

      const [companyR, peopleR, jobsR, scrapeR] = await Promise.all([
        run(
          "CrustData · Company Enrich",
          `Enriching ${clean}`,
          () => enrichCompany(clean),
          (c) => `Got profile: ${c?.basic_info?.name ?? clean}`
        ),
        run(
          "CrustData · People Search",
          `Finding people at ${clean}`,
          () => searchPeople(clean, 5),
          (p) => `Found ${p.length} profiles`
        ),
        run(
          "CrustData · Jobs Search",
          `Scanning job listings`,
          () => searchJobs(clean, 5),
          (j) => `Found ${j.length} open roles`
        ),
        run(
          "Olostep · Scrape",
          `Reading https://${clean}`,
          () => scrape(`https://${clean}`, ["markdown"]),
          (r) => `Scraped ${r.result.markdown_content?.split(" ").length ?? 0} words`
        ),
      ]);

      const companyData = companyR.ok ? companyR.value : null;
      const people = peopleR.ok ? peopleR.value : [];
      const jobs = jobsR.ok ? jobsR.value : [];
      const scrapeMarkdown = scrapeR.ok ? scrapeR.value.result.markdown_content ?? null : null;

      send({ type: "step", tool: "Gemini 2.5 Flash · Brief", status: "running", summary: "Synthesising brief & flagging judgment items…" });

      const ctx = `
You are a senior analyst at an AI-run professional services firm.
Given the data below, produce two things for ${clean}:

A) A due-diligence brief (max 500 words).
   Sections: 1) Company snapshot 2) Business model & market position 3) Team signals 4) Hiring signals 5) Website presence 6) Key risks & opportunities.
   Be direct, specific, use numbers from the data.

B) AFTER the brief, on a new line, output exactly this separator:
   ---JUDGMENT_FLAGS---
   Then list 2-3 items that require a human partner's judgment before the brief can be issued.
   Each item on its own line in this exact format:
   FLAG|<short label>|<one sentence explaining the conflict or uncertainty>
   Only flag genuine conflicts or missing data that change the conclusion — not minor gaps.

--- CRUSTDATA: Company Profile ---
${JSON.stringify(companyData?.basic_info ?? {}, null, 2)}
Funding: ${JSON.stringify(companyData?.funding ?? {}, null, 2)}
Headcount: ${JSON.stringify(companyData?.headcount ?? {}, null, 2)}
Revenue: ${JSON.stringify(companyData?.revenue ?? {}, null, 2)}
Locations: ${JSON.stringify(companyData?.locations ?? [], null, 2)}

--- CRUSTDATA: People (sample) ---
${people
  .slice(0, 5)
  .map((p) => `${p.basic_profile?.name ?? "?"} — ${p.basic_profile?.headline ?? p.basic_profile?.normalized_title?.matched_title ?? ""}`)
  .join("\n")}

--- CRUSTDATA: Open Roles (sample) ---
${jobs.slice(0, 5).map((j) => `${j.job_details?.title ?? "?"} · ${j.location?.raw ?? ""}`).join("\n")}

--- OLOSTEP: Website scrape (first 2000 chars) ---
${(scrapeMarkdown ?? "").slice(0, 2000)}
`.trim();

      let rawOutput = "";
      let brief = "Brief generation failed.";
      let flags: JudgmentFlag[] = [];
      let error: string | undefined;

      try {
        rawOutput = await generate(ctx);

        // Split brief from judgment flags
        const sep = rawOutput.indexOf("---JUDGMENT_FLAGS---");
        if (sep !== -1) {
          brief = rawOutput.slice(0, sep).trim();
          // strip Gemini's "A) Due-Diligence Brief..." label line if present
          brief = brief.replace(/^\s*A\)[^\n]*\n+/, "");
          const flagBlock = rawOutput.slice(sep + "---JUDGMENT_FLAGS---".length).trim();
          flags = flagBlock
            .split("\n")
            .filter((l) => l.startsWith("FLAG|"))
            .map((l, i) => {
              const parts = l.split("|");
              return {
                id: `flag-${i}`,
                label: parts[1]?.trim() ?? `Item ${i + 1}`,
                detail: parts[2]?.trim() ?? "",
              };
            });
        } else {
          brief = rawOutput.trim();
        }

        send({ type: "step", tool: "Gemini 2.5 Flash · Brief", status: "done", summary: `Brief ready · ${flags.length} judgment item${flags.length !== 1 ? "s" : ""} flagged` });
      } catch (e) {
        error = (e as Error).message;
        send({ type: "step", tool: "Gemini 2.5 Flash · Brief", status: "error", summary: error.slice(0, 120) });
      }

      const ledger: Ledger = {
        elapsedMs: Date.now() - startedAt,
        agentCostUsd: AGENT_COST_USD,
        firmBillUsd: estimateFirmBill(companyData),
      };

      const result: EngageResult = {
        domain: clean,
        companyData,
        people,
        jobs,
        scrapeMarkdown,
        brief,
        ledger,
        flags,
        ...(error ? { error } : {}),
      };

      send({ type: "result", result });
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
    },
  });
}
