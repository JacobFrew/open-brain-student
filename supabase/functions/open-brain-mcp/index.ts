// =====================================================================
// open-brain-mcp — an MCP server for your Open Brain
// ---------------------------------------------------------------------
// This Supabase Edge Function lets any MCP-compatible AI (like Claude
// Desktop) search, list, and add thoughts in your brain.
//
// How it works, in plain language:
//   1. The AI sends a request (in a format called JSON-RPC 2.0).
//   2. We check the request carries your secret MCP_ACCESS_KEY.
//   3. We figure out what the AI is asking for (list tools, run a tool).
//   4. We talk to your database and send the answer back.
// =====================================================================

import { createClient } from "npm:@supabase/supabase-js@2";

// ---------------------------------------------------------------------
// SETTINGS
// These values come from Supabase automatically (SUPABASE_URL and
// SUPABASE_SERVICE_ROLE_KEY) or from the secret you created
// (MCP_ACCESS_KEY). Nothing secret is written in this file.
// ---------------------------------------------------------------------
const MCP_ACCESS_KEY = Deno.env.get("MCP_ACCESS_KEY") ?? "";
const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

// MCP protocol versions this server understands (newest first).
const SUPPORTED_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const SERVER_INFO = { name: "open-brain", version: "1.0.0" };

// ---------------------------------------------------------------------
// CORS HEADERS
// These tell web browsers this server is allowed to be called from
// other websites. Claude Desktop doesn't need them, but they keep the
// server usable from browser-based tools too.
// ---------------------------------------------------------------------
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Access-Control-Allow-Headers":
    "authorization, content-type, accept, mcp-session-id, mcp-protocol-version, x-client-info, apikey",
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// ---------------------------------------------------------------------
// TOOL LIST
// This is the "menu" the AI sees. Each tool has a name, a description
// (the AI reads this to decide when to use it), and the inputs it takes.
// ---------------------------------------------------------------------
const TOOLS = [
  {
    name: "search_thoughts",
     annotations: { readOnlyHint: true },
    description:
      "Search the user's personal knowledge base (Open Brain) for saved thoughts, notes, YouTube transcripts, PDF extracts, articles, and Telegram messages. Use this whenever the user asks about something they may have saved or learned before. Returns up to 10 matches, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description:
            "Keywords to search for. Short keywords work best, e.g. 'pricing strategy' or 'nuclear'.",
        },
        limit: {
          type: "number",
          description: "How many results to return (default 10, max 50).",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "list_recent",
    annotations: { readOnlyHint: true },
    description:
      "List the most recently saved thoughts in the user's Open Brain, newest first.",
    inputSchema: {
      type: "object",
      properties: {
        limit: {
          type: "number",
          description: "How many thoughts to return (default 10, max 50).",
        },
      },
    },
  },
  {
    name: "add_thought",
    description:
      "Save a new thought to the user's Open Brain. Only use this when the user asks you to save, remember, or capture something.",
    inputSchema: {
      type: "object",
      properties: {
        content: {
          type: "string",
          description: "The text of the thought to save.",
        },
      },
      required: ["content"],
    },
  },
];

// ---------------------------------------------------------------------
// TOOL LOGIC
// What actually happens in the database when the AI uses each tool.
// ---------------------------------------------------------------------

// Keeps a requested limit within a safe range.
function clampLimit(value: unknown, fallback = 10): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(Math.floor(n), 50);
}

// search_thoughts: finds thoughts whose content contains ANY of the
// search words (case-insensitive), newest first.
async function searchThoughts(args: Record<string, unknown>) {
  const query = String(args.query ?? "").trim();
  if (!query) throw new Error("Please provide a search query.");

  // Split the query into words and strip characters that could break
  // the database filter. Letters (any language), numbers, ' and - stay.
  const words = query
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{N}'-]/gu, ""))
    .filter((w) => w.length > 1)
    .slice(0, 8);
  if (words.length === 0) throw new Error("Search query has no usable words.");

  const filter = words.map((w) => `content.ilike.*${w}*`).join(",");

  const { data, error } = await supabase
    .from("thoughts")
    .select("id, content, created_at")
    .or(filter)
    .order("created_at", { ascending: false })
    .limit(clampLimit(args.limit));

  if (error) throw new Error(`Database error: ${error.message}`);
  return data ?? [];
}

// list_recent: the newest thoughts.
async function listRecent(args: Record<string, unknown>) {
  const { data, error } = await supabase
    .from("thoughts")
    .select("id, content, created_at")
    .order("created_at", { ascending: false })
    .limit(clampLimit(args.limit));

  if (error) throw new Error(`Database error: ${error.message}`);
  return data ?? [];
}

// add_thought: saves a new thought and returns it.
async function addThought(args: Record<string, unknown>) {
  const content = String(args.content ?? "").trim();
  if (!content) throw new Error("Thought content can't be empty.");

  const { data, error } = await supabase
    .from("thoughts")
    .insert({ content })
    .select("id, content, created_at")
    .single();

  if (error) throw new Error(`Database error: ${error.message}`);
  return data;
}

// Runs the tool the AI asked for and wraps the answer the way MCP expects.
async function callTool(name: string, args: Record<string, unknown>) {
  try {
    let result: unknown;
    if (name === "search_thoughts") result = await searchThoughts(args);
    else if (name === "list_recent") result = await listRecent(args);
    else if (name === "add_thought") result = await addThought(args);
    else throw new Error(`Unknown tool: ${name}`);

    const isEmptyList = Array.isArray(result) && result.length === 0;
    return {
      content: [
        {
          type: "text",
          text: isEmptyList
            ? "No matching thoughts found."
            : JSON.stringify(result, null, 2),
        },
      ],
    };
  } catch (err) {
    // Tool errors are reported to the AI as a normal result with
    // isError: true, so it can explain the problem or try again.
    return {
      content: [{ type: "text", text: (err as Error).message }],
      isError: true,
    };
  }
}

// ---------------------------------------------------------------------
// JSON-RPC HANDLING
// MCP messages use JSON-RPC 2.0: each request has a "method" (what to
// do), optional "params" (details), and an "id" (so the reply can be
// matched to the request). Messages without an id are "notifications"
// and don't get a reply.
// ---------------------------------------------------------------------
type RpcMessage = {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
};

async function handleMessage(msg: RpcMessage) {
  const isNotification = msg.id === undefined || msg.id === null;
  const id = msg.id ?? null;

  const ok = (result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (code: number, message: string) => ({
    jsonrpc: "2.0",
    id,
    error: { code, message },
  });

  if (!msg || typeof msg.method !== "string") {
    return isNotification ? null : fail(-32600, "Invalid request");
  }

  switch (msg.method) {
    // First handshake: the AI introduces itself, we say what we support.
    case "initialize": {
      const requested = String(msg.params?.protocolVersion ?? "");
      const protocolVersion = SUPPORTED_VERSIONS.includes(requested)
        ? requested
        : SUPPORTED_VERSIONS[0];
      return ok({
        protocolVersion,
        capabilities: { tools: {} },
        serverInfo: SERVER_INFO,
        instructions:
          "This server gives access to the user's personal knowledge base, Open Brain. Search it when the user asks about things they've saved, learned, or captured.",
      });
    }

    // A simple "are you there?" check.
    case "ping":
      return isNotification ? null : ok({});

    // The AI asks for the tool menu.
    case "tools/list":
      return ok({ tools: TOOLS });

    // The AI wants to use a tool.
    case "tools/call": {
      const name = String(msg.params?.name ?? "");
      const args = (msg.params?.arguments ?? {}) as Record<string, unknown>;
      return ok(await callTool(name, args));
    }

    default:
      // Notifications (like "notifications/initialized") need no reply.
      if (isNotification) return null;
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

// ---------------------------------------------------------------------
// THE SERVER ITSELF
// Every request to this function's web address arrives here.
// ---------------------------------------------------------------------
Deno.serve(async (req) => {
  // Browsers send an OPTIONS "pre-check" before the real request.
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

    // Security check. Two ways in, each with its own key:
  //  - Claude Desktop sends "Authorization: Bearer <MCP_ACCESS_KEY>"
  //  - ChatGPT can't send headers, so its key goes in the web address:
  //    .../open-brain-mcp?key=<CHATGPT_ACCESS_KEY>
  const auth = req.headers.get("Authorization") ?? "";
  const headerToken = auth.replace(/^Bearer\s+/i, "").trim();
  const urlToken = new URL(req.url).searchParams.get("key") ?? "";
  const CHATGPT_ACCESS_KEY = Deno.env.get("CHATGPT_ACCESS_KEY") ?? "";
  const claudeOk = MCP_ACCESS_KEY !== "" && headerToken === MCP_ACCESS_KEY;
  const chatgptOk = CHATGPT_ACCESS_KEY !== "" && urlToken === CHATGPT_ACCESS_KEY;
  if (!claudeOk && !chatgptOk) {
    return jsonResponse(
      { jsonrpc: "2.0", id: null, error: { code: -32001, message: "Unauthorized" } },
      401,
    );
  }

  // This server only answers POST requests (that's how MCP sends
  // messages). GET would be for live streaming, which we don't need.
  if (req.method !== "POST") {
    return new Response("Method not allowed", { status: 405, headers: corsHeaders });
  }

  // Read the request body.
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return jsonResponse(
      { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: body must be JSON" } },
      400,
    );
  }

  // A request can be a single message or a list of messages.
  if (Array.isArray(body)) {
    const replies = (await Promise.all(body.map((m) => handleMessage(m as RpcMessage))))
      .filter((r) => r !== null);
    return replies.length
      ? jsonResponse(replies)
      : new Response(null, { status: 202, headers: corsHeaders });
  }

  const reply = await handleMessage(body as RpcMessage);
  return reply
    ? jsonResponse(reply)
    : new Response(null, { status: 202, headers: corsHeaders });
});