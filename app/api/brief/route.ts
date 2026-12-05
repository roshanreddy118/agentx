// Generates the issued brief as a real PDF (PDF 1.4, standard Helvetica fonts).
// Hand-rolled: no PDF library dependency — the brief is plain text lines, which
// is exactly what a minimal content stream handles well.

interface BriefBody {
  result?: {
    domain: string;
    brief: string;
    ledger?: { elapsedMs: number; agentCostUsd: number; firmBillUsd: number };
    companyData?: {
      basic_info?: { name?: string };
      [k: string]: unknown;
    } | null;
    flags?: Array<{ id: string; label: string; detail: string }>;
  };
  decisions?: Record<string, "approved" | "overridden">;
}

interface Line {
  t: string;
  size: number;
  bold?: boolean;
  gray?: boolean;
  sp?: number; // extra space after (pt)
}

// PDF streams must be pure ASCII (WinAnsi single-byte): transliterate
// common typography to ASCII equivalents, then drop anything left over.
const ASCII_MAP: Array<[RegExp, string]> = [
  [/[\u2012\u2013\u2014\u2015]/g, "-"], // dashes
  [/[\u00B7\u2022\u2027]/g, "-"],       // middots
  [/[\u2018\u2019\u201B]/g, "'"],
  [/[\u201C\u201D]/g, '"'],
  [/\u00A0/g, " "],
  [/\u2026/g, "..."],
  [/\u00A9/g, "(c)"], [/\u00AE/g, "(r)"], [/\u2122/g, "(tm)"],
];
const esc = (s: string) => {
  let t = s;
  for (const [re, rep] of ASCII_MAP) t = t.replace(re, rep);
  t = t.normalize("NFKD").replace(/[\u0300-\u036F]/g, "");
  return t.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)").replace(/[^\x20-\x7E]/g, "");
};

function wrap(text: string, maxChars: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = "";
  for (const w of words) {
    if ((cur + " " + w).trim().length > maxChars && cur) {
      lines.push(cur);
      cur = w;
    } else cur = (cur + " " + w).trim();
  }
  if (cur) lines.push(cur);
  return lines.length ? lines : [""];
}

// strip markdown decoration the md() renderer would normally consume
function plain(src: string): string {
  return src
    .replace(/^#{1,4}\s*/gm, "")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/\*(.+?)\*/g, "$1")
    .replace(/^[-*]\s+/gm, "• ")
    .replace(/^---+$/gm, "");
}

function fmtUsd(n?: number) {
  if (n == null) return "n/a";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
  return `$${n.toLocaleString("en-US", { maximumFractionDigits: 0 })}`;
}
const fmtMs = (ms: number) => (ms >= 60000 ? `${(ms / 60000).toFixed(1)}m` : `${(ms / 1000).toFixed(0)}s`);

export async function POST(req: Request) {
  const body = (await req.json()) as BriefBody;
  const r = body.result;
  if (!r?.brief) {
    return new Response(JSON.stringify({ error: "result required" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }
  const decisions = body.decisions ?? {};
  const name = r.companyData?.basic_info?.name ?? r.domain;
  const led = r.ledger;

  // ---- build the document lines ----
  const lines: Line[] = [
    { t: "AGENTX · THE FIRM", size: 9, gray: true, sp: 2 },
    { t: `DUE-DILIGENCE BRIEF — ${name}`, size: 16, bold: true, sp: 4 },
    { t: `Domain: ${r.domain} · Issued by AgentX (agent-run professional services)`, size: 9, gray: true, sp: 6 },
  ];
  if (led) {
    lines.push({
      t: `Delivered in ${fmtMs(led.elapsedMs)} - Agent cost $${led.agentCostUsd.toFixed(2)} - Traditional firm billing ${fmtUsd(led.firmBillUsd)}`,
      size: 9,
      gray: true,
      sp: 12,
    });
  }

  const flags = r.flags ?? [];
  if (flags.length) {
    lines.push({ t: "PARTNER REVIEW - human judgment applied", size: 11, bold: true, sp: 6 });
    for (const f of flags) {
      const d = decisions[f.id] ?? "pending";
      lines.push({ t: `[${d.toUpperCase()}] ${f.label}`, size: 9, bold: d === "overridden", sp: 1 });
      for (const l of wrap(f.detail, 95)) lines.push({ t: `  ${l}`, size: 8.5, gray: true, sp: 1 });
      if (d === "overridden") {
        lines.push({
          t: "  Partner overrode this item - carried as a caveat / open item in this brief.",
          size: 8.5,
          sp: 4,
        });
      }
    }
    lines.push({ t: "", size: 6, sp: 6 });
  }

  lines.push({ t: "THE BRIEF", size: 11, bold: true, sp: 6 });
  for (const para of plain(r.brief).split(/\n{2,}/)) {
    const size = para.length < 60 && /^[A-Z0-9]/.test(para) ? 9.5 : 9;
    for (const l of wrap(para.replace(/\n/g, " "), 100)) {
      lines.push({ t: l, size, sp: 2, bold: size === 9.5 });
    }
    lines.at(-1) && (lines.at(-1)!.sp = 5);
  }
  lines.push({ t: "", size: 6, sp: 4 });
  lines.push({
    t: "This brief was researched, sourced and written by agents. Human partners resolved the flagged judgment items above.",
    size: 8,
    gray: true,
  });

  // ---- paginate: 612x792pt page, 54pt margins ----
  interface PlacedLine extends Line {
    y: number;
  }
  const pages: PlacedLine[][] = [];
  let page: PlacedLine[] = [];
  let y = 792 - 64;
  for (const ln of lines) {
    const h = ln.size * 1.35 + (ln.sp ?? 0);
    if (page.length && y - h < 60) {
      pages.push(page);
      page = [];
      y = 792 - 64;
    }
    page.push({ ...ln, y });
    y -= h;
  }
  pages.push(page);

  // ---- assemble PDF bytes ----
  const objs: string[] = []; // 1-indexed object bodies
  const N = pages.length;
  const firstPageObj = 5;

  const pageObjs: string[] = [];
  const contentObjs: string[] = [];
  pages.forEach((pg, i) => {
    const contentId = firstPageObj + N + i;
    let stream = "";
    for (const ln of pg) {
      const font = ln.bold ? "/F2" : "/F1";
      const color = ln.gray ? "0.35 0.35 0.35 rg" : "0 0 0 rg";
      stream += `BT ${color} ${font} ${ln.size} Tf 54 ${ln.y.toFixed(1)} Td (${esc(ln.t)}) Tj ET\n`;
    }
    // footer (ASCII only; esc it anyway for safety)
    stream += `BT 0.4 0.4 0.4 rg /F1 7.5 Tf 54 42 Td (${esc(
      `AgentX - The Firm - due diligence delivered by agents, judgment by partners - page ${i + 1}/${N}`
    )}) Tj ET\n`;
    pageObjs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>`
    );
    contentObjs.push(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  });
  const kids = pageObjs.map((_, i) => `${firstPageObj + i} 0 R`).join(" ");

  objs[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${N} >>`;
  objs[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objs[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  pageObjs.forEach((p, i) => (objs[firstPageObj + i] = p));
  contentObjs.forEach((c, i) => (objs[firstPageObj + N + i] = c));

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 1; i < objs.length; i++) {
    offsets[i] = pdf.length;
    pdf += `${i} 0 obj\n${objs[i]}\nendobj\n`;
  }
  const xrefPos = pdf.length;
  const count = objs.length; // objects 1..count-1
  pdf += `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) {
    pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`;

  const bytes = new TextEncoder().encode(pdf);
  return new Response(bytes, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="brief-${r.domain}.pdf"`,
    },
  });
}
