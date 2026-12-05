// Server-only Crustdata wrapper. Never import from client components.
const BASE = "https://api.crustdata.com";
const VERSION = "2025-11-01";

async function crust<T>(path: string, body?: unknown): Promise<T> {
  const key = process.env.CRUSTDATA_API_KEY ?? "";
  const res = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "x-api-version": VERSION,
    },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Crustdata ${path} → ${res.status}: ${text.slice(0, 300)}`);
  }
  return res.json() as Promise<T>;
}

export interface BasicInfo {
  name?: string;
  description?: string;
  website?: string;
  year_founded?: number;
  employee_count_range?: string;
  company_type?: string;
  logo_permalink?: string;
  professional_network_url?: string;
  status?: string;
}

export interface CompanyData {
  basic_info?: BasicInfo;
  funding?: Record<string, unknown>;
  headcount?: Record<string, unknown>;
  revenue?: Record<string, unknown>;
  locations?: Record<string, unknown>;
  [k: string]: unknown;
}

/** Enrich a company by domain. Returns the top match's company_data or null. */
export async function enrichCompany(domain: string): Promise<CompanyData | null> {
  const rows = await crust<Array<{
    matches: Array<{ confidence_score: number; company_data: CompanyData | null }>;
  }>>("/company/enrich", {
    domains: [domain],
    fields: ["basic_info", "funding", "headcount", "revenue", "locations"],
  });
  return rows[0]?.matches?.[0]?.company_data ?? null;
}

export interface PersonProfile {
  crustdata_person_id?: number;
  basic_profile?: {
    name?: string;
    headline?: string;
    current_title?: string;
    location?: { country?: string; full_location?: string };
    professional_network_name?: string;
    profile_picture_permalink?: string;
    normalized_title?: { matched_title?: string; department?: string };
  };
  experience?: {
    employment_details?: {
      current?: Array<{
        name?: string;
        title?: string;
        start_date?: string;
        company_website?: string;
      }>;
    };
  };
}

/** Search people currently or recently at a domain. */
export async function searchPeople(domain: string, limit = 5): Promise<PersonProfile[]> {
  // (.) = array contains operator per the live API
  const data = await crust<{ profiles?: PersonProfile[] }>("/person/search", {
    filters: {
      field: "experience.employment_details.company_domains",
      type: "(.)",
      value: domain,
    },
    limit,
    fields: ["basic_profile", "experience.employment_details.current"],
  });
  return data.profiles ?? [];
}

export interface JobListing {
  job_details?: { title?: string; employment_type?: string };
  location?: { raw?: string; city?: string; country?: string };
}

/** Search open job listings at a company domain. */
export async function searchJobs(domain: string, limit = 5): Promise<JobListing[]> {
  const data = await crust<{ job_listings?: JobListing[] }>("/job/search", {
    filters: {
      field: "company.basic_info.primary_domain",
      type: "=",
      value: domain,
    },
    limit,
    fields: ["job_details.title", "job_details.employment_type", "location"],
  });
  return data.job_listings ?? [];
}
