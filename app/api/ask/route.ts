import { generate } from "@/lib/gemini";

// Follow-up Q&A: the client (which holds the engagement's case file) sends
// the gathered data plus a question; Gemini answers grounded ONLY in that data.
// Stateful sessions are unnecessary — the case file is the state.

interface AskBody {
  question?: string;
  domain?: string;
  companyData?: Record<string, unknown> | null;
  people?: Array<Record<string, unknown>>;
  jobs?: Array<Record<string, unknown>>;
  scrapeMarkdown?: string | null;
  brief?: string;
  partnerDecisions?: Record<string, string>;
  history?: Array<{ q: string; a: string }>;
}

export async function POST(req: Request) {
  const body = (await req.json()) as AskBody;
  const question = body.question?.trim();
  if (!question) {
    return new Response(JSON.stringify({ error: "question required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const history = (body.history ?? [])
    .slice(-4) // ponytail: last 4 turns only — keeps the prompt bounded; full history is rarely needed for diligence follow-ups
    .map((h) => `Q: ${h.q}\nA: ${h.a}`)
    .join("\n\n");

  const prompt = `
You are the engagement analyst at AgentX, an AI-run due-diligence firm. A client is asking
follow-up questions about ${body.domain ?? "the company"}. Work only from the case file below:
you may interpret and draw conclusions from it, but every factual claim must trace to the file —
no outside knowledge, no invented numbers. Cite the source of each claim inline as
[CrustData], [Website] or [Brief]. If the case file truly cannot support an answer, say so.

${history ? `--- CONVERSATION SO FAR ---\n${history}\n` : ""}
--- CASE FILE: CrustData company profile ---
${JSON.stringify(body.companyData ?? {}, null, 2).slice(0, 4000)}

--- CASE FILE: People (sample) ---
${(body.people ?? []).slice(0, 5).map((p) => JSON.stringify(p.basic_profile ?? {})).join("\n").slice(0, 1000)}

--- CASE FILE: Open roles (sample) ---
${(body.jobs ?? []).slice(0, 5).map((j) => JSON.stringify(j.job_details ?? j)).join("\n").slice(0, 500)}

--- CASE FILE: Website scrape (first 6000 chars) ---
${(body.scrapeMarkdown ?? "").slice(0, 6000)}

--- CASE FILE: Issued brief ---
${(body.brief ?? "").slice(0, 4000)}

--- PARTNER DECISIONS (human judgment already applied) ---
${JSON.stringify(body.partnerDecisions ?? {})}

--- CLIENT QUESTION ---
${question}

Answer in under 200 words. Be direct and specific. Use numbers from the case file when available.`.trim();

  try {
    const answer = await generate(prompt);
    return new Response(JSON.stringify({ answer }), {
      headers: { "Content-Type": "application/json" },
    });
  } catch (e) {
    return new Response(JSON.stringify({ error: (e as Error).message.slice(0, 200) }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }
}
