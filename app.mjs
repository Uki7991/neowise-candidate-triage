// HTTP-слой: маршруты, разбор тела запроса и коды ответов.
// Решения о вводе и ответе модели принимает triage.mjs.

import { readFile } from "node:fs/promises";
import { classify as mockClassify } from "./mock-ai.mjs";
import { MODEL_TIMEOUT_MS, readText, triage } from "./triage.mjs";

const html = await readFile(new URL("./index.html", import.meta.url));

const INVALID_INPUT = Object.freeze({ status: "invalid_input" });

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function readJson(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function logManualReview(reason) {
  console.warn(`triage: manual_review (${reason})`);
}

export function createApp({ classify = mockClassify, timeoutMs = MODEL_TIMEOUT_MS, log = logManualReview } = {}) {
  async function handleTriage(request, response) {
    let body;
    try {
      body = await readJson(request);
    } catch {
      return json(response, 400, INVALID_INPUT);
    }
    const text = readText(body);
    if (text === null) return json(response, 400, INVALID_INPUT);
    return json(response, 200, await triage(text, { classify, timeoutMs, log }));
  }

  return async function handle(request, response) {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  };
}
