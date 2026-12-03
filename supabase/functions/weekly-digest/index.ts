// =====================================================================
// weekly-digest — the WEEKLY DIGEST AGENT
//
// Runs every Sunday morning (scheduled with pg_cron). Reads the last
// 7 days of thoughts, asks the AI for a summary of what you've been
// learning, and saves it back into your brain as a "digest" thought.
//
// All AI requests go through the call-llm gateway: no provider code here.
//
// Optional email delivery: add RESEND_API_KEY and DIGEST_EMAIL_TO
// to Supabase secrets. If they're missing, email is simply skipped.
// =====================================================================

import { createClient } from "npm:@supabase/supabase-js@2";

const MIN_THOUGHTS = 5;

const SYSTEM_PROMPT = `You write a short weekly digest of someone's personal knowledge base.
Write directly to them ("you"). Be warm, specific, and concrete: reference their actual notes.
Use plain text with these three sections and headings exactly:

WHAT YOU WERE LEARNING
(3-6 bullet points, grouped by theme, each one specific)

KEY THEMES
(2-4 short bullet points naming the bigger patterns across the week)

A QUESTION YOU SEEM TO BE EXPLORING
(one thoughtful question, then one sentence on why you think so)

Keep the whole digest under 350 words. No preamble, no sign-off.`;

type Thought = {
  id: string;
  content: string | null;
  summary: string | null;
  category: string | null;
  tags: string[] | null;
  created_at: string;
};

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

// ---------- Ask the gateway ----------
async function callLLM(prompt: string, systemPrompt: string): Promise<string> {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/call-llm`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-agent-secret": Deno.env.get("AGENT_SECRET") ?? "",
    },
    body: JSON.stringify({ prompt, systemPrompt, maxTokens: 1500 }),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`call-llm returned ${res.status}: ${data?.error ?? "unknown error"}`);
  return data.text as string;
}

// ---------- Optional: email via Resend ----------
async function maybeEmail(subject: string, body: string) {
  const apiKey = Deno.env.get("RESEND_API_KEY");
  const to = Deno.env.get("DIGEST_EMAIL_TO");
  if (!apiKey || !to) {
    console.log("Email not configured, skipping (that's fine)");
    return;
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: Deno.env.get("DIGEST_EMAIL_FROM") ?? "Open Brain <onboarding@resend.dev>",
      to: [to],
      subject,
      text: body,
    }),
  });
  if (!res.ok) console.error("Email failed:", res.status, await res.text());
  else console.log(`Digest emailed to ${to}`);
}

// ---------- The digest ----------
Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const secret = Deno.env.get("AGENT_SECRET");
  if (!secret || req.headers.get("x-agent-secret") !== secret) {
    return json({ error: "Unauthorized" }, 401);
  }

  try {
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    // 1. Last 7 days of thoughts (not counting earlier digests)
    const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const { data, error } = await supabase
      .from("thoughts")
      .select("id, content, summary, category, tags, created_at")
      .gte("created_at", since.toISOString())
      .or("category.is.null,category.neq.digest")
      .order("created_at", { ascending: true });

    if (error) throw new Error(`Database read failed: ${error.message}`);
    const thoughts = (data ?? []) as Thought[];

    // 2. Not enough content? Stop quietly.
    if (thoughts.length < MIN_THOUGHTS) {
      console.log(`Only ${thoughts.length} thoughts this week (need ${MIN_THOUGHTS}). Skipping digest.`);
      return json({ skipped: true, reason: "not enough thoughts", count: thoughts.length });
    }

    // 3. Group by category
    const groups: Record<string, Thought[]> = {};
    for (const t of thoughts) {
      const key = t.category ?? "uncategorized";
      (groups[key] ??= []).push(t);
    }

    const notesText = Object.entries(groups)
      .map(([category, items]) => {
        const lines = items.map((t) => {
          const text = (t.summary || t.content || "").replace(/\s+/g, " ").slice(0, 500);
          const tags = t.tags?.length ? ` [${t.tags.join(", ")}]` : "";
          return `- ${text}${tags}`;
        });
        return `## ${category.toUpperCase()} (${items.length})\n${lines.join("\n")}`;
      })
      .join("\n\n");

    // 4. Ask the AI (through the gateway) for the digest
    const digest = await callLLM(
      `Here are my notes from the past 7 days, grouped by category:\n\n${notesText}`,
      SYSTEM_PROMPT,
    );

    // 5. Save it back into the brain as a "digest" thought
    const tz = Deno.env.get("DIGEST_TIMEZONE") ?? "America/Phoenix";
    const fmt = (d: Date) =>
      d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: tz });
    const title = `🧠 Weekly Digest: ${fmt(since)} – ${fmt(new Date())}`;
    const content = `${title}\n\nBased on ${thoughts.length} thoughts.\n\n${digest.trim()}`;

    const { error: insertError } = await supabase.from("thoughts").insert({
      content,
      category: "digest",
      tags: ["weekly-digest"],
      summary: `Weekly digest of ${thoughts.length} thoughts.`,
      enriched_at: new Date().toISOString(),
    });
    if (insertError) throw new Error(`Saving digest failed: ${insertError.message}`);
    console.log(`Digest saved (${thoughts.length} thoughts)`);

    // 6. Optional email
    await maybeEmail(title, content);

    return json({ saved: true, count: thoughts.length });
  } catch (err) {
    console.error("weekly-digest failed:", err);
    return json({ error: String((err as Error)?.message ?? err) }, 500);
  }
});