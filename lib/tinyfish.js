const TINYFISH_ORIGIN = "https://agent.tinyfish.ai";

async function tinyfish(key, path, options = {}) {
  const response = await fetch(`${TINYFISH_ORIGIN}${path}`, {
    method: options.method || "GET",
    headers: {
      "X-API-Key": key,
      ...(options.body ? { "Content-Type": "application/json" } : {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = { message: text.slice(0, 400) };
  }
  if (!response.ok) {
    const message =
      payload?.error?.message ||
      payload?.message ||
      `TinyFish رد بحالة ${response.status}`;
    const error = new Error(message);
    error.status = response.status;
    error.payload = payload;
    throw error;
  }
  return payload;
}

function startRun(key, body) {
  return tinyfish(key, "/v1/automation/run-async", { method: "POST", body });
}

function getRun(key, runId) {
  return tinyfish(key, `/v1/runs/${encodeURIComponent(runId)}?screenshots=none&html=none`);
}

function cancelRun(key, runId) {
  return tinyfish(key, `/v1/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST", body: {} });
}

function listVaultItems(key) {
  return tinyfish(key, "/v1/vault/items");
}

module.exports = { startRun, getRun, cancelRun, listVaultItems };
