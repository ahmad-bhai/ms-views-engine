import crypto from "crypto";

const FIREBASE_VIEWS_ROOT = "https://leaderboard-fa467-default-rtdb.firebaseio.com/views";

async function fbGet(subPath) {
  const clean = String(subPath || "").replace(/^\/+|\/+$/g, "");
  const res = await fetch(`${FIREBASE_VIEWS_ROOT}/${clean}.json`, {
    method: "GET",
    headers: { Accept: "application/json" }
  });
  if (!res.ok) return null;
  return await res.json();
}

async function fbPut(subPath, data) {
  const clean = String(subPath || "").replace(/^\/+|\/+$/g, "");
  const res = await fetch(`${FIREBASE_VIEWS_ROOT}/${clean}.json`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  return res.ok;
}

async function fbDelete(subPath) {
  const clean = String(subPath || "").replace(/^\/+|\/+$/g, "");
  const res = await fetch(`${FIREBASE_VIEWS_ROOT}/${clean}.json`, {
    method: "DELETE"
  });
  return res.ok;
}

function buildSingleKey() {
  return "ms_live_" + crypto.randomBytes(18).toString("hex");
}

function parseBody(req) {
  if (!req.body) return {};
  if (typeof req.body === "string") {
    try {
      return JSON.parse(req.body);
    } catch (_) {
      return {};
    }
  }
  return req.body;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  const body = parseBody(req);
  const action = String(req.query?.action || body.action || "").trim().toLowerCase();

  try {
    // Status / Get current single key
    if (req.method === "GET" && (!action || action === "status" || action === "get")) {
      const activeKey = await fbGet("key/active");
      const stats = (await fbGet("stats")) || {
        totalRequests: 0,
        totalQueuedCount: 0,
        lastUpdatedAt: null
      };

      return res.status(200).json({
        ok: true,
        engine: "MS VIEWS ENGINE",
        hasActiveKey: Boolean(activeKey && activeKey.key),
        keyData: activeKey || null,
        stats
      });
    }

    // Generate ONLY if no active key exists
    if (action === "generate") {
      const existing = await fbGet("key/active");
      if (existing && existing.key) {
        return res.status(409).json({
          ok: false,
          error: "An active key already exists. Revoke or delete it before generating a new one.",
          hasActiveKey: true,
          keyData: existing
        });
      }

      const newKeyObj = {
        key: buildSingleKey(),
        status: "active",
        mode: "public+private",
        createdAt: new Date().toISOString(),
        usageCount: 0,
        lastUsedAt: null
      };

      await fbPut("key/active", newKeyObj);
      await fbPut("key/last_event", {
        type: "generated",
        keyPrefix: newKeyObj.key.slice(0, 14) + "...",
        at: newKeyObj.createdAt
      });

      return res.status(200).json({
        ok: true,
        message: "Single engine key generated.",
        hasActiveKey: true,
        keyData: newKeyObj
      });
    }

    // Revoke or Delete the single active key
    if (action === "revoke" || action === "delete" || req.method === "DELETE") {
      const existing = await fbGet("key/active");
      await fbDelete("key/active");
      await fbPut("key/last_event", {
        type: action === "delete" ? "deleted" : "revoked",
        hadKey: Boolean(existing && existing.key),
        at: new Date().toISOString()
      });

      return res.status(200).json({
        ok: true,
        message: action === "delete" ? "Active key deleted." : "Active key revoked.",
        hasActiveKey: false,
        keyData: null
      });
    }

    return res.status(400).json({
      ok: false,
      error: "Unsupported action. Use status, generate, revoke, or delete."
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      error: err?.message || "Backend error"
    });
  }
}
