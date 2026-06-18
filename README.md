# Fact-Check Agent

A web app that reads an uploaded PDF, extracts checkable factual claims (stats, dates,
financial/technical figures), verifies each one against live web search results, and
reports a verdict — **Verified**, **Inaccurate**, **False**, or **Unverifiable** — with
the corrected fact and a source link.

## Why this architecture

A single "is this true?" call to an LLM is exactly the kind of ungrounded guess that
causes hallucinations in the first place. This pipeline forces every verdict to be
grounded in a live web search performed *at request time*, not the model's training data:

```
PDF upload (React/Lovable)
        │  base64
        ▼
Supabase Edge Function "factcheck"  (Deno/TypeScript)
  1. unpdf            → extract raw text from the PDF
  2. Gemini API        → extract specific, checkable claims as structured JSON
  3. SerpAPI            → live Google search per claim (organic results + answer box)
  4. Gemini API        → compare claim vs. search evidence → verdict + correct fact + source
        │  JSON
        ▼
React results UI — verdict badges, explanations, corrected facts, sources
```

Claims are extracted and verified in batches of 3, run concurrently, to keep total
response time reasonable (typically 20-50s for a one-page document with ~10 claims).

## Stack

| Layer | Tech | Why |
|---|---|---|
| Frontend | React (built via Lovable) | Auto-deploys to a live URL, fastest path to "must be live" requirement |
| Backend | Supabase Edge Function, Deno/TypeScript | Pairs natively with Lovable, no separate hosting needed |
| PDF parsing | [`unpdf`](https://github.com/unjs/unpdf) | Pure JS, built for edge/serverless runtimes — no native binary issues like other PDF libs |
| Claim extraction + verdicts | Google Gemini API (`gemini-2.0-flash`), structured JSON output | Fast, cheap, supports schema-constrained JSON responses |
| Live verification | SerpAPI | Real-time Google results, including direct answer boxes for fact lookups |

There's no `requirements.txt` here because the backend runs on Deno (Supabase Edge
Functions), which resolves imports directly from URLs (`https://esm.sh/...`) — there's
no separate dependency manifest to install. The only import is `unpdf`, pinned by
version in `supabase/functions/factcheck/index.ts`. Frontend dependencies are managed
automatically by Lovable's generated `package.json`.

## Repo structure

```
factcheck-agent/
├── README.md
├── LOVABLE_PROMPT.md              ← paste into Lovable to scaffold the frontend
├── .env.example                   ← required secrets (no real keys committed)
└── supabase/
    └── functions/
        └── factcheck/
            └── index.ts           ← the entire backend pipeline
```

The frontend code itself isn't in this repo because Lovable generates and hosts it
directly from the prompt in `LOVABLE_PROMPT.md` — that file is the actual frontend
"source" in this workflow.

## Setup & deployment (takes ~10 minutes)

### 1. Get your API keys (you already have these)
- **Gemini API key** — from [Google AI Studio](https://aistudio.google.com/apikey)
- **SerpAPI key** — from your [SerpAPI dashboard](https://serpapi.com/manage-api-key)

Note: SerpAPI's free tier is 100 searches/month. Each document uses up to `MAX_CLAIMS`
searches (default 10). Lower `MAX_CLAIMS` in secrets if you're testing repeatedly.

### 2. Create the Lovable project
1. Go to [lovable.dev](https://lovable.dev), start a new project.
2. Paste in the entire contents of `LOVABLE_PROMPT.md`.
3. When prompted, connect a Supabase project (Lovable's native integration —
   Settings → Supabase → Connect, or it'll prompt you automatically when it
   detects the Edge Function call in the prompt).

### 3. Deploy the Edge Function
In the Supabase project Lovable connected you to:
1. Go to **Edge Functions** → **Create a new function** → name it `factcheck`.
2. Replace the generated stub with the full contents of
   `supabase/functions/factcheck/index.ts` from this repo.
3. Deploy.
4. Go to **Project Settings → Edge Functions → Secrets** and add:
   - `GEMINI_API_KEY`
   - `SERPAPI_KEY`
   - (optional) `GEMINI_MODEL`, `MAX_CLAIMS`

If you prefer the CLI instead of the dashboard:
```bash
supabase functions deploy factcheck
supabase secrets set --env-file .env.example   # after filling in real keys
```

### 4. Test
Open the live Lovable URL, upload a PDF, and watch it run. Lovable shows the live
preview URL in the top bar the moment the project builds — that's your deployed link.

## Known limitations / things to call out in the demo
- SerpAPI free tier caps at 100 searches/month — `MAX_CLAIMS` (default 10) keeps each
  document run within budget; raise it if you have a paid plan.
- Verdicts are only as good as what's publicly indexed and searchable — claims about
  very recent or non-public data may correctly return "Unverifiable" rather than a
  false positive.
- PDFs over ~10MB or very text-dense (50+ pages) will hit the input truncation at
  ~30k characters of extracted text; for the assignment's scope (marketing documents)
  this is not a practical constraint.

## Suggested demo video script (30 seconds)
1. (0-5s) Show the live URL loading, upload the trap PDF.
2. (5-10s) Show the loading state cycling through status messages.
3. (10-25s) Scroll through results: pause on one "False" or "Inaccurate" card, point
   out the corrected fact and source link.
4. (25-30s) Show the summary banner counts at the top.
