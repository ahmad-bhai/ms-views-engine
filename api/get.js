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

async function fbPatch(subPath, data) {
  const clean = String(subPath || "").replace(/^\/+|\/+$/g, "");
  const res = await fetch(`${FIREBASE_VIEWS_ROOT}/${clean}.json`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data)
  });
  return res.ok;
}

function parsePostTarget(rawPost) {
  const input = decodeURIComponent(String(rawPost || "").trim());
  if (!input) {
    return { valid: false, raw: input, channel: "", messageId: "", previewUrl: "" };
  }

  // Matches https://t.me/s/channel/123 or https://t.me/channel/123 or channel/123
  const urlMatch = input.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me|telegram\.dog)\/(?:s\/)?([A-Za-z0-9_]+)\/(\d+)/i);
  if (urlMatch) {
    const channel = urlMatch[1];
    const messageId = urlMatch[2];
    return {
      valid: true,
      raw: input,
      channel,
      messageId,
      previewUrl: `https://t.me/s/${channel}/${messageId}`
    };
  }

  const slashMatch = input.match(/^@?([A-Za-z0-9_]+)\/(\d+)$/);
  if (slashMatch) {
    const channel = slashMatch[1];
    const messageId = slashMatch[2];
    return {
      valid: true,
      raw: input,
      channel,
      messageId,
      previewUrl: `https://t.me/s/${channel}/${messageId}`
    };
  }

  const idOnlyMatch = input.match(/^(\d+)$/);
  if (idOnlyMatch) {
    return {
      valid: true,
      raw: input,
      channel: "unknown",
      messageId: idOnlyMatch[1],
      previewUrl: ""
    };
  }

  return {
    valid: true,
    raw: input,
    channel: input.replace(/^@/, ""),
    messageId: "",
    previewUrl: ""
  };
}

async function probePublicPreview(previewUrl) {
  if (!previewUrl) {
    return { reachable: false, status: 0, note: "No public channel preview URL" };
  }
  try {
    const res = await fetch(previewUrl, {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      }
    });
    const html = await res.text();
    const hasPost = html.includes("tgme_widget_message");
    return {
      reachable: res.ok,
      status: res.status,
      postFoundInPreview: hasPost
    };
  } catch (err) {
    return {
      reachable: false,
      status: 0,
      error: err?.message || "Fetch failed"
    };
  }
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    return res.status(200).end();
  }

  try {
    const q = req.query || {};
    const key = decodeURIComponent(String(q.key || "").trim());
    const postParam = String(q.post || "").trim();
    const countRaw = decodeURIComponent(String(q.count ?? "0").trim());
    const count = Math.max(0, Number.parseInt(countRaw, 10) || 0);

    if (!key) {
      return res.status(401).json({
        ok: false,
        engine: "MS VIEWS ENGINE",
        error: "Missing key parameter"
      });
    }

    const activeKeyObj = await fbGet("key/active");
    if (!activeKeyObj || activeKeyObj.status !== "active" || activeKeyObj.key !== key) {
      return res.status(403).json({
        ok: false,
        engine: "MS VIEWS ENGINE",
        error: "Invalid or revoked engine key"
      });
    }

    const target = parsePostTarget(postParam);
    if (!target.valid || !target.raw) {
      return res.status(400).json({
        ok: false,
        engine: "MS VIEWS ENGINE",
        error: "Invalid post parameter"
      });
    }

    const probe = await probePublicPreview(target.previewUrl);
    const jobId = "view_" + Date.now() + "_" + crypto.randomBytes(4).toString("hex");
    const nowIso = new Date().toISOString();

    const jobRecord = {
      jobId,
      keyUsed: key.slice(0, 14) + "...",
      post: target.raw,
      channel: target.channel,
      messageId: target.messageId,
      requestedCount: count,
      previewProbe: probe,
      status: count > 0 ? "queued" : "dispatched",
      createdAt: nowIso
    };

    await fbPut(`orders/${jobId}`, jobRecord);

    const prevStats = (await fbGet("stats")) || {
      totalRequests: 0,
      totalQueuedCount: 0,
      lastUpdatedAt: null
    };

    const nextStats = {
      totalRequests: Number(prevStats.totalRequests || 0) + 1,
      totalQueuedCount: Number(prevStats.totalQueuedCount || 0) + count,
      lastJobId: jobId,
      lastPost: target.raw,
      lastCount: count,
      lastUpdatedAt: nowIso
    };

    await fbPut("stats", nextStats);
    await fbPatch("key/active", {
      usageCount: Number(activeKeyObj.usageCount || 0) + 1,
      lastUsedAt: nowIso
    });

    return res.status(200).json({
      ok: true,
      engine: "MS VIEWS ENGINE",
      jobId,
      target,
      count,
      probe,
      stats: nextStats,
      timestamp: nowIso
    });
  } catch (err) {
    return res.status(500).json({
      ok: false,
      engine: "MS VIEWS ENGINE",
      error: err?.message || "Views engine error"
    });
  }
}
