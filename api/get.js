import crypto from "crypto";

const FIREBASE_VIEWS_ROOT = "https://leaderboard-fa467-default-rtdb.firebaseio.com/views";
const MAX_DIRECT_ATTEMPTS = 25;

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
  let input = String(rawPost || "").trim();
  try {
    input = decodeURIComponent(input);
  } catch (_) {}

  // Fix collapsed double slash like "https:/t.me/..."
  input = input.replace(/^(https?:)\/([^/])/i, "$1//$2").trim();

  if (!input) {
    return { valid: false, raw: input, channel: "", messageId: "", urls: [] };
  }

  const urlMatch = input.match(
    /^(?:https?:\/\/)?(?:t\.me|telegram\.me|telegram\.dog)\/(?:s\/)?([A-Za-z0-9_]+)\/(\d+)/i
  );
  if (urlMatch) {
    const channel = urlMatch[1];
    const messageId = urlMatch[2];
    return {
      valid: true,
      raw: `https://t.me/${channel}/${messageId}`,
      channel,
      messageId,
      urls: [
        `https://t.me/s/${channel}/${messageId}`,
        `https://t.me/${channel}/${messageId}?embed=1`
      ]
    };
  }

  const slashMatch = input.match(/^@?([A-Za-z0-9_]+)\/(\d+)$/);
  if (slashMatch) {
    const channel = slashMatch[1];
    const messageId = slashMatch[2];
    return {
      valid: true,
      raw: `https://t.me/${channel}/${messageId}`,
      channel,
      messageId,
      urls: [
        `https://t.me/s/${channel}/${messageId}`,
        `https://t.me/${channel}/${messageId}?embed=1`
      ]
    };
  }

  const idOnlyMatch = input.match(/^(\d+)$/);
  if (idOnlyMatch) {
    return {
      valid: true,
      raw: idOnlyMatch[1],
      channel: "",
      messageId: idOnlyMatch[1],
      urls: []
    };
  }

  return {
    valid: true,
    raw: input,
    channel: input.replace(/^@/, ""),
    messageId: "",
    urls: []
  };
}

const USER_AGENTS = [
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Mozilla/5.0 (Linux; Android 14; Infinix Note 30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1"
];

async function runViewAttempts(urls, requestedCount) {
  if (!Array.isArray(urls) || urls.length === 0) {
    return {
      attempted: 0,
      succeeded: 0,
      failed: 0,
      remainingCount: requestedCount,
      postFound: false
    };
  }

  const targetRuns =
    requestedCount > 0
      ? Math.min(requestedCount, MAX_DIRECT_ATTEMPTS)
      : 1;

  let succeeded = 0;
  let failed = 0;
  let postFound = false;

  const tasks = [];
  for (let i = 0; i < targetRuns; i++) {
    const targetUrl = urls[i % urls.length];
    const ua = USER_AGENTS[i % USER_AGENTS.length];

    const p = fetch(targetUrl, {
      method: "GET",
      headers: {
        "User-Agent": ua,
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9"
      }
    })
      .then(async r => {
        const html = await r.text();
        if (r.ok) {
          succeeded++;
          if (html.includes("tgme_widget_message")) {
            postFound = true;
          }
        } else {
          failed++;
        }
      })
      .catch(() => {
        failed++;
      });

    tasks.push(p);
  }

  await Promise.all(tasks);

  return {
    attempted: targetRuns,
    succeeded,
    failed,
    remainingCount: Math.max(0, requestedCount - targetRuns),
    postFound
  };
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

    const delivery = await runViewAttempts(target.urls, count);
    const jobId = "view_" + Date.now() + "_" + crypto.randomBytes(4).toString("hex");
    const nowIso = new Date().toISOString();

    const jobRecord = {
      jobId,
      keyUsed: key.slice(0, 14) + "...",
      post: target.raw,
      channel: target.channel,
      messageId: target.messageId,
      count,
      delivery,
      status: delivery.remainingCount > 0 ? "partial_queued" : "completed",
      createdAt: nowIso
    };

    await fbPut(`orders/${jobId}`, jobRecord);

    const prevStats = (await fbGet("stats")) || {
      totalRequests: 0,
      totalRequestedCount: 0,
      totalAttempts: 0,
      totalSucceeded: 0,
      lastUpdatedAt: null
    };

    const nextStats = {
      totalRequests: Number(prevStats.totalRequests || 0) + 1,
      totalRequestedCount: Number(prevStats.totalRequestedCount || 0) + count,
      totalAttempts: Number(prevStats.totalAttempts || 0) + delivery.attempted,
      totalSucceeded: Number(prevStats.totalSucceeded || 0) + delivery.succeeded,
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
      target: {
        valid: target.valid,
        raw: target.raw,
        channel: target.channel,
        messageId: target.messageId
      },
      count,
      delivery,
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
