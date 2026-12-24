import consoleIndex from "../../console/index.html";

import type { AskHttpRequest } from "../shared/agent";
import { newClientId } from "../shared/agent";
import { config } from "../config";
import { authorize, extractBearer, json, readJson, requireAuth } from "./auth";
import type { CollectErrorInput } from "../observability/error.store";
import type { ScheduleInput } from "../scheduler";
import {
  completeGmailOAuth,
  consumeOAuthState,
  createGmailAuthUrl,
  gmailConfigured,
  gmailStatus,
} from "../gmail/gmail.oauth";
import { getGmailStore } from "../gmail/gmail.store";
import { getMessage, listMessagePreviews } from "../gmail/gmail.client";
import { discardDraft, sendDraft, UnknownDraftError } from "../mail/mail.lifecycle";
import { getMailStore } from "../mail/mail.store";
import {
  pickRecentCards,
  RECENT_FETCH_WINDOW,
  RECENT_INBOX_QUERY,
  type RecentMailCard,
} from "../mail/mail.preview";
import { getSkillStore } from "../skills";
import { getStore } from "../store/kv.store";
import { listToolNames } from "../tools";
import type { WatcherInput, WatcherStatus } from "../watchers/watcher.store";
import {
  getAnimeStore,
  type AnimeKind,
  type AnimeTracker,
  type AnimeTrackerStatus,
} from "../anime/anime.store";
import { parseReleaseAt } from "../anime/anime.schedule";
import { canvasPage } from "../canvas/canvas-page";
import { createVisitHandler, createVisitIngestHandler } from "../visits/visits";
import type { AppDeps } from "./deps";
import { startJob } from "./ws";

type SkillWriteBody = {
  id?: string;
  name?: string;
  description?: string;
  tags?: string[];
  instructions?: string;
  tools?: string[];
  maxSteps?: number;
  edges?: Array<{ to: string; kind: "routes-to" | "compose-with" }>;
};

type AnimeCreateBody = {
  title?: string;
  imageUrl?: string;
  releaseAt?: string;
  kind?: AnimeKind;
  episode?: number;
};

type AnimePatchBody = {
  title?: string;
  imageUrl?: string;
  releaseAt?: string;
  kind?: AnimeKind;
  episode?: number;
  status?: AnimeTrackerStatus;
};

function publicAnimeTracker(tracker: AnimeTracker) {
  return {
    id: tracker.id,
    title: tracker.title,
    imageUrl: tracker.imageUrl,
    kind: tracker.kind,
    episode: tracker.episode,
    recurrenceDays: tracker.recurrenceDays,
    status: tracker.status,
    nextReleaseAt: new Date(tracker.nextReleaseAt).toISOString(),
    lastNotifiedAt: tracker.lastNotifiedAt
      ? new Date(tracker.lastNotifiedAt).toISOString()
      : null,
    lastError: tracker.lastError ?? null,
    lastAttemptAt: tracker.lastAttemptAt
      ? new Date(tracker.lastAttemptAt).toISOString()
      : null,
    clientId: tracker.clientId,
    createdAt: tracker.createdAt,
    updatedAt: tracker.updatedAt,
  };
}

function slugifySkillId(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

export function createRoutes(deps: AppDeps) {
  const { canvases, logs, jobs, errors, scheduler, watchers, notifyQueue, clients } = deps;

  return {
    "/": consoleIndex,
    "/visit.js": {
      GET: () => new Response(Bun.file("./src/visits/tracker.js"), {
        headers: {
          "Content-Type": "application/javascript",
          "Access-Control-Allow-Origin": "*",
        },
      }),
    },
    "/v1/visits": {
      POST: createVisitHandler(
        process.env.VISIT_ORIGINS ?? "",
        process.env.VISIT_TRUST_CLOUDFLARE === "true",
      ),
    },
    "/v1/visits/ingest": {
      POST: createVisitIngestHandler({
        origins: process.env.VISIT_ORIGINS ?? "",
        secret: config.visitSharedSecret,
      }),
    },
    "/icons/icon16.png": Bun.file("./console/icons/icon16.png"),
    "/icons/icon48.png": Bun.file("./console/icons/icon48.png"),
    "/icons/icon128.png": Bun.file("./console/icons/icon128.png"),
    "/r/:id": {
      GET: (req: { params: { id: string } }) => {
        const id = req.params.id;
        const record = canvases.get(id);
        if (!record) {
          return new Response("Canvas not found", { status: 404 });
        }
        return new Response(canvasPage(record), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    },
    "/health": {
      GET: () =>
        json({
          ok: true,
          service: "aira-on-cloud",
          authRequired: Boolean(config.cloudToken),
          scheduler: true,
          console: true,
          gmail: gmailConfigured(),
          workersAi: {
            accountConfigured: Boolean(config.cloudflareAccountId),
            tokenConfigured: Boolean(config.cloudflareApiToken),
            model: config.defaultModel,
          },
        }),
    },
    "/auth/gmail": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        if (!gmailConfigured()) {
          return json(
            {
              error:
                "Gmail OAuth is not configured. Set CLIENT_ID, CLIENT_SECRET, and REDIRECT_URI.",
            },
            503,
          );
        }
        try {
          const { url } = createGmailAuthUrl();
          return Response.redirect(url, 302);
        } catch (err) {
          return json(
            { error: err instanceof Error ? err.message : String(err) },
            500,
          );
        }
      },
    },
    "/auth/gmail/callback": {
      GET: async (req: Request) => {
        const url = new URL(req.url);
        const error = url.searchParams.get("error");
        if (error) {
          return Response.redirect(
            `/?gmail=error&message=${encodeURIComponent(error)}`,
            302,
          );
        }
        const state = url.searchParams.get("state");
        if (!consumeOAuthState(state)) {
          return Response.redirect("/?gmail=error&message=invalid_state", 302);
        }
        const code = url.searchParams.get("code");
        if (!code) {
          return Response.redirect("/?gmail=error&message=missing_code", 302);
        }
        try {
          const account = await completeGmailOAuth(code);
          logs.append({
            kind: "server",
            level: "info",
            title: "gmail:connected",
            body: account.email,
            source: "gmail",
          });
          return Response.redirect(
            `/?gmail=connected&email=${encodeURIComponent(account.email)}`,
            302,
          );
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          logs.append({
            kind: "error",
            level: "error",
            title: "gmail:oauth",
            body: message.slice(0, 800),
            source: "gmail",
          });
          return Response.redirect(
            `/?gmail=error&message=${encodeURIComponent(message)}`,
            302,
          );
        }
      },
    },
    "/v1/gmail": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        return json(gmailStatus());
      },
      DELETE: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const account = getGmailStore().primary();
        if (!account) return json({ ok: true, connected: false });
        getGmailStore().delete(account.email);
        logs.append({
          kind: "server",
          level: "info",
          title: "gmail:disconnected",
          body: account.email,
          source: "gmail",
        });
        return json({ ok: true, connected: false });
      },
    },
    "/v1/mail/board": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const store = getMailStore();
        const drafts = store.listNodes("draft");
        const scheduled = store.listNodes("scheduled");
        let recent: RecentMailCard[] = [];
        try {
          if (gmailStatus().connected) {
            const messages = await listMessagePreviews({
              maxResults: RECENT_FETCH_WINDOW,
              q: RECENT_INBOX_QUERY,
            });
            recent = pickRecentCards(messages);
          }
        } catch (err) {
          logs.append({
            kind: "error",
            level: "warn",
            title: "mail:recent",
            body: (err instanceof Error ? err.message : String(err)).slice(0, 400),
            source: "gmail",
          });
        }
        return json({ drafts, scheduled, recent });
      },
    },
    "/v1/mail/drafts/:id/send": {
      POST: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        if (!id) return json({ error: "id required" }, 400);
        try {
          const result = await sendDraft(id);
          if (result.alreadySent) {
            return json({ ok: true, alreadySent: true, draft: result.draft });
          }
          return json({ ok: true, id: result.sent.id, draft: result.draft });
        } catch (err) {
          if (err instanceof UnknownDraftError) {
            return json({ error: "Unknown draft" }, 404);
          }
          return json(
            { error: err instanceof Error ? err.message : String(err) },
            500,
          );
        }
      },
    },
    "/v1/mail/drafts/:id": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        if (!id) return json({ error: "id required" }, 400);
        const draft = getMailStore().getNode(id);
        if (!draft) return json({ error: "Unknown draft" }, 404);
        return json({ draft });
      },
      DELETE: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        if (!id) return json({ error: "id required" }, 400);
        try {
          const draft = await discardDraft(id);
          return json({ ok: true, draft });
        } catch (err) {
          if (err instanceof UnknownDraftError) {
            return json({ error: "Unknown draft" }, 404);
          }
          return json(
            { error: err instanceof Error ? err.message : String(err) },
            500,
          );
        }
      },
    },
    "/v1/mail/messages/:id": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        if (!id) return json({ error: "id required" }, 400);
        try {
          const message = await getMessage(id);
          return json({ message });
        } catch (err) {
          return json(
            { error: err instanceof Error ? err.message : String(err) },
            500,
          );
        }
      },
    },
    "/v1/skills": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const store = getSkillStore();
        await store.ensureSeeded();
        const url = new URL(req.url);
        const full = url.searchParams.get("full") === "1";
        if (full) {
          return json({ skills: store.listAll() });
        }
        return json({
          skills: store.listMeta(),
          toolNames: listToolNames(),
        });
      },
      POST: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const parsed = await readJson<SkillWriteBody>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        const name = body.name?.trim();
        const description = body.description?.trim();
        const instructions = body.instructions ?? "";
        if (!name || !description) {
          return json({ error: "name and description are required" }, 400);
        }
        const id = (body.id?.trim() || slugifySkillId(name));
        if (!id) return json({ error: "id is required" }, 400);
        const store = getSkillStore();
        await store.ensureSeeded();
        if (store.get(id)) return json({ error: "skill already exists" }, 409);
        const known = new Set(listToolNames() as string[]);
        const tools = (body.tools ?? ["ask_user"]).filter((t) => known.has(t));
        if (body.tools) {
          for (const t of body.tools) {
            if (!known.has(t)) console.warn(`[skills] dropping unknown tool "${t}"`);
          }
        }
        const skill = store.upsert({
          id,
          name,
          description,
          tags: body.tags ?? [],
          instructions,
          tools: tools.length ? tools : ["ask_user"],
          maxSteps: body.maxSteps,
          edges: body.edges ?? [],
        });
        return json({ skill }, 201);
      },
    },
    "/v1/skills/export": {
      POST: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const store = getSkillStore();
        await store.ensureSeeded();
        const dir = `${process.cwd()}/data/skills-export`;
        const paths = store.exportToDir(dir);
        return json({ dir, paths });
      },
    },
    "/v1/skills/:id": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        const store = getSkillStore();
        await store.ensureSeeded();
        const skill = store.get(id);
        if (!skill) return json({ error: "Not found" }, 404);
        return json({ skill });
      },
      PUT: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        const parsed = await readJson<SkillWriteBody>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        const store = getSkillStore();
        await store.ensureSeeded();
        const current = store.get(id);
        if (!current) return json({ error: "Not found" }, 404);
        const known = new Set(listToolNames() as string[]);
        const toolsRaw = body.tools ?? current.tools;
        const tools = toolsRaw.filter((t) => known.has(t));
        for (const t of toolsRaw) {
          if (!known.has(t)) console.warn(`[skills] dropping unknown tool "${t}"`);
        }
        const edges = body.edges ?? current.edges;
        for (const edge of edges) {
          if (!store.get(edge.to) && edge.to !== id) {
            return json({ error: `Unknown edge target: ${edge.to}` }, 400);
          }
        }
        const skill = store.upsert({
          id,
          name: body.name?.trim() || current.name,
          description: body.description?.trim() || current.description,
          tags: body.tags ?? current.tags,
          instructions: body.instructions ?? current.instructions,
          tools: tools.length ? tools : ["ask_user"],
          maxSteps: body.maxSteps !== undefined ? body.maxSteps : current.maxSteps,
          edges,
        });
        return json({ skill });
      },
      DELETE: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        if (id === "general-assistant") {
          return json({ error: "Cannot delete general-assistant" }, 400);
        }
        const store = getSkillStore();
        await store.ensureSeeded();
        if (!store.delete(id)) return json({ error: "Not found" }, 404);
        return json({ ok: true });
      },
    },
    "/v1/ask": {
      POST: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const parsed = await readJson<AskHttpRequest>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        if (!body.text?.trim()) return json({ error: "text is required" }, 400);
        const job = startJob(deps, {
          clientId: body.clientId || newClientId(),
          text: body.text.trim(),
          skillId: body.skillId,
          pageContext: body.pageContext,
          jobId: body.jobId,
        });
        return json({ jobId: job.id, status: job.status });
      },
    },
    "/v1/jobs": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const url = new URL(req.url);
        const status = url.searchParams.get("status") as
          | "queued"
          | "running"
          | "done"
          | "error"
          | null;
        const limit = Number(url.searchParams.get("limit") ?? 50);
        return json({
          jobs: jobs
            .list({
              status: status ?? undefined,
              limit: Number.isFinite(limit) ? limit : 50,
            })
            .map((job) => jobs.toHttp(job)),
        });
      },
    },
    "/v1/jobs/:id": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        const job = jobs.get(id);
        if (!job) return json({ error: "Not found" }, 404);
        return json(jobs.toHttp(job));
      },
    },
    "/v1/jobs/:id/events": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        if (!jobs.get(id)) return json({ error: "Not found" }, 404);
        const url = new URL(req.url);
        const limit = Number(url.searchParams.get("limit") ?? 100);
        return json({
          events: jobs.eventsFor(id, Number.isFinite(limit) ? limit : 100),
        });
      },
    },
    "/v1/logs": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const url = new URL(req.url);
        const kind = url.searchParams.get("kind") as
          | "job"
          | "tool"
          | "error"
          | "server"
          | null;
        const limit = Number(url.searchParams.get("limit") ?? 100);
        const before = url.searchParams.get("before");
        return json({
          events: logs.list({
            kind: kind ?? undefined,
            limit: Number.isFinite(limit) ? limit : 100,
            before: before ? Number(before) : undefined,
          }),
        });
      },
    },
    "/v1/collect-error": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const url = new URL(req.url);
        const limit = Number(url.searchParams.get("limit") ?? 50);
        try {
          const records = await errors.list(Number.isFinite(limit) ? limit : 50);
          return json({ records });
        } catch (err) {
          console.error("[collect-error] redis list failed", err);
          return json(
            { error: err instanceof Error ? err.message : "Failed to list errors" },
            503,
          );
        }
      },
      POST: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const parsed = await readJson<CollectErrorInput>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        const message = typeof body.message === "string" ? body.message.trim() : "";
        if (!message) return json({ error: "message is required" }, 400);
        try {
          const record = await errors.save({
            message,
            code: typeof body.code === "string" ? body.code : undefined,
            source: typeof body.source === "string" ? body.source : undefined,
            clientId: typeof body.clientId === "string" ? body.clientId : undefined,
            jobId: typeof body.jobId === "string" ? body.jobId : undefined,
            url: typeof body.url === "string" ? body.url : undefined,
            stack: typeof body.stack === "string" ? body.stack : undefined,
            metadata:
              body.metadata && typeof body.metadata === "object" && !Array.isArray(body.metadata)
                ? body.metadata
                : undefined,
          });
          return json({ id: record.id, createdAt: record.createdAt }, 201);
        } catch (err) {
          console.error("[collect-error] redis save failed", err);
          return json(
            { error: err instanceof Error ? err.message : "Failed to store error" },
            503,
          );
        }
      },
    },
    "/v1/collect-error/:id": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        try {
          const record = await errors.get(id);
          if (!record) return json({ error: "Not found" }, 404);
          return json({ record });
        } catch (err) {
          console.error("[collect-error] redis get failed", err);
          return json(
            { error: err instanceof Error ? err.message : "Failed to read error" },
            503,
          );
        }
      },
    },
    "/v1/schedule": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const url = new URL(req.url);
        const status = url.searchParams.get("status") as
          | "pending"
          | "running"
          | "done"
          | "cancelled"
          | "error"
          | null;
        const clientId = url.searchParams.get("clientId") ?? undefined;
        const limit = Number(url.searchParams.get("limit") ?? 50);
        return json({
          tasks: await scheduler.list({
            status: status ?? undefined,
            clientId,
            limit: Number.isFinite(limit) ? limit : 50,
          }),
        });
      },
      POST: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const parsed = await readJson<ScheduleInput>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        try {
          const task = await scheduler.schedule(body);
          return json({ task }, 201);
        } catch (err) {
          return json(
            { error: err instanceof Error ? err.message : String(err) },
            400,
          );
        }
      },
    },
    "/v1/schedule/:id": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        const task = await scheduler.get(id);
        if (!task) return json({ error: "Not found" }, 404);
        return json({ task });
      },
      DELETE: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        try {
          const task = await scheduler.cancel(id);
          if (!task) return json({ error: "Not found" }, 404);
          return json({ task });
        } catch (err) {
          return json(
            { error: err instanceof Error ? err.message : String(err) },
            400,
          );
        }
      },
    },
    "/v1/watchers": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const url = new URL(req.url);
        const status = url.searchParams.get("status") as WatcherStatus | null;
        const clientId = url.searchParams.get("clientId") ?? undefined;
        const limit = Number(url.searchParams.get("limit") ?? 50);
        return json({
          watchers: watchers.list({
            status: status ?? undefined,
            clientId,
            limit: Number.isFinite(limit) ? limit : 50,
          }),
        });
      },
      POST: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const parsed = await readJson<WatcherInput>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        try {
          const watcher = watchers.create(body);
          logs.append({
            kind: "server",
            level: "info",
            title: "watcher:create",
            body: watcher.title,
            clientId: watcher.clientId,
            source: "watchers",
          });
          return json({ watcher }, 201);
        } catch (err) {
          return json(
            { error: err instanceof Error ? err.message : String(err) },
            400,
          );
        }
      },
    },
    "/v1/watchers/:id": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        const watcher = watchers.get(id);
        if (!watcher) return json({ error: "Not found" }, 404);
        return json({ watcher });
      },
      PATCH: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        const parsed = await readJson<Partial<WatcherInput> & { status?: WatcherStatus }>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        const watcher = watchers.update(id, {
          ...body,
          ...(body.status === "active" ? { nextCheckAt: Date.now(), lastError: undefined } : {}),
        });
        if (!watcher) return json({ error: "Not found" }, 404);
        return json({ watcher });
      },
      DELETE: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        if (!watchers.delete(id)) return json({ error: "Not found" }, 404);
        return json({ ok: true });
      },
    },
    "/v1/anime-trackers": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const url = new URL(req.url);
        const status = url.searchParams.get("status") as AnimeTrackerStatus | null;
        const limit = Number(url.searchParams.get("limit") ?? 50);
        const trackers = await getAnimeStore().list({
          status: status ?? undefined,
          limit: Number.isFinite(limit) ? limit : 50,
        });
        return json({
          trackers: trackers.map(publicAnimeTracker),
        });
      },
      POST: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const parsed = await readJson<AnimeCreateBody>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        try {
          const tracker = await getAnimeStore().create({
            title: body.title ?? "",
            imageUrl: body.imageUrl ?? "",
            releaseAt: body.releaseAt ?? "",
            kind: body.kind,
            episode: body.episode,
          });
          logs.append({
            kind: "server",
            level: "info",
            title: "anime:create",
            body: tracker.title,
            clientId: tracker.clientId,
            source: "anime",
          });
          return json({ tracker: publicAnimeTracker(tracker) }, 201);
        } catch (err) {
          return json(
            { error: err instanceof Error ? err.message : String(err) },
            400,
          );
        }
      },
    },
    "/v1/anime-trackers/:id": {
      GET: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        const tracker = await getAnimeStore().get(id);
        if (!tracker) return json({ error: "Not found" }, 404);
        return json({ tracker: publicAnimeTracker(tracker) });
      },
      PATCH: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        const parsed = await readJson<AnimePatchBody>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        try {
          const tracker = await getAnimeStore().update(id, {
            title: body.title,
            imageUrl: body.imageUrl,
            kind: body.kind,
            episode: body.episode,
            status: body.status,
            ...(body.releaseAt
              ? { nextReleaseAt: parseReleaseAt(body.releaseAt) }
              : {}),
            ...(body.status === "active"
              ? { lastError: undefined, lastAttemptAt: undefined }
              : {}),
          });
          if (!tracker) return json({ error: "Not found" }, 404);
          return json({ tracker: publicAnimeTracker(tracker) });
        } catch (err) {
          return json(
            { error: err instanceof Error ? err.message : String(err) },
            400,
          );
        }
      },
      DELETE: async (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const id = (req as Request & { params: { id: string } }).params.id;
        if (!(await getAnimeStore().delete(id))) return json({ error: "Not found" }, 404);
        return json({ ok: true });
      },
    },
    "/v1/notify-queue": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const url = new URL(req.url);
        const status = url.searchParams.get("status") as
          | "pending"
          | "delivered"
          | "skipped"
          | "failed"
          | null;
        const limit = Number(url.searchParams.get("limit") ?? 50);
        return json({
          events: notifyQueue.list({
            status: status ?? undefined,
            limit: Number.isFinite(limit) ? limit : 50,
          }),
        });
      },
    },
    "/v1/canvases": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        const url = new URL(req.url);
        const limit = Number(url.searchParams.get("limit") ?? 10);
        return json({
          canvases: canvases.list(Number.isFinite(limit) ? limit : 10).map((c) => {
            const createdMs = Date.parse(c.createdAt);
            return {
              id: c.id,
              title: c.title,
              createdAt: c.createdAt,
              expiresAt: Number.isFinite(createdMs)
                ? new Date(createdMs + config.canvasTtlMs).toISOString()
                : c.createdAt,
              url: `/r/${c.id}`,
            };
          }),
        });
      },
    },
    "/v1/store": {
      GET: async (req: Request) => {
        const denied = requireAuth(req);
        if (denied) return denied;
        return json(getStore().dump());
      },
      PUT: async (req: Request) => {
        const denied = requireAuth(req);
        if (denied) return denied;
        const parsed = await readJson<unknown>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return json({ error: "key and value must be strings" }, 400);
        }
        const rec = body as { key?: unknown; value?: unknown };
        if (typeof rec.key !== "string" || rec.key === "" || typeof rec.value !== "string") {
          return json({ error: "key and value must be strings" }, 400);
        }
        const entry = getStore().put(rec.key, rec.value);
        return json({ entry });
      },
      DELETE: async (req: Request) => {
        const denied = requireAuth(req);
        if (denied) return denied;
        const parsed = await readJson<unknown>(req);
        if (!parsed.ok) return parsed.response;
        const body = parsed.body;
        if (!body || typeof body !== "object" || Array.isArray(body)) {
          return json({ error: "key must be a string" }, 400);
        }
        const rec = body as { key?: unknown };
        if (typeof rec.key !== "string") {
          return json({ error: "key must be a string" }, 400);
        }
        getStore().delete(rec.key);
        return json({ ok: true });
      },
    },
    "/v1/presence": {
      GET: (req: Request) => {
        const denied = requireAuth(req); if (denied) return denied;
        return json({
          anyOnline: clients.anyOnline(),
          clients: clients.presenceSnapshot(),
        });
      },
    },
    "/v1/ws": {
      GET: (req: Request, server: { upgrade: (req: Request, opts: { data: { authed: boolean; clientId: undefined } }) => boolean }) => {
        const token = extractBearer(req);
        if (!authorize(token)) {
          return json({ error: "Unauthorized" }, 401);
        }
        const upgraded = server.upgrade(req, {
          data: { authed: !config.cloudToken || Boolean(token), clientId: undefined },
        });
        if (!upgraded) {
          return new Response("WebSocket upgrade failed", { status: 400 });
        }
        return undefined;
      },
    },
  };
}
