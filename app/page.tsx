"use client";

import { useState, useCallback, useRef } from "react";

// ---------- types ----------
interface Person {
  basic_profile?: {
    name?: string;
    headline?: string;
    current_title?: string;
    location?: { full_location?: string };
    normalized_title?: { matched_title?: string };
  };
}

interface Job {
  job_details?: { title?: string; employment_type?: string };
  location?: { raw?: string };
}

interface CompanyData {
  basic_info?: {
    name?: string;
    description?: string;
    website?: string;
    year_founded?: number;
    employee_count_range?: string;
    company_type?: string;
    logo_permalink?: string;
  };
  funding?: {
    total_investment_usd?: number;
    num_funding_rounds?: number;
    last_round_type?: string;
    valuation_usd?: number;
  };
  headcount?: { range?: string; total?: number };
  revenue?: { estimated?: { lower_bound_usd?: number; upper_bound_usd?: number } };
  locations?: Array<{ city?: string; state?: string; country?: string }>;
}

interface Ledger {
  elapsedMs: number;
  agentCostUsd: number;
  firmBillUsd: number;
}

interface JudgmentFlag {
  id: string;
  label: string;
  detail: string;
}

interface EngageResult {
  domain: string;
  companyData: CompanyData | null;
  people: Person[];
  jobs: Job[];
  scrapeMarkdown: string | null;
  brief: string;
  ledger: Ledger;
  flags: JudgmentFlag[];
  error?: string;
}

type FlagDecision = "approved" | "overridden";

interface QaMsg {
  role: "q" | "a";
  text: string;
}

interface Engagement {
  domain: string;
  status: "running" | "done";
  liveSteps: Step[];
  result?: EngageResult;
  // partner gate decisions: flagId → decision
  decisions: Record<string, FlagDecision>;
  issued: boolean;
  // client follow-ups answered by the agent from the case file
  qa: QaMsg[];
  qaBusy?: boolean;
}

interface Step {
  tool: string;
  status: "running" | "done" | "error";
  summary: string;
}

// ---------- helpers ----------
function md(src: string): string {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return esc(src)
    .replace(/^### (.*)$/gm, "<h4>$1</h4>")
    .replace(/^## (.*)$/gm, "<h3>$1</h3>")
    .replace(/^# (.*)$/gm, "<h3>$1</h3>")
    .replace(/^---+$/gm, "<hr/>")
    .replace(/^\s*[*-] (.*)$/gm, "<li>$1</li>")
    .replace(/^\d+\. (.*)$/gm, "<li>$1</li>")
    .replace(/(<li>[\s\S]*?<\/li>)(?!\s*<li>)/g, "<ul>$1</ul>")
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/\n{2,}/g, "<br/><br/>")
    .replace(/(?<!<\/h\d>|<\/ul>|<hr\/>)\n(?!<)/g, "<br/>");
}

const fmtUsd = (n?: number) =>
  n == null
    ? "—"
    : n >= 1e9
    ? `$${(n / 1e9).toFixed(1)}B`
    : n >= 1e6
    ? `$${(n / 1e6).toFixed(0)}M`
    : `$${n}`;

const fmtMs = (ms: number) =>
  ms >= 60000 ? `${(ms / 60000).toFixed(1)}m` : `${(ms / 1000).toFixed(1)}s`;

// ---------- component ----------
export default function Home() {
  const [domain, setDomain] = useState("");
  const [engagements, setEngagements] = useState<Engagement[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const patchEng = (dom: string, fn: (e: Engagement) => Engagement) =>
    setEngagements((prev) => prev.map((e) => (e.domain === dom ? fn(e) : e)));

  const runEngagement = useCallback(
    async (dom: string) => {
      const clean = dom.trim().replace(/^https?:\/\//, "").replace(/\/.*/, "");
      if (!clean || busy) return;
      setDomain(""); // clear both intake forms so the next run starts fresh
      setBusy(true);
      setActive(clean);
      setEngagements((prev) => [
        { domain: clean, status: "running" as const, liveSteps: [], decisions: {}, issued: false, qa: [] },
        ...prev.filter((e) => e.domain !== clean),
      ]);

      const patch = (fn: (e: Engagement) => Engagement) => patchEng(clean, fn);
      const ac = new AbortController();
      abortRef.current = ac;

      try {
        const res = await fetch("/api/engage", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ domain: clean }),
          signal: ac.signal,
        });
        if (!res.body) throw new Error("no stream");

        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += dec.decode(value, { stream: true });
          const parts = buf.split("\n\n");
          buf = parts.pop() ?? "";
          for (const part of parts) {
            const line = part.replace(/^data: /, "").trim();
            if (!line) continue;
            const msg = JSON.parse(line);
            if (msg.type === "step") {
              patch((e) => {
                const steps = [...e.liveSteps];
                const idx = steps.findIndex((s) => s.tool === msg.tool);
                if (idx >= 0) steps[idx] = msg;
                else steps.push(msg);
                return { ...e, liveSteps: steps };
              });
            } else if (msg.type === "result") {
              patch((e) => ({ ...e, status: "done", result: msg.result }));
            }
          }
        }
      } catch (e) {
        patch((eng) => ({
          ...eng,
          status: "done",
          result: {
            domain: clean,
            companyData: null,
            people: [],
            jobs: [],
            scrapeMarkdown: null,
            brief: `Engagement failed: ${(e as Error).message}`,
            ledger: { elapsedMs: 0, agentCostUsd: 0, firmBillUsd: 0 },
            flags: [],
          },
        }));
      } finally {
        setBusy(false);
      }
    },
    [busy]
  );

  const decide = (domain: string, flagId: string, decision: FlagDecision) =>
    patchEng(domain, (e) => ({
      ...e,
      decisions: { ...e.decisions, [flagId]: decision },
    }));

  const issue = (domain: string) =>
    patchEng(domain, (e) => ({ ...e, issued: true }));

  const [qaInput, setQaInput] = useState("");

  const ask = async (eng: Engagement, question: string) => {
    const q = question.trim();
    if (!eng.result || !q || eng.qaBusy) return;
    setQaInput("");
    // pair up prior Q/A turns for context
    const history = eng.qa.reduce<Array<{ q: string; a: string }>>((acc, m, i, arr) => {
      if (m.role === "q" && arr[i + 1]?.role === "a") acc.push({ q: m.text, a: arr[i + 1].text });
      return acc;
    }, []);
    patchEng(eng.domain, (e) => ({ ...e, qa: [...e.qa, { role: "q", text: q }], qaBusy: true }));
    try {
      const res = await fetch("/api/ask", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: q,
          domain: eng.domain,
          companyData: eng.result.companyData,
          people: eng.result.people,
          jobs: eng.result.jobs,
          scrapeMarkdown: eng.result.scrapeMarkdown,
          brief: eng.result.brief,
          partnerDecisions: eng.decisions,
          history,
        }),
      });
      const data = await res.json();
      const answer = data.answer ?? `Answer failed: ${data.error ?? res.status}`;
      patchEng(eng.domain, (e) => ({
        ...e,
        qa: [...e.qa, { role: "a", text: answer }],
        qaBusy: false,
      }));
    } catch (err) {
      patchEng(eng.domain, (e) => ({
        ...e,
        qa: [...e.qa, { role: "a", text: `Answer failed: ${(err as Error).message}` }],
        qaBusy: false,
      }));
    }
  };

  const downloadBrief = async (eng: Engagement) => {
    if (!eng.result) return;
    try {
      const res = await fetch("/api/brief", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ result: eng.result, decisions: eng.decisions }),
      });
      if (!res.ok) throw new Error(`PDF failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `brief-${eng.domain}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      alert(`Could not generate PDF: ${(e as Error).message}`);
    }
  };

  const activeEng = engagements.find((e) => e.domain === active);
  const r = activeEng?.result;
  const c = r?.companyData;
  const hq = c?.locations?.[0];
  const rev = c?.revenue?.estimated;
  const fund = c?.funding;

  // Gate: all flags must be decided before issuing
  const allDecided =
    r?.flags != null &&
    r.flags.length > 0 &&
    r.flags.every((f) => activeEng?.decisions[f.id] != null);

  const noFlags = r?.flags != null && r.flags.length === 0;

  return (
    <div className="firm-root">
      <header className="firm-header">
        <h1 className="mono">AGENTX · THE FIRM</h1>
        <span className="stamp mono">Engagement desk — partners on decisions only</span>
      </header>

      {/* ── left rail: open engagements ── */}
      <aside className="firm-rail">
        <div className="rail-label">Open engagements</div>
        {engagements.length === 0 && (
          <div style={{ fontSize: 11, color: "rgba(16,20,24,0.4)" }}>No engagements yet</div>
        )}
        {engagements.map((e) => (
          <div
            key={e.domain}
            className={`engagement-item mono ${e.domain === active ? "active" : ""}`}
            onClick={() => setActive(e.domain)}
          >
            <span>{e.domain}</span>
            <span className={`st ${e.issued ? "issued" : e.status}`}>
              {e.issued ? "issued" : e.status}
            </span>
          </div>
        ))}

        {/* new engagement input while one is active */}
        {active && (
          <form
            style={{ marginTop: 16 }}
            onSubmit={(e) => {
              e.preventDefault();
              runEngagement(domain);
            }}
          >
            <input
              className="mono rail-input"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="new domain…"
              aria-label="New domain"
            />
            <button className="rail-btn" disabled={busy || !domain.trim()} type="submit">
              + engage
            </button>
          </form>
        )}
      </aside>

      {/* ── main: client sheet ── */}
      <main className="firm-main">
        {!activeEng && (
          <div className="intake">
            <h2>Open an engagement</h2>
            <p>
              Hand the firm a company domain. Agents run the whole job: enrich the company,
              source its people, scan its hiring, read its website, synthesise the brief.
              You only step in at the judgment gate.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runEngagement(domain);
              }}
            >
              <input
                value={domain}
                onChange={(e) => setDomain(e.target.value)}
                placeholder="stripe.com"
                aria-label="Company domain"
                type="text"
              />
              <button disabled={busy || !domain.trim()} type="submit">
                {busy ? "Working…" : "Engage"}
              </button>
            </form>
          </div>
        )}

        {activeEng && (r || activeEng.liveSteps.length > 0) && (
          <>
            {/* company header */}
            <div className="sheet-header">
              {c?.basic_info?.logo_permalink && (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={c.basic_info.logo_permalink} alt={`${c.basic_info?.name} logo`} />
              )}
              <div style={{ flex: 1 }}>
                <h2>{c?.basic_info?.name ?? activeEng.domain}</h2>
                <div className="meta mono">
                  {c?.basic_info?.website ?? `https://${activeEng.domain}`}
                  {c?.basic_info?.year_founded ? ` · founded ${c.basic_info.year_founded}` : ""}
                  {hq ? ` · HQ ${[hq.city, hq.country].filter(Boolean).join(", ")}` : ""}
                </div>
              </div>
              {activeEng.issued && (
                <div className="issued-badge mono">ISSUED</div>
              )}
            </div>

            {/* kv facts */}
            <div className="kv-grid">
              <div className="kv">
                <div className="k">Type</div>
                <div className="v">{c?.basic_info?.company_type ?? "—"}</div>
              </div>
              <div className="kv">
                <div className="k">Headcount</div>
                <div className="v">{c?.basic_info?.employee_count_range ?? c?.headcount?.total ?? "—"}</div>
              </div>
              <div className="kv">
                <div className="k">Revenue est.</div>
                <div className="v mono">
                  {rev?.lower_bound_usd
                    ? `${fmtUsd(rev.lower_bound_usd)}–${fmtUsd(rev.upper_bound_usd)}`
                    : "—"}
                </div>
              </div>
              <div className="kv">
                <div className="k">Total raised</div>
                <div className="v mono">
                  {fund?.total_investment_usd
                    ? `${fmtUsd(fund.total_investment_usd)} · ${fund.num_funding_rounds ?? "?"} rounds`
                    : "—"}
                </div>
              </div>
              <div className="kv">
                <div className="k">People found</div>
                <div className="v mono">{r?.people.length ?? "—"}</div>
              </div>
              <div className="kv">
                <div className="k">Open roles</div>
                <div className="v mono">{r?.jobs.length ?? "—"}</div>
              </div>
              <div className="kv">
                <div className="k">Website words</div>
                <div className="v mono">{r?.scrapeMarkdown?.split(" ").length ?? "—"}</div>
              </div>
            </div>

            {/* people */}
            {r?.people && r.people.length > 0 && (
              <div className="panel">
                <h3>People · sourced by CrustData</h3>
                <div className="body">
                  {r.people.map((p, i) => (
                    <div key={i} className="person-row">
                      <div>
                        <div>{p.basic_profile?.name ?? "—"}</div>
                        <div style={{ fontSize: 11, opacity: 0.6 }}>
                          {p.basic_profile?.headline?.slice(0, 90) ??
                            p.basic_profile?.current_title ??
                            ""}
                        </div>
                      </div>
                      <div style={{ fontSize: 11, opacity: 0.6, whiteSpace: "nowrap" }}>
                        {p.basic_profile?.location?.full_location ?? ""}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* jobs */}
            {r?.jobs && r.jobs.length > 0 && (
              <div className="panel">
                <h3>Hiring · open roles</h3>
                <div className="body">
                  {r.jobs.map((j, i) => (
                    <div key={i} className="job-row">
                      <div>{j.job_details?.title ?? "—"}</div>
                      <div style={{ fontSize: 11, opacity: 0.6, whiteSpace: "nowrap" }}>
                        {j.location?.raw ?? ""}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* brief */}
            {r?.brief && (
              <>
                <div className="brief-label mono">Agent deliverable</div>
                <div className="brief md" dangerouslySetInnerHTML={{ __html: md(r.brief) }} />
              </>
            )}

            {/* ── judgment gate ── */}
            {r && r.flags.length > 0 && !activeEng.issued && (
              <div className="gate">
                <div className="gate-header">
                  <span className="gate-title mono">Partner review required</span>
                  <span className="gate-sub">
                    Resolve each item before issuing. You are the only human in this loop.
                  </span>
                </div>
                {r.flags.map((f) => {
                  const dec = activeEng.decisions[f.id];
                  return (
                    <div key={f.id} className={`flag-row ${dec ?? ""}`}>
                      <div className="flag-body">
                        <div className="flag-label">{f.label}</div>
                        <div className="flag-detail">{f.detail}</div>
                      </div>
                      <div className="flag-actions">
                        <button
                          className={`flag-btn approve ${dec === "approved" ? "active" : ""}`}
                          onClick={() => decide(activeEng.domain, f.id, "approved")}
                        >
                          Approve
                        </button>
                        <button
                          className={`flag-btn override ${dec === "overridden" ? "active" : ""}`}
                          onClick={() => decide(activeEng.domain, f.id, "overridden")}
                        >
                          Override
                        </button>
                      </div>
                      {dec === "overridden" && (
                        <div className="flag-caveat mono">
                          Overridden — carried as a caveat / open item in the issued brief
                        </div>
                      )}
                    </div>
                  );
                })}
                <button
                  className="issue-btn mono"
                  disabled={!allDecided}
                  onClick={() => issue(activeEng.domain)}
                >
                  {allDecided ? "Issue brief →" : `${r.flags.filter((f) => !activeEng.decisions[f.id]).length} item${r.flags.filter((f) => !activeEng.decisions[f.id]).length !== 1 ? "s" : ""} remaining`}
                </button>
              </div>
            )}

            {/* ── ledger bar ── */}
            {r && (activeEng.issued || noFlags) && (
              <div className="ledger">
                <div className="ledger-inner">
                  <div className="ledger-stat">
                    <span className="ledger-k">Delivered in</span>
                    <span className="ledger-v mono">{fmtMs(r.ledger.elapsedMs)}</span>
                  </div>
                  <div className="ledger-sep" />
                  <div className="ledger-stat">
                    <span className="ledger-k">Agent cost</span>
                    <span className="ledger-v mono">${r.ledger.agentCostUsd.toFixed(2)}</span>
                  </div>
                  <div className="ledger-sep" />
                  <div className="ledger-stat">
                    <span className="ledger-k">Traditional firm</span>
                    <span className="ledger-v mono">{fmtUsd(r.ledger.firmBillUsd)}</span>
                  </div>
                  <div className="ledger-sep" />
                  <div className="ledger-stat">
                    <span className="ledger-k">Cost reduction</span>
                    <span className="ledger-v mono ok">
                      {((1 - r.ledger.agentCostUsd / r.ledger.firmBillUsd) * 100).toFixed(1)}%
                    </span>
                  </div>
                  <button
                    className="download-btn mono"
                    onClick={() => downloadBrief(activeEng)}
                  >
                    ↓ Download brief (PDF)
                  </button>
                </div>
              </div>
            )}

            {/* show ledger while gate is open too, but without download */}
            {r && r.flags.length > 0 && !activeEng.issued && (
              <div className="ledger ledger--pending">
                <div className="ledger-inner">
                  <div className="ledger-stat">
                    <span className="ledger-k">Delivered in</span>
                    <span className="ledger-v mono">{fmtMs(r.ledger.elapsedMs)}</span>
                  </div>
                  <div className="ledger-sep" />
                  <div className="ledger-stat">
                    <span className="ledger-k">Agent cost</span>
                    <span className="ledger-v mono">${r.ledger.agentCostUsd.toFixed(2)}</span>
                  </div>
                  <div className="ledger-sep" />
                  <div className="ledger-stat">
                    <span className="ledger-k">Traditional firm</span>
                    <span className="ledger-v mono">{fmtUsd(r.ledger.firmBillUsd)}</span>
                  </div>
                  <div className="ledger-sep" />
                  <div className="ledger-stat">
                    <span className="ledger-k">Cost reduction</span>
                    <span className="ledger-v mono ok">
                      {((1 - r.ledger.agentCostUsd / r.ledger.firmBillUsd) * 100).toFixed(1)}%
                    </span>
                  </div>
                  <span className="ledger-pending mono">awaiting partner review</span>
                </div>
              </div>
            )}

            {/* ── follow-up Q&A: the client talks to the agent, not a person ── */}
            {r && activeEng.status === "done" && (
              <div className="panel qa-panel">
                <h3>Client follow-up · answered from the case file</h3>
                <div className="body">
                  {activeEng.qa.length === 0 && (
                    <div style={{ fontSize: 11, opacity: 0.5 }}>
                      Ask anything about {c?.basic_info?.name ?? activeEng.domain}. The agent
                      answers only from the data it gathered — no person, no new research.
                    </div>
                  )}
                  {activeEng.qa.map((m, i) => (
                    <div key={i} className={`qa-msg ${m.role}`}>
                      {m.text}
                    </div>
                  ))}
                  {activeEng.qaBusy && (
                    <div className="qa-msg a" style={{ opacity: 0.5 }}>Working…</div>
                  )}
                  <form
                    className="qa-form"
                    onSubmit={(e) => {
                      e.preventDefault();
                      ask(activeEng, qaInput);
                    }}
                  >
                    <input
                      value={qaInput}
                      onChange={(e) => setQaInput(e.target.value)}
                      placeholder="e.g. What's their biggest concentration risk?"
                      aria-label="Follow-up question"
                    />
                    <button disabled={!qaInput.trim() || activeEng.qaBusy} type="submit">
                      Ask
                    </button>
                  </form>
                </div>
              </div>
            )}
          </>
        )}
      </main>

      {/* ── right rail: work log ── */}
      <aside className="firm-log">
        <div className="rail-label">Work log</div>
        {(activeEng?.liveSteps.length ?? 0) === 0 && !activeEng?.result && (
          <div style={{ fontSize: 11, color: "rgba(16,20,24,0.4)" }}>
            Idle. The firm is waiting for work.
          </div>
        )}
        {activeEng?.liveSteps.map((s, i) => (
          <div key={i} className={`log-entry mono ${s.status}`}>
            <div className="t">{s.tool}</div>
            <div className="s">{s.summary}</div>
          </div>
        ))}
      </aside>
    </div>
  );
}
