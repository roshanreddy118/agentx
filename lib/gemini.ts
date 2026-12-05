// Server-only Gemini wrapper using the REST API directly (no SDK needed).
const MODEL = "gemini-2.5-flash";
const BASE = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}`;

interface GeminiPart { text: string }
interface GeminiContent { role: "user" | "model"; parts: GeminiPart[] }

interface GeminiResponse {
  candidates?: Array<{
    content: { parts: GeminiPart[] };
    finishReason: string;
  }>;
}

export async function generate(prompt: string): Promise<string> {
  const key = process.env.GEMINI_API_KEY ?? "";
  const res = await fetch(`${BASE}:generateContent?key=${key}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }] satisfies GeminiContent[],
      generationConfig: { temperature: 0.3, maxOutputTokens: 2048 },
    }),
  });
  if (!res.ok) {
    throw new Error(`Gemini failed (${res.status}): ${await res.text()}`);
  }
  const data: GeminiResponse = await res.json();
  return data.candidates?.[0]?.content?.parts?.map((p) => p.text).join("") ?? "";
}
