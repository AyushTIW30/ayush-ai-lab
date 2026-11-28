import "./lib/error-capture";

import process from "node:process";
import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

type RuntimeEnv = {
  GROQ_API_KEY?: string;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

const CONTACT_EMAIL = "tiwari.ayush.tech@gmail.com";
const CONTACT_FALLBACK_MESSAGE = `Please contact Ayush for more details at ${CONTACT_EMAIL}`;


const GROQ_MODEL = "qwen/qwen3.8-27b";

const AYUSH_KNOWLEDGE_BASE = `
BASIC INFO
Name: Ayush Tiwari
Location: Jabalpur, Madhya Pradesh, India (open to remote roles and open to relocation)
Email: ${CONTACT_EMAIL}
Phone: +91 8305117567
GitHub: https://github.com/AyushTIW30
LinkedIn: https://linkedin.com/in/ayush-tiwari-2301222ba
LeetCode: AyushTIW30
Portfolio: https://ayush-ai-lab.vercel.app/

POSITIONING
AI + Backend Developer / Python Developer. Final-year engineering student (Batch of 2026) with hands-on professional experience building AI, RAG and backend systems. Looking for AI Engineer (fresher), Backend Developer, Python Developer, FastAPI Developer, AI Automation Engineer and Data Analyst roles.

EDUCATION
B.Tech in Information Technology, Baderia Global Institute of Engineering and Management (RGPV-affiliated), Batch of 2026. CGPA: 8.02.

EXPERIENCE
Software Engineer at Tunica Tech (Remote), since March 2026. Works on the seekrs.ai product, an AI-powered search platform. Work includes:
- Building and improving RAG pipelines using Haystack, FastAPI, ChromaDB and Redis caching.
- Designing a structure-aware chunking strategy that preserves tables, headings and lists for better retrieval quality.
- Migrating LLM integrations to LiteLLM for multi-provider routing (Gemini, Groq, OpenRouter, NVIDIA NIM, xAI).
- Backend development in Strapi (Node.js) including analytics endpoints and custom TOTP-based two-factor authentication for the admin panel.
- Rebuilding the web and PDF scraping pipeline (Python, trafilatura, Docling), with error tracking and email reports.
- Security hardening: SSRF protection, file validation and antivirus scanning for uploads.
- Voice/audio query integration for a chat widget on a FastAPI backend.
(Client names and internal business details are confidential.)

Earlier: Dec 2024, MERN Stack Teaching Intern at CRISP VITS Satna (15-day teaching internship on MERN fundamentals). 2024-2025: FastAPI/Django backend projects, REST APIs, authentication practice, SQL-backed apps.

CORE SKILLS
Languages: Python, JavaScript, TypeScript, SQL; Java and C/C++ basics.
Backend: FastAPI, Django, Node.js, Strapi, NestJS, Fastify, REST API design, JWT/auth, SQLAlchemy, Prisma, BullMQ.
Frontend: React, Vite, Tailwind CSS, Bootstrap, HTML/CSS.
AI: RAG pipelines, Haystack, LLM integrations (Gemini, Groq, Claude), LiteLLM, AI agents, prompt engineering, vector databases (ChromaDB).
Automation: n8n workflows.
Data/ML: Pandas, NumPy, Scikit-learn, Matplotlib, Seaborn, Plotly, Power BI, Advanced Excel.
Databases: PostgreSQL (incl. Neon), MySQL, SQLite, Redis.
Tools/Deploy: Git, GitHub, Postman, Docker basics, Streamlit, Vercel, Render, Railway.

PROJECTS
1. AI Interview Simulator: full-stack mock interview platform with adaptive questions, voice-based answers and resume evaluation. Live: https://ai-interview-practice-indol.vercel.app/
2. Multimodal Damage Claim Verification: pipeline using Claude's vision API, tested on 44 cases. Includes prompt injection detection, cross-image identity mismatch flagging and a full evaluation report.
3. AI Data Analytics App: Streamlit app where users upload CSV data and ask questions in natural language; uses Pandas, Plotly and LLM-assisted analysis. Live: https://ai-data-analytics-app.streamlit.app/
4. Loan Approval Prediction: ML classification project with Scikit-learn and a Streamlit UI. Live: https://loan-approval-prediction-ml-app.streamlit.app/
5. AI Personal Portfolio Platform: React + TanStack Start (TypeScript) portfolio with an embedded LLM assistant (AskAyush) running on Groq. Live: https://ayush-ai-lab.vercel.app/
6. Autonomous AI Communication System: AI agents for email, Telegram and web chat using Python, n8n, LLMs and memory.

CERTIFICATIONS
IBM Prompt Engineering for Everyone (IBM/Coursera), Microsoft AI-900 Azure AI Fundamentals, Python for Data Science, AI & Development (IBM/Coursera).

STRENGTHS
Practical project builder, strong Python and backend API foundation, real experience with production RAG and LLM systems, quick learner, comfortable with Git, Postman and deployment workflows.

TONE RULES
Be concise, honest, confident and recruiter-friendly. Do not claim senior or enterprise-level experience, and do not invent metrics, salaries or achievements. If something is not in this knowledge base, say you don't have that detail and suggest contacting Ayush at ${CONTACT_EMAIL}.
`;

// ---------------------------------------------------------------------------
// Rate limiting (in-memory, per IP, sliding window)
// Note: on serverless platforms (Vercel) memory is per-instance, so this is
// best-effort protection, not a hard global limit.
// ---------------------------------------------------------------------------
const RATE_LIMIT_PER_MINUTE = 8;
const RATE_LIMIT_PER_HOUR = 40;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const MAX_TRACKED_IPS = 5000;

const requestLog = new Map<string, number[]>();

function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return (
    request.headers.get("x-real-ip") ||
    request.headers.get("cf-connecting-ip") ||
    "unknown"
  );
}

function checkRateLimit(ip: string): { allowed: boolean; retryAfterSeconds: number } {
  const now = Date.now();

  // Keep memory bounded: drop stale entries if the map grows too large.
  if (requestLog.size > MAX_TRACKED_IPS) {
    for (const [key, times] of requestLog) {
      const recent = times.filter((t) => now - t < HOUR_MS);
      if (recent.length === 0) requestLog.delete(key);
      else requestLog.set(key, recent);
    }
    if (requestLog.size > MAX_TRACKED_IPS) requestLog.clear();
  }

  const timestamps = (requestLog.get(ip) ?? []).filter((t) => now - t < HOUR_MS);
  const lastMinute = timestamps.filter((t) => now - t < MINUTE_MS);

  if (lastMinute.length >= RATE_LIMIT_PER_MINUTE) {
    const retryAfter = Math.ceil((lastMinute[0] + MINUTE_MS - now) / 1000);
    requestLog.set(ip, timestamps);
    return { allowed: false, retryAfterSeconds: Math.max(retryAfter, 1) };
  }

  if (timestamps.length >= RATE_LIMIT_PER_HOUR) {
    const retryAfter = Math.ceil((timestamps[0] + HOUR_MS - now) / 1000);
    requestLog.set(ip, timestamps);
    return { allowed: false, retryAfterSeconds: Math.max(retryAfter, 1) };
  }

  timestamps.push(now);
  requestLog.set(ip, timestamps);
  return { allowed: true, retryAfterSeconds: 0 };
}

// ---------------------------------------------------------------------------

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

function getGroqApiKey(env: unknown) {
  // On Vercel, environment variables are in process.env, not the env object.
  // Check process.env first, then fall back to the runtime env object (Cloudflare Workers style).
  const runtimeEnv = env as RuntimeEnv | undefined;
  return process.env.GROQ_API_KEY || runtimeEnv?.GROQ_API_KEY;
}

// Strips reasoning tags and markdown so the chat widget shows clean plain text.
// If the model was cut off by max_tokens, trims back to the last full sentence.
function cleanAnswer(text: string, wasCut: boolean) {
  let out = text
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .replace(/\*\*(.*?)\*\*/g, "$1")
    .replace(/`/g, "")
    .replace(/^#{1,6}\s*/gm, "")
    .replace(/^\s*[*-]\s+/gm, "• ")
    .trim();

  if (wasCut) {
    const lastStop = Math.max(
      out.lastIndexOf(". "),
      out.lastIndexOf(".\n"),
      out.lastIndexOf("?"),
    );
    if (lastStop > 40) out = out.slice(0, lastStop + 1);
  }
  return out;
}

function json(data: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      ...extraHeaders,
    },
  });
}

async function handleAskAyush(request: Request, env: unknown) {
  if (request.method !== "POST") {
    return json({ error: "Method not allowed" }, 405);
  }

  // Rate limit check
  const ip = getClientIp(request);
  const limit = checkRateLimit(ip);
  if (!limit.allowed) {
    return json(
      { error: `Too many requests. ${CONTACT_FALLBACK_MESSAGE}` },
      429,
      { "retry-after": String(limit.retryAfterSeconds) },
    );
  }

  let body: { message?: unknown };
  try {
    body = (await request.json()) as { message?: unknown };
  } catch {
    return json({ error: "Invalid JSON body" }, 400);
  }

  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) return json({ error: "Message is required" }, 400);
  if (message.length > 800) return json({ error: "Message is too long" }, 400);

  const apiKey = getGroqApiKey(env);
  if (!apiKey) {
    console.error("GROQ_API_KEY is not configured on the server");
    return json({ error: CONTACT_FALLBACK_MESSAGE }, 500);
  }

  const systemInstruction = `You are Ayush AI, the portfolio assistant for Ayush Tiwari.
Rules:
- Answer only about Ayush: skills, education, projects, experience, contact, resume, hiring fit.
- The knowledge base below is your only source of truth. If something is not there, say you don't have that detail and give his email.
- Keep every answer under 120 words. Plain text only: no markdown, no asterisks, no headings. For lists use lines like "1) ...".
- Do not compare Ayush with other candidates and never say things like "unlike other freshers". Be factual, not salesy.
- Never invent metrics, salaries, company details or achievements.
- If the question is unrelated to Ayush, politely redirect to his work.

${AYUSH_KNOWLEDGE_BASE}`;

  let groqResponse: Response;
  try {
    groqResponse = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: GROQ_MODEL,
        messages: [
          { role: "system", content: systemInstruction },
          { role: "user", content: message },
        ],
        temperature: 0.35,
        max_tokens: 600,
      }),
    });
  } catch (error) {
    console.error("Groq network error", error);
    return json({ error: CONTACT_FALLBACK_MESSAGE }, 502);
  }

  if (!groqResponse.ok) {
    const details = await groqResponse.text().catch(() => "");
    console.error("Groq API error", groqResponse.status, details);
    return json({ error: CONTACT_FALLBACK_MESSAGE }, 502);
  }

  const result = (await groqResponse.json().catch(() => ({}))) as {
    choices?: Array<{ message?: { content?: string }; finish_reason?: string }>;
  };
  const choice = result.choices?.[0];
  const answer = cleanAnswer(choice?.message?.content ?? "", choice?.finish_reason === "length");

  return json({
    answer: answer || `I could not generate a response. ${CONTACT_FALLBACK_MESSAGE}`,
  });
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!body.includes('"unhandled":true') || !body.includes('"message":"HTTPError"')) {
    return response;
  }

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      const url = new URL(request.url);
      if (url.pathname === "/api/ask-ayush") {
        return await handleAskAyush(request, env);
      }

      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return await normalizeCatastrophicSsrResponse(response);
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};