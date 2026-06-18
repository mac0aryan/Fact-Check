# Lovable Build Prompt — Fact-Check Agent

Paste this directly into Lovable as your first prompt.

---

Build a clean, modern web app called **"Fact-Check Agent"** — a tool that lets a user upload a PDF and automatically checks the factual claims inside it against live web data.

**Connect Supabase first** (use Lovable's native Supabase integration) — the app needs a backend Edge Function called `factcheck` that I will provide separately.

## Pages / Layout

Single page app, centered layout, max-width content area:

1. **Header**: Title "Fact-Check Agent" with subtitle "Upload a document. We'll verify every stat, date, and figure against live web data."

2. **Upload area**: A large drag-and-drop zone (and click-to-browse fallback) that accepts only `.pdf` files, max 10MB. Show the filename and a "Run Fact-Check" button once a file is selected.

3. **Loading state**: While processing, show a progress indicator with rotating status text: "Reading document...", "Extracting claims...", "Searching the live web...", "Generating verdicts..." This step calls a Supabase Edge Function named `factcheck` via `supabase.functions.invoke('factcheck', { body: { fileBase64, fileName } })` — convert the uploaded PDF to base64 client-side before sending.

4. **Results view**, once the function returns JSON shaped like:
```json
{
  "fileName": "string",
  "summary": { "verified": 0, "inaccurate": 0, "false": 0, "unverifiable": 0 },
  "claims": [
    {
      "claim_text": "string",
      "category": "statistic | date | financial | technical | percentage | other",
      "context": "string",
      "verdict": "Verified | Inaccurate | False | Unverifiable",
      "confidence": "High | Medium | Low",
      "explanation": "string",
      "correct_fact": "string (optional)",
      "source_url": "string (optional)",
      "search_sources": [{ "title": "string", "link": "string" }]
    }
  ]
}
```

   Render:
   - A **summary banner** at the top: 4 stat pills (Verified / Inaccurate / False / Unverifiable counts), color-coded green / amber / red / gray.
   - Below that, a **card per claim**, sorted with False and Inaccurate claims first (most important to see). Each card shows:
     - The category as a small tag
     - The claim text, bolded, in quotes
     - A colored verdict badge (Verified = green, Inaccurate = amber, False = red, Unverifiable = gray)
     - The explanation in smaller gray text
     - If verdict is Inaccurate or False: a highlighted callout box showing "✓ Correct fact: {correct_fact}" with a link to {source_url}
     - A collapsible "Sources" section listing search_sources as clickable links
   - A "Check another document" button to reset state.

5. **Error state**: if the function call fails or returns an error field, show a clear error message with a retry button.

## Visual style

Clean, trustworthy, editorial feel — think a fact-checking newsroom tool, not a flashy SaaS landing page. Neutral background, generous whitespace, a single accent color (deep blue or teal) used sparingly for the primary button and active states. Verdict colors should be intuitive at a glance (green/amber/red/gray) but not garish — muted, professional tones. Use a clean sans-serif. Subtle card shadows, rounded corners (not overly rounded), no gradients, no emoji in the UI chrome.

## Technical notes

- Use TypeScript + React.
- Client-side PDF-to-base64 conversion: read the File via FileReader as a data URL, the part after the comma is the base64 payload.
- Call the Supabase Edge Function via the Supabase JS client already configured by the Lovable/Supabase integration.
- Handle the case where the function takes 20-60 seconds to respond (it's doing multiple web searches) — the loading state should not look frozen; rotate through the status messages every few seconds.
- No authentication required — this is a public single-purpose tool.
