// lib/openrouter.js
// Unified AI chat-completions client supporting Google Gemini (OpenAI-compatible endpoint)
// and OpenRouter, preserving full backward compatibility and automatic Gemini model-retirement fallback.

const OPENROUTER_URL =
  'https://openrouter.ai/api/v1/chat/completions';

const GEMINI_OPENAI_URL =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const GEMINI_FALLBACK_MODEL = 'gemini-flash-lite-latest';
const DEFAULT_OPENROUTER_MODEL = 'qwen/qwen3.7-plus';

// ذاكرة مؤقتة للنماذج المتقاعدة (404) لمدة ساعة لتفادي تكرار طلبات 404 المهدرة في نفس الحاوية الدافئة
const RETIRED_MODEL_TTL_MS = 60 * 60 * 1000;
const retiredGeminiModels = new Map();

function isGeminiModelMarkedRetired(model, now = Date.now()) {
  const retiredAt = retiredGeminiModels.get(model);
  if (retiredAt === undefined) return false;
  if (now - retiredAt >= RETIRED_MODEL_TTL_MS) {
    retiredGeminiModels.delete(model);
    return false;
  }
  return true;
}

function _resetGeminiFallbackCache() {
  retiredGeminiModels.clear();
}

function toFreeVariant(model) {
  return model.endsWith(':free') ? model : `${model}:free`;
}

function toPaidVariant(model) {
  return model.endsWith(':free')
    ? model.slice(0, -':free'.length)
    : model;
}

function resolveAiProviderConfig(env = process.env) {
  const geminiKey = typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  const openrouterKey = typeof env.OPENROUTER_API_KEY === 'string' ? env.OPENROUTER_API_KEY.trim() : '';
  const forcedProvider = typeof env.AI_TEACHER_PROVIDER === 'string'
    ? env.AI_TEACHER_PROVIDER.trim().toLowerCase()
    : '';

  const useGemini = forcedProvider === 'gemini' || (forcedProvider !== 'openrouter' && Boolean(geminiKey));

  if (useGemini) {
    const tutorModel = (typeof env.GEMINI_MODEL === 'string' && env.GEMINI_MODEL.trim()) || DEFAULT_GEMINI_MODEL;
    const classifierModel = (typeof env.GEMINI_CLASSIFIER_MODEL === 'string' && env.GEMINI_CLASSIFIER_MODEL.trim()) || tutorModel;
    return {
      provider: 'gemini',
      apiKey: geminiKey,
      tutorModel,
      classifierModel,
    };
  }

  const tutorModel = (typeof env.OPENROUTER_MODEL === 'string' && env.OPENROUTER_MODEL.trim()) || DEFAULT_OPENROUTER_MODEL;
  const classifierModel = (typeof env.OPENROUTER_CLASSIFIER_MODEL === 'string' && env.OPENROUTER_CLASSIFIER_MODEL.trim()) || tutorModel;
  return {
    provider: 'openrouter',
    apiKey: openrouterKey,
    tutorModel,
    classifierModel,
  };
}

async function callOpenRouter({
  provider = 'openrouter',
  apiKey,
  model,
  messages,
  maxTokens,
  reasoning,
  reasoningEffort,
  temperature,
  referer,
  title,
  signal
}) {
  const isGemini = provider === 'gemini';
  const endpointUrl = isGemini ? GEMINI_OPENAI_URL : OPENROUTER_URL;
  const geminiFallback = (typeof process.env.GEMINI_FALLBACK_MODEL === 'string' && process.env.GEMINI_FALLBACK_MODEL.trim())
    || GEMINI_FALLBACK_MODEL;

  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
    ...(!isGemini && referer ? { 'HTTP-Referer': referer } : {}),
    ...(!isGemini && title ? { 'X-Title': title } : {}),
  };

  const buildPayload = (targetModel, includeGeminiEffort) => ({
    model: targetModel,
    messages,
    max_tokens: maxTokens,
    ...(isGemini
      ? (includeGeminiEffort && reasoningEffort ? { reasoning_effort: reasoningEffort } : {})
      : (reasoning ? { reasoning } : {})),
    ...(temperature !== undefined ? { temperature } : {}),
  });

  const skipRetiredPrimary = isGemini
    && model !== geminiFallback
    && isGeminiModelMarkedRetired(model);

  const initialModel = skipRetiredPrimary ? geminiFallback : model;
  const resp = await fetch(endpointUrl, {
    method: 'POST',
    ...(signal ? { signal } : {}),
    headers,
    body: JSON.stringify(buildPayload(initialModel, !skipRetiredPrimary)),
  });

  // تحويل تلقائي إلى gemini-flash-lite-latest عند تقاعد النموذج المثبت (HTTP 404)
  if (
    isGemini &&
    resp &&
    resp.status === 404 &&
    initialModel !== geminiFallback &&
    !(signal && signal.aborted)
  ) {
    retiredGeminiModels.set(initialModel, Date.now());
    if (resp.body && typeof resp.body.cancel === 'function') {
      await resp.body.cancel().catch(() => {});
    }
    const fallbackResp = await fetch(endpointUrl, {
      method: 'POST',
      ...(signal ? { signal } : {}),
      headers,
      body: JSON.stringify(buildPayload(geminiFallback, false)),
    });
    return {
      resp: fallbackResp,
      modelUsed: geminiFallback,
      usedFallback: false,
      usedLatestFallback: true,
    };
  }

  return {
    resp,
    modelUsed: initialModel,
    usedFallback: false,
    usedLatestFallback: skipRetiredPrimary,
  };
}

module.exports = {
  callOpenRouter,
  resolveAiProviderConfig,
  _resetGeminiFallbackCache,
  toFreeVariant,
  toPaidVariant,
  OPENROUTER_URL,
  GEMINI_OPENAI_URL,
  DEFAULT_GEMINI_MODEL,
  GEMINI_FALLBACK_MODEL,
  DEFAULT_OPENROUTER_MODEL,
};
