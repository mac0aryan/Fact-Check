// supabase/functions/factcheck/index.ts
//
// The Fact-Check Agent — backend pipeline.
// Flow: PDF (base64) -> extract text -> extract claims (Gemini) ->
//       search each claim (SerpAPI) -> verdict per claim (Gemini) -> return JSON
//
// Required secrets (set via `supabase secrets set` or the Lovable/Supabase dashboard):
//   GEMINI_API_KEY   - Google AI Studio API key
//   SERPAPI_KEY      - SerpAPI key
// Optional:
//   GEMINI_MODEL     - defaults to "gemini-2.0-flash"
//   MAX_CLAIMS       - defaults to 10 (caps SerpAPI usage on free tier)

import { extractText, getDocumentProxy } from "https://esm.sh/unpdf@0.11.0";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface Claim {
  claim_text: string;
  category: "statistic" | "date" | "financial" | "technical" | "percentage" | "other";
  context: string;
}

interface Verdict {
  verdict: "Verified" | "Inaccurate" | "False" | "Unverifiable";
  confidence: "High" | "Medium" | "Low";
  explanation: string;
  correct_fact?: string;
  source_url?: string;
}

interface ClaimResult extends Claim, Verdict {
  search_sources: { title: string; link: string }[];
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    const GEMINI_API_KEY = Deno.env.get("GEMINI_API_KEY");
    const SERPAPI_KEY = Deno.env.get("SERPAPI_KEY");
    const GEMINI_MODEL = Deno.env.get("GEMINI_MODEL") ?? "gemini-2.0-flash";
    const MAX_CLAIMS = Number(Deno.env.get("MAX_CLAIMS") ?? "10");

    if (!GEMINI_API_KEY || !SERPAPI_KEY) {
      return jsonResponse(
        { error: "Server is missing GEMINI_API_KEY or SERPAPI_KEY secrets." },
        500
      );
    }

    const { fileBase64, fileName } = await req.json();
    if (!fileBase64) {
      return jsonResponse({ error: "No file provided. Expected { fileBase64 } in body." }, 400);
    }

    // 1. Decode + extract text from PDF
    const pdfBytes = base64ToUint8Array(fileBase64);
    const pdf = await getDocumentProxy(pdfBytes);
    const { text } = await extractText(pdf, { mergePages: true });

    if (!text || text.trim().length < 50) {
      return jsonResponse({ error: "Could not extract readable text from this PDF." }, 422);
    }

    // 2. Extract checkable claims via Gemini
    const claims = await extractClaims(text, GEMINI_API_KEY, GEMINI_MODEL, MAX_CLAIMS);

    if (claims.length === 0) {
      return jsonResponse({
        fileName,
        textLength: text.length,
        claims: [],
        summary: { verified: 0, inaccurate: 0, false: 0, unverifiable: 0 },
        message: "No specific checkable claims (stats, dates, figures) were found in this document.",
      });
    }

    // 3. Verify each claim: search the web, then ask Gemini for a verdict
    //    Run in small concurrent batches to respect API rate limits.
    const results: ClaimResult[] = [];
    const BATCH_SIZE = 3;
    for (let i = 0; i < claims.length; i += BATCH_SIZE) {
      const batch = claims.slice(i, i + BATCH_SIZE);
      const batchResults = await Promise.all(
        batch.map((claim) => verifyOneClaim(claim, GEMINI_API_KEY, GEMINI_MODEL, SERPAPI_KEY))
      );
      results.push(...batchResults);
    }

    const summary = {
      verified: results.filter((r) => r.verdict === "Verified").length,
      inaccurate: results.filter((r) => r.verdict === "Inaccurate").length,
      false: results.filter((r) => r.verdict === "False").length,
      unverifiable: results.filter((r) => r.verdict === "Unverifiable").length,
    };

    return jsonResponse({
      fileName,
      textLength: text.length,
      claims: results,
      summary,
    });
  } catch (err) {
    console.error(err);
    return jsonResponse({ error: String(err?.message ?? err) }, 500);
  }
});

// ---------- helpers ----------

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
  });
}

function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.includes(",") ? base64.split(",")[1] : base64;
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function callGemini(
  prompt: string,
  apiKey: string,
  model: string,
  schema: Record<string, unknown>
): Promise<any> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseSchema: schema,
        temperature: 0.1,
      },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Gemini API error (${res.status}): ${errText}`);
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned no content.");
  return JSON.parse(text);
}

async function extractClaims(
  text: string,
  apiKey: string,
  model: string,
  maxClaims: number
): Promise<Claim[]> {
  const prompt = `You are a fact-checking assistant. Read the marketing/document text below and extract specific, checkable factual claims: statistics, percentages, dates, financial figures, technical specs, named studies, or comparative numbers.

Ignore vague marketing language with no concrete number or date (e.g. "industry-leading", "best-in-class", "trusted by thousands").

Return up to ${maxClaims} of the MOST significant, independently-verifiable claims, prioritizing ones with specific numbers, dates, or named sources.

For each claim give:
- claim_text: the claim as close to verbatim as possible
- category: one of statistic, date, financial, technical, percentage, other
- context: the full sentence it appeared in, for context

DOCUMENT TEXT:
"""
${text.slice(0, 30000)}
"""`;

  const schema = {
    type: "object",
    properties: {
      claims: {
        type: "array",
        items: {
          type: "object",
          properties: {
            claim_text: { type: "string" },
            category: {
              type: "string",
              enum: ["statistic", "date", "financial", "technical", "percentage", "other"],
            },
            context: { type: "string" },
          },
          required: ["claim_text", "category", "context"],
        },
      },
    },
    required: ["claims"],
  };

  const parsed = await callGemini(prompt, apiKey, model, schema);
  return (parsed.claims ?? []).slice(0, maxClaims);
}

async function searchWeb(query: string, apiKey: string) {
  const url = `https://serpapi.com/search.json?q=${encodeURIComponent(
    query
  )}&api_key=${apiKey}&num=5&hl=en`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`SerpAPI error (${res.status})`);
  const data = await res.json();

  const organic = (data.organic_results ?? []).slice(0, 5).map((r: any) => ({
    title: r.title,
    snippet: r.snippet,
    link: r.link,
    date: r.date,
  }));

  return {
    organic,
    answer_box: data.answer_box ?? null,
    knowledge_graph: data.knowledge_graph ?? null,
  };
}

async function verifyOneClaim(
  claim: Claim,
  apiKey: string,
  model: string,
  serpKey: string
): Promise<ClaimResult> {
  let searchResults;
  try {
    searchResults = await searchWeb(claim.claim_text, serpKey);
  } catch (e) {
    searchResults = { organic: [], answer_box: null, knowledge_graph: null, error: String(e) };
  }

  const prompt = `You are a meticulous fact-checker. You are given a CLAIM extracted from a document, and LIVE WEB SEARCH RESULTS gathered just now. Decide whether the claim holds up.

CLAIM: "${claim.claim_text}"
CONTEXT IT APPEARED IN: "${claim.context}"
CATEGORY: ${claim.category}
TODAY'S DATE: ${new Date().toISOString().slice(0, 10)}

LIVE WEB SEARCH RESULTS (JSON):
${JSON.stringify(searchResults, null, 2)}

Rules for your verdict:
- "Verified": current, reliable web data confirms the claim as stated.
- "Inaccurate": the claim was likely once true but is outdated, or is a number that has since changed, or is partially correct but imprecise. ALWAYS provide correct_fact and source_url for this verdict.
- "False": web data directly contradicts the claim, or no credible evidence supports it at all. ALWAYS provide correct_fact (the actual reality) and source_url if available.
- "Unverifiable": search results are insufficient or irrelevant to judge either way. Use this sparingly, only when truly no signal exists.

Respond strictly in the JSON schema given.`;

  const schema = {
    type: "object",
    properties: {
      verdict: { type: "string", enum: ["Verified", "Inaccurate", "False", "Unverifiable"] },
      confidence: { type: "string", enum: ["High", "Medium", "Low"] },
      explanation: { type: "string" },
      correct_fact: { type: "string" },
      source_url: { type: "string" },
    },
    required: ["verdict", "confidence", "explanation"],
  };

  let verdict: Verdict;
  try {
    verdict = await callGemini(prompt, apiKey, model, schema);
  } catch (e) {
    verdict = {
      verdict: "Unverifiable",
      confidence: "Low",
      explanation: `Could not complete verification: ${String(e)}`,
    };
  }

  return {
    ...claim,
    ...verdict,
    search_sources: (searchResults.organic ?? []).map((o: any) => ({
      title: o.title,
      link: o.link,
    })),
  };
}
