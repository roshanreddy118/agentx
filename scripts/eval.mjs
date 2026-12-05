// Golden-set eval: measures the enrichment pipeline against known facts,
// with latency. Evidence for the hackathon, not just a demo.
// Run: node scripts/eval.mjs  (loads .env.local itself)
import { readFileSync } from "node:fs";

const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
for (const line of env.split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2];
}

// domain → expected company name in CrustData enrich
const GOLDEN = [
  ["stripe.com", "Stripe"],
  ["linear.app", "Linear"],
  ["vercel.com", "Vercel"],
  ["notion.so", "Notion"],
  ["figma.com", "Figma"],
];

let pass = 0;
const rows = [];

for (const [domain, expected] of GOLDEN) {
  const t0 = Date.now();
  try {
    const res = await fetch("https://api.crustdata.com/company/enrich", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.CRUSTDATA_API_KEY}`,
        "Content-Type": "application/json",
        "x-api-version": "2025-11-01",
      },
      body: JSON.stringify({ domains: [domain], fields: ["basic_info", "funding", "headcount"] }),
    });
    const data = await res.json();
    const c = data[0]?.matches?.[0]?.company_data;
    const name = c?.basic_info?.name ?? "";
    // substring: enrich top match may be a regional entity (e.g. notion.so → "Notion Korea")
    const ok = res.ok && name.toLowerCase().includes(expected.toLowerCase());
    const ms = Date.now() - t0;
    if (ok) pass++;
    rows.push({ domain, expected, name: name || "(none)", ok, ms,
      founded: c?.basic_info?.year_founded ?? "—",
      headcount: c?.basic_info?.employee_count_range ?? "—" });
  } catch (e) {
    rows.push({ domain, expected, name: `error: ${e.message.slice(0, 60)}`, ok: false, ms: Date.now() - t0 });
  }
}

console.log("GOLDEN SET — company enrichment correctness\n");
for (const r of rows) {
  console.log(`${r.ok ? "✓" : "✗"} ${r.domain.padEnd(14)} → "${r.name}" (founded ${r.founded}, headcount ${r.headcount}) · ${r.ms}ms`);
}

const avg = Math.round(rows.reduce((s, r) => s + r.ms, 0) / rows.length);
console.log(`\n${pass}/${rows.length} correct · avg enrich latency ${avg}ms`);

// Gemini synthesis smoke check: canned data in, brief sections out
const t1 = Date.now();
const gm = await fetch(
  `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
  {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: `
You are a senior analyst at an AI-run professional services firm.
Produce a due-diligence brief (max 200 words) with sections:
1) Company snapshot 2) Key risks & opportunities.
Data: {"basic_info":{"name":"Acme","year_founded":2021,"employee_count_range":"11-50"}}
After the brief, output the line: ---JUDGMENT_FLAGS---
then one line: FLAG|Test flag|Missing revenue data.`.trim() }] }],
      generationConfig: { temperature: 0.3, maxOutputTokens: 1024 },
    }),
  }
);
const gmData = await gm.json();
const out = gmData.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") ?? "";
const gmOk = gm.ok && /snapshot/i.test(out) && /risks/i.test(out) && /---JUDGMENT_FLAGS---/.test(out) && /FLAG\|/.test(out);
const gmMs = Date.now() - t1;
console.log(`${gmOk ? "✓" : "✗"} Gemini synthesis: brief sections + judgment flags parsed · ${gmMs}ms`);

if (pass < GOLDEN.length || !gmOk) process.exit(1);
console.log("\nEval passed.");
