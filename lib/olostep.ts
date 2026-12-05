// Server-only Olostep wrapper. Never import from client components.
const BASE = "https://api.olostep.com/v1";

async function olostep<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${process.env.OLOSTEP_API_KEY}`,
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  if (!res.ok) {
    throw new Error(`Olostep ${path} failed (${res.status}): ${await res.text()}`);
  }
  return res.json() as Promise<T>;
}

export interface ScrapeResult {
  id: string;
  retrieve_id: string;
  url: string;
  result: {
    markdown_content?: string | null;
    html_content?: string | null;
    text_content?: string | null;
    json_content?: string | null; // stringified JSON — parse when present
    page_metadata?: Record<string, unknown>;
    [k: string]: unknown;
  };
}

export async function scrape(url: string, formats: string[] = ["markdown"]) {
  return olostep<ScrapeResult>("/scrapes", {
    method: "POST",
    body: JSON.stringify({ url_to_scrape: url, formats }),
  });
}

export async function getScrape(scrapeId: string) {
  return olostep<ScrapeResult>(`/scrapes/${scrapeId}`);
}

export async function answer(question: string, sources: string[] = []) {
  return olostep<{ answer?: string }>("/answers", {
    method: "POST",
    body: JSON.stringify({ question, ...(sources.length ? { sources } : {}) }),
  });
}
