// One runnable check: exercises every provider with the real keys.
// Run: node scripts/verify.mjs  (loads .env.local itself)
import { readFileSync } from "node:fs";

const env = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
for (const line of env.split("\n")) {
  const m = line.match(/^([A-Z_]+)=(.*)$/);
  if (m) process.env[m[1]] = m[2];
}

const assert = (cond, msg) => {
  if (!cond) { console.error(`✗ ${msg}`); process.exit(1); }
  console.log(`✓ ${msg}`);
};

// 1. Olostep: scrape example.com (the spec's verification)
const ol = await fetch("https://api.olostep.com/v1/scrapes", {
  method: "POST",
  headers: { Authorization: `Bearer ${process.env.OLOSTEP_API_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ url_to_scrape: "https://example.com", formats: ["markdown"] }),
});
const olData = await ol.json();
assert(ol.ok && olData.result?.markdown_content?.length > 0, "Olostep scrape of example.com returns markdown");

// 2. CrustData: enrich stripe.com
const cd = await fetch("https://api.crustdata.com/company/enrich", {
  method: "POST",
  headers: {
    Authorization: `Bearer ${process.env.CRUSTDATA_API_KEY}`,
    "Content-Type": "application/json",
    "x-api-version": "2025-11-01",
  },
  body: JSON.stringify({ domains: ["stripe.com"], fields: ["basic_info"] }),
});
const cdData = await cd.json();
assert(cd.ok && cdData[0]?.matches?.[0]?.company_data?.basic_info?.name === "Stripe", "CrustData enrich returns Stripe");

// 3. Gemini: one word answer
const gm = await fetch(
  `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${process.env.GEMINI_API_KEY}`,
  {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: "Say the word: ready" }] }] }),
  }
);
const gmData = await gm.json();
assert(gm.ok && (gmData.candidates?.[0]?.content?.parts?.[0]?.text ?? "").length > 0, "Gemini generateContent responds");

console.log("\nAll provider checks passed.");
