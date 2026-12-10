// Правила разбора заявки: какой ввод принимаем, сколько ждём модель
// и какой её ответ считаем годным. HTTP здесь нет — только решения.

export const TOPICS = Object.freeze(["delivery", "pricing", "other"]);
export const MODEL_TIMEOUT_MS = 300;

export const MANUAL_REVIEW = Object.freeze({ status: "manual_review", topic: null, draft: null });

class ModelTimeoutError extends Error {}

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonBlankString(value) {
  return typeof value === "string" && value.trim() !== "";
}

/** Текст заявки из разобранного JSON-тела или null, если ввод некорректный. */
export function readText(body) {
  if (!isPlainObject(body) || !isNonBlankString(body.text)) return null;
  return body.text;
}

/** Проверяет сырой ответ модели. Возвращает { topic, draft } или null. */
export function parseModelOutput(raw) {
  if (typeof raw !== "string") return null;
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainObject(data)) return null;
  if (!TOPICS.includes(data.topic)) return null;
  if (!isNonBlankString(data.draft)) return null;
  return { topic: data.topic, draft: data.draft.trim() };
}

/**
 * Спрашивает модель и возвращает ответ API: ready с темой и черновиком
 * или manual_review, если модель не уложилась в срок, упала или ответила не по контракту.
 * log получает причину ручного разбора: timeout, model_error или invalid_output.
 */
export async function triage(text, { classify, timeoutMs = MODEL_TIMEOUT_MS, log = () => {} }) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new ModelTimeoutError());
      controller.abort(); // освобождаем модель, если она умеет слушать signal
    }, timeoutMs);
  });

  let raw;
  try {
    // race, а не только signal: модель может проигнорировать отмену.
    raw = await Promise.race([classify(text, { signal: controller.signal }), timeout]);
  } catch (error) {
    log(error instanceof ModelTimeoutError ? "timeout" : "model_error");
    return MANUAL_REVIEW;
  } finally {
    clearTimeout(timer);
  }

  const result = parseModelOutput(raw);
  if (result === null) {
    log("invalid_output");
    return MANUAL_REVIEW;
  }
  return { status: "ready", ...result };
}
