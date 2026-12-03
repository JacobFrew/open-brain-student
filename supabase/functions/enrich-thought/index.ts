// =====================================================================
// enrich-thought — the ENRICHMENT AGENT
//
// Triggered by a Supabase Database Webhook every time a new row is
// inserted into "thoughts". Adds tags, a category, and a summary.
//
// It never calls an AI provider directly. Every AI request goes through
// the call-llm gateway, so switching providers never touches this file.
// =====================================================================

import { createClient } from "npm:@supabase/supabase-js@2";

const CATEGORIES = ["idea", "learning", "question", "reference", "plan", "reflection"];

const SYSTEM_PROMPT = `You organize notes in a personal knowledge base.
Given one note, respond with ONLY a JSON object, no other text, in exactly this shape:
{"tags": ["tag1", "tag2", "tag3"], "category": "learning", "summary": "One sentence."}

Rules:
- tags: 3 to 5 short lowercase tags (1-2 words each) about the note's topics
- category: exactly one of: idea, learning, question, reference, plan, reflection
- summary: one sentence, max 25 words, plain language`;

type ThoughtRecord = { id: string; content?: string | null; category?: string | null };

// ---------- Ask the gateway ----------
async function callLLM(prompt: string, systemPrompt: string): Promise<string> {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/call-llm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-agent-secret": Deno.env.get("AGENT_SECRET") ?? "",
    },
    body: JSON.stringify({ prompt, systemPrompt, maxTokens: 300 }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`call-llm returned ${res.status}: ${data?.error ?? "unknown error"}`);
  return data.text as string;
}

// ---------- Pull the JSON out of the AI's reply ----------
function parseJson(text: string) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error(`No JSON in AI reply: ${text.slice(0, 200)}`);
  return JSON.parse(text.slice(start, end + 1));
}

// ---------- The actual enrichment ----------
async function enrich(record: ThoughtRecord) {
  const content = (record.content ?? "").trim();

  if (content.length < 20) {
    console.log(`Skipping ${record.id}: too short to enrich`);
    return;
  }
  if (record.category) {
    console.log(`Skipping ${record.id}: already has category "${record.category}"`);
    return;
  }

  const reply = await callLLM(`Note:\n"""\n${content.slice(0, 8000)}\n"""`, SYSTEM_PROMPT);
  const parsed = parseJson(reply);

  const tags: string[] = Array.isArray(parsed.tags)
    ? parsed.tags.map((t: unknown) => String(t).toLowerCase().trim()).filter(Boolean).slice(0, 5)
    : [];
  const rawCategory = String(parsed.category ?? "").toLowerCase().trim();
  const category = CATEGORIES.includes(rawCategory) ? rawCategory : null;
  const summary = typeof parsed.summary === "string" ? parsed.summary.trim() : null;

  const supabase = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );

  const { error } = await supabase
    .from("thoughts")
    .update({ tags, category, summary, enriched_at: new Date().toISOString() })
    .eq("id", record.id);

  if (error) throw new Error(`Database update failed: ${error.message}`);
  console.log(`Enriched ${record.id}: ${category} [${tags.join(", ")}]`);
}

// ---------- Webhook entry point ----------
Deno.serve(async (req) => {
  // The lock: only requests carrying your AGENT_SECRET get in
  const secret = Deno.env.get("AGENT_SECRET");
  if (!secret || req.headers.get("x-agent-secret") !== secret) {
    return new Response("Unauthorized", { status: 401 });
  }

  let payload: { type?: string; record?: ThoughtRecord };
  try {
    payload = await req.json();
  } catch {
    return new Response("ok", { status: 200 });
  }

  const record = payload?.record;
  if (payload?.type !== "INSERT" || !record?.id) {
    console.log("Ignoring: not a new-thought event");
    return new Response("ok", { status: 200 });
  }

  // Do the work in the background and answer the webhook right away,
  // so Supabase never waits on (or retries because of) the AI call.
  const task = enrich(record).catch((err) =>
    console.error(`Enrichment failed for ${record.id}:`, err)
  );
  // deno-lint-ignore no-explicit-any
  const runtime = (globalThis as any).EdgeRuntime;
  if (runtime?.waitUntil) runtime.waitUntil(task);
  else await task;

  // Always 200: a webhook should never "fail" just because enrichment did
  return new Response("ok", { status: 200 });
});