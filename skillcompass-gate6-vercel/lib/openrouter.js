// lib/openrouter.js
// Unified AI chat-completions client supporting Google Gemini (OpenAI-compatible endpoint)
// and OpenRouter, preserving full backward compatibility.

const OPENROUTER_URL =
  'https://openrouter.ai/api/v1/chat/completions';

const GEMINI_OPENAI_URL =
  'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions';

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_OPENROUTER_MODEL = 'qwen/qwen3.7-plus';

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
  const modelToUse = model;

  const headers = {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${apiKey}`,
    ...(!isGemini && referer ? { 'HTTP-Referer': referer } : {}),
    ...(!isGemini && title ? { 'X-Title': title } : {}),
  };

  const payload = {
    model: modelToUse,
    messages,
    max_tokens: maxTokens,
    ...(isGemini
      ? (reasoningEffort ? { reasoning_effort: reasoningEffort } : {})
      : (reasoning ? { reasoning } : {})),
    ...(temperature !== undefined ? { temperature } : {}),
  };

  const resp = await fetch(endpointUrl, {
    method: 'POST',
    ...(signal ? { signal } : {}),
    headers,
    body: JSON.stringify(payload),
  });

  return {
    resp,
    modelUsed: modelToUse,
    usedFallback: false
  };
}

module.exports = {
  callOpenRouter,
  resolveAiProviderConfig,
  OPENROUTER_URL,
  GEMINI_OPENAI_URL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_OPENROUTER_MODEL,
  toFreeVariant,
  toPaidVariant
};
