import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createApp } from "../app.mjs";
import { MANUAL_REVIEW } from "../triage.mjs";

const reasons = [];
let server;
let baseUrl;

before(async () => {
  // Настоящий HTTP-сервер с выданным имитатором модели, без изменений в нём.
  server = createServer(createApp({ log: (reason) => reasons.push(reason) }));
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

function stop(app) {
  app.closeAllConnections(); // иначе close ждёт зависший запрос
  return new Promise((resolve) => app.close(resolve));
}

after(() => stop(server));

// Отдельный сервер с подменённой моделью — для ответов, которых имитатор не умеет.
async function withApp(options, run) {
  const app = createServer(createApp({ log: () => {}, ...options }));
  await new Promise((resolve) => app.listen(0, "127.0.0.1", resolve));
  try {
    return await run(`http://127.0.0.1:${app.address().port}`);
  } finally {
    await stop(app);
  }
}

async function post(body, url = baseUrl) {
  const response = await fetch(`${url}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
    // Если сервер завис (например, сломался таймаут), тест падает, а не висит.
    signal: AbortSignal.timeout(3_000),
  });
  return { status: response.status, body: await response.json() };
}

describe("сбой модели → ручной разбор без черновика", () => {
  const cases = [
    ["[timeout]", "timeout"],
    ["[error]", "model_error"],
    ["[bad-json]", "invalid_output"],
    ["[bad-topic]", "invalid_output"],
    ["[empty-draft]", "invalid_output"],
  ];

  for (const [marker, reason] of cases) {
    test(`${marker} → 200 manual_review (${reason})`, async () => {
      reasons.length = 0;
      const reply = await post({ text: `Когда доставка? ${marker}` });
      assert.equal(reply.status, 200);
      assert.deepEqual(reply.body, { status: "manual_review", topic: null, draft: null });
      assert.deepEqual(reasons, [reason]);
    });
  }

  test("таймаут срабатывает через ~300 мс, а не через 1,2 с имитатора", async () => {
    const started = performance.now();
    const reply = await post({ text: "[timeout]" });
    const elapsed = performance.now() - started;
    assert.equal(reply.body.status, "manual_review");
    assert.ok(elapsed >= 250 && elapsed < 600, `ответ через ${Math.round(elapsed)} мс`);
  });

  // Ответы, которых выданный имитатор не умеет: подменяем модель.
  const oddOutputs = [
    ["JSON null", "null"],
    ["JSON-массив", "[]"],
    ["JSON-число", "42"],
    ["не строка", { topic: "other", draft: "Привет" }],
    ["нет черновика", JSON.stringify({ topic: "other" })],
    ["черновик не строка", JSON.stringify({ topic: "other", draft: 42 })],
  ];

  for (const [name, output] of oddOutputs) {
    test(`ответ модели: ${name} → 200 manual_review, а не 500`, async () => {
      const reply = await withApp({ classify: async () => output }, (url) => post({ text: "текст" }, url));
      assert.equal(reply.status, 200);
      assert.deepEqual(reply.body, MANUAL_REVIEW);
    });
  }

  test("модель, которая игнорирует отмену и не отвечает, тоже даёт ручной разбор; отмена ей отправлена", async () => {
    let signal;
    const hangs = (_text, options) => {
      signal = options.signal;
      return new Promise(() => {});
    };
    const reply = await withApp({ classify: hangs, timeoutMs: 50 }, (url) => post({ text: "текст" }, url));
    assert.equal(reply.status, 200);
    assert.deepEqual(reply.body, MANUAL_REVIEW);
    assert.equal(signal.aborted, true);
  });
});

describe("корректный ответ модели → ready", () => {
  const cases = [
    ["Когда будет доставка заказа?", "delivery"],
    ["Какая цена подписки?", "pricing"],
    ["Здравствуйте, хочу поговорить с менеджером", "other"],
  ];

  for (const [text, topic] of cases) {
    test(`«${text}» → ${topic}`, async () => {
      const reply = await post({ text });
      assert.equal(reply.status, 200);
      assert.deepEqual(Object.keys(reply.body).sort(), ["draft", "status", "topic"]);
      assert.equal(reply.body.status, "ready");
      assert.equal(reply.body.topic, topic);
      assert.ok(reply.body.draft.trim().length > 0);
    });
  }
});

describe("некорректный ввод → 400 invalid_input", () => {
  const cases = [
    ["пустая строка", { text: "" }],
    ["только пробелы", { text: "  \n\t " }],
    ["нет поля text", {}],
    ["text — число", { text: 42 }],
    ["text — null", { text: null }],
    ["тело — массив", "[]"],
    ["тело — null", "null"],
    ["битый JSON", "{\"text\":"],
    ["пустое тело", ""],
  ];

  for (const [name, body] of cases) {
    test(name, async () => {
      const reply = await post(body);
      assert.equal(reply.status, 400);
      assert.deepEqual(reply.body, { status: "invalid_input" });
    });
  }
});
