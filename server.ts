import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import { GoogleGenAI, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const isProd = process.env.NODE_ENV === 'production';
const PORT = isProd ? Number(process.env.PORT) || 3000 : 3000;

const GEMINI_FALLBACK_MODELS = ['gemini-flash-lite-latest', 'gemini-2.5-flash-lite', 'gemini-2.5-flash', 'gemini-2.0-flash'] as const;

interface ThirdPartyProvider {
  id: string;
  label: string;
  kind: 'openai' | 'anthropic';
  baseUrl: string;
  apiKey: string;
  model: string;
  modelExplicitlySet: boolean;
  supportsImages: boolean;
  supportsPdf: boolean;
}

const discoveredModelCache = new Map<string, string>();

function getProviderDisplayName(id: string): string {
  const names: Record<string, string> = {
    custom: 'Custom',
    openrouter: 'OpenRouter',
    deepseek: 'DeepSeek',
    openai: 'OpenAI',
    groq: 'Groq',
    anthropic: 'Anthropic',
    cerebras: 'Cerebras',
    mistral: 'Mistral',
    xai: 'xAI',
    nvidia: 'NVIDIA NIM',
    together: 'Together AI',
    nas_freellmapi: 'NAS Synology (FreeLLMAPI)',
  };
  return names[id] || id;
}

function getConfiguredThirdPartyProviders(clientKeys?: Record<string, string>): ThirdPartyProvider[] {
  const providers: ThirdPartyProvider[] = [];
  const env = process.env;
  const ck = clientKeys || {};

  const nasKey = (ck.nas_freellmapi || env.NAS_FREELLMAPI_API_KEY || '').trim();
  const nasUrl = (env.NAS_FREELLMAPI_BASE_URL || 'http://192.168.22.32:3001/v1').trim();
  if (nasKey && nasUrl) {
    const cleanBase = nasUrl.replace(/\/+$/, '');
    const endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
    const explicit = Boolean((env.NAS_FREELLMAPI_MODEL || '').trim());
    const model = (env.NAS_FREELLMAPI_MODEL || 'gpt-4o-mini').trim();
    providers.push({
      id: 'nas_freellmapi',
      label: `NAS Synology FreeLLMAPI (${model})`,
      kind: 'openai',
      baseUrl: endpoint,
      apiKey: nasKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: true,
      supportsPdf: false,
    });
  }

  const customUrl = (env.CUSTOM_AI_BASE_URL || '').trim();
  const customKey = (env.CUSTOM_AI_API_KEY || '').trim();
  if (customUrl && customKey) {
    const cleanBase = customUrl.replace(/\/+$/, '');
    const endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
    const explicit = Boolean((env.CUSTOM_AI_MODEL || '').trim());
    const model = (env.CUSTOM_AI_MODEL || 'gpt-4o-mini').trim();
    providers.push({
      id: 'custom',
      label: `Custom (${model})`,
      kind: 'openai',
      baseUrl: endpoint,
      apiKey: customKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: true,
      supportsPdf: false,
    });
  }

  const openrouterKey = (ck.openrouter || env.OPENROUTER_API_KEY || '').trim();
  if (openrouterKey) {
    const explicit = Boolean((env.OPENROUTER_MODEL || '').trim());
    const model = (env.OPENROUTER_MODEL || 'openrouter/free').trim();
    providers.push({
      id: 'openrouter',
      label: `OpenRouter (${model})`,
      kind: 'openai',
      baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: openrouterKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: true,
      supportsPdf: true,
    });
  }

  const deepseekKey = (ck.deepseek || env.DEEPSEEK_API_KEY || '').trim();
  if (deepseekKey) {
    const explicit = Boolean((env.DEEPSEEK_MODEL || '').trim());
    const model = (env.DEEPSEEK_MODEL || 'deepseek-chat').trim();
    providers.push({
      id: 'deepseek',
      label: `DeepSeek (${model})`,
      kind: 'openai',
      baseUrl: 'https://api.deepseek.com/v1/chat/completions',
      apiKey: deepseekKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: false,
      supportsPdf: false,
    });
  }

  const openaiKey = (ck.openai || env.OPENAI_API_KEY || '').trim();
  if (openaiKey) {
    const explicit = Boolean((env.OPENAI_MODEL || '').trim());
    const model = (env.OPENAI_MODEL || 'gpt-4o-mini').trim();
    providers.push({
      id: 'openai',
      label: `OpenAI (${model})`,
      kind: 'openai',
      baseUrl: 'https://api.openai.com/v1/chat/completions',
      apiKey: openaiKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: true,
      supportsPdf: false,
    });
  }

  const groqKey = (ck.groq || env.GROQ_API_KEY || '').trim();
  if (groqKey) {
    const explicit = Boolean((env.GROQ_MODEL || '').trim());
    const model = (env.GROQ_MODEL || 'llama-3.3-70b-versatile').trim();
    providers.push({
      id: 'groq',
      label: `Groq (${model})`,
      kind: 'openai',
      baseUrl: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: groqKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: false,
      supportsPdf: false,
    });
  }

  const anthropicKey = (ck.anthropic || env.ANTHROPIC_API_KEY || '').trim();
  if (anthropicKey) {
    const explicit = Boolean((env.ANTHROPIC_MODEL || '').trim());
    const model = (env.ANTHROPIC_MODEL || 'claude-sonnet-4-5').trim();
    providers.push({
      id: 'anthropic',
      label: `Anthropic (${model})`,
      kind: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1/messages',
      apiKey: anthropicKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: true,
      supportsPdf: true,
    });
  }

  const cerebrasKey = (ck.cerebras || env.CEREBRAS_API_KEY || '').trim();
  if (cerebrasKey) {
    const explicit = Boolean((env.CEREBRAS_MODEL || '').trim());
    const model = (env.CEREBRAS_MODEL || 'llama-3.3-70b').trim();
    providers.push({
      id: 'cerebras',
      label: `Cerebras (${model})`,
      kind: 'openai',
      baseUrl: 'https://api.cerebras.ai/v1/chat/completions',
      apiKey: cerebrasKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: false,
      supportsPdf: false,
    });
  }

  const mistralKey = (ck.mistral || env.MISTRAL_API_KEY || '').trim();
  if (mistralKey) {
    const explicit = Boolean((env.MISTRAL_MODEL || '').trim());
    const model = (env.MISTRAL_MODEL || 'mistral-small-latest').trim();
    providers.push({
      id: 'mistral',
      label: `Mistral (${model})`,
      kind: 'openai',
      baseUrl: 'https://api.mistral.ai/v1/chat/completions',
      apiKey: mistralKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: false,
      supportsPdf: false,
    });
  }

  const xaiKey = (ck.xai || env.XAI_API_KEY || '').trim();
  if (xaiKey) {
    const explicit = Boolean((env.XAI_MODEL || '').trim());
    const model = (env.XAI_MODEL || 'grok-3-mini-fast').trim();
    providers.push({
      id: 'xai',
      label: `xAI (${model})`,
      kind: 'openai',
      baseUrl: 'https://api.x.ai/v1/chat/completions',
      apiKey: xaiKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: false,
      supportsPdf: false,
    });
  }

  const nvidiaKey = (ck.nvidia || env.NVIDIA_API_KEY || '').trim();
  if (nvidiaKey) {
    const explicit = Boolean((env.NVIDIA_MODEL || '').trim());
    const model = (env.NVIDIA_MODEL || 'meta/llama-3.3-70b-instruct').trim();
    providers.push({
      id: 'nvidia',
      label: `NVIDIA NIM (${model})`,
      kind: 'openai',
      baseUrl: 'https://integrate.api.nvidia.com/v1/chat/completions',
      apiKey: nvidiaKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: false,
      supportsPdf: false,
    });
  }

  const togetherKey = (ck.together || env.TOGETHER_API_KEY || '').trim();
  if (togetherKey) {
    const explicit = Boolean((env.TOGETHER_MODEL || '').trim());
    const model = (env.TOGETHER_MODEL || 'meta-llama/Llama-3.3-70B-Instruct-Turbo').trim();
    providers.push({
      id: 'together',
      label: `Together AI (${model})`,
      kind: 'openai',
      baseUrl: 'https://api.together.xyz/v1/chat/completions',
      apiKey: togetherKey,
      model,
      modelExplicitlySet: explicit,
      supportsImages: false,
      supportsPdf: false,
    });
  }

  return providers;
}

function getConfiguredProviderNames(): string[] {
  const list: string[] = [];
  if ((process.env.GEMINI_API_KEY || '').trim()) {
    list.push('Gemini (Mặc định)');
  }
  for (const p of getConfiguredThirdPartyProviders()) {
    list.push(p.label);
  }
  return list;
}

function getGeminiClientOrNull(clientApiKey?: string): GoogleGenAI | null {
  const apiKey = (clientApiKey || process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function formatAiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const looksLikeOtherProvider = /(OpenRouter|DeepSeek|OpenAI|Groq|Cerebras|Mistral|Anthropic|xAI|NVIDIA|Together|NAS|Custom)\b/i.test(raw);
  if (/429|RESOURCE_EXHAUSTED|quota/i.test(raw) && !looksLikeOtherProvider) {
    return 'API Gemini mặc định đã chạm giới hạn lượt gọi/token (429 / Quota). Hãy thêm hoặc chọn AI dự phòng (xAI, NVIDIA NIM, Cerebras, OpenRouter...) để hệ thống tự động dự phòng.';
  }
  return raw;
}

interface NormalizedChatMessage {
  role: 'user' | 'assistant';
  text: string;
  media?: { mimeType: string; data: string } | null;
}

function normalizeContentsToMessages(contents: unknown): {
  messages: NormalizedChatMessage[];
  media: { mimeType: string; data: string } | null;
} {
  if (typeof contents === 'string') {
    return { messages: [{ role: 'user', text: contents }], media: null };
  }

  const messages: NormalizedChatMessage[] = [];
  let foundMedia: { mimeType: string; data: string } | null = null;

  if (Array.isArray(contents)) {
    const looksLikePartsOnly = contents.some(
      (item) => item && typeof item === 'object' && ('inlineData' in item || ('text' in item && !('role' in item)))
    );
    if (looksLikePartsOnly) {
      const texts: string[] = [];
      for (const part of contents) {
        if (part && typeof part === 'object') {
          const rec = part as Record<string, unknown>;
          if (typeof rec.text === 'string') texts.push(rec.text);
          if (rec.inlineData && typeof rec.inlineData === 'object') {
            const inline = rec.inlineData as Record<string, unknown>;
            if (typeof inline.mimeType === 'string' && typeof inline.data === 'string') {
              foundMedia = { mimeType: inline.mimeType, data: inline.data };
            }
          }
        }
      }
      messages.push({ role: 'user', text: texts.join('\n'), media: foundMedia });
      return { messages, media: foundMedia };
    }

    for (const turn of contents) {
      if (!turn || typeof turn !== 'object') continue;
      const rec = turn as Record<string, unknown>;
      const role: 'user' | 'assistant' = rec.role === 'model' || rec.role === 'assistant' ? 'assistant' : 'user';
      const parts = Array.isArray(rec.parts) ? rec.parts : [];
      const texts: string[] = [];
      let turnMedia: { mimeType: string; data: string } | null = null;
      for (const part of parts) {
        if (part && typeof part === 'object') {
          const p = part as Record<string, unknown>;
          if (typeof p.text === 'string') texts.push(p.text);
          if (p.inlineData && typeof p.inlineData === 'object') {
            const inline = p.inlineData as Record<string, unknown>;
            if (typeof inline.mimeType === 'string' && typeof inline.data === 'string') {
              turnMedia = { mimeType: inline.mimeType, data: inline.data };
              foundMedia = turnMedia;
            }
          }
        }
      }
      if (typeof rec.content === 'string') texts.push(rec.content);
      const joined = texts.join('\n').trim();
      if (joined || turnMedia) {
        messages.push({ role, text: joined, media: turnMedia });
      }
    }
  }

  if (messages.length === 0) {
    messages.push({ role: 'user', text: JSON.stringify(contents) });
  }
  return { messages, media: foundMedia };
}

function stripJsonCodeFences(raw: string): string {
  let s = raw.trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    s = fenced[1].trim();
  }
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return s.slice(firstBrace, lastBrace + 1);
  }
  return s;
}

async function callOpenAiCompatible(
  provider: ThirdPartyProvider,
  messages: NormalizedChatMessage[],
  systemInstruction: string | undefined,
  expectJson: boolean
): Promise<string> {
  const apiMessages: Array<Record<string, unknown>> = [];
  if (systemInstruction) {
    apiMessages.push({ role: 'system', content: systemInstruction });
  }

  for (const m of messages) {
    if (m.media) {
      if (m.media.mimeType === 'application/pdf') {
        if (!provider.supportsPdf) {
          throw new Error(`${provider.label} chưa hỗ trợ đọc file PDF nhị phân trực tiếp.`);
        }
        apiMessages.push({
          role: m.role,
          content: [
            { type: 'text', text: m.text },
            {
              type: 'file',
              file: {
                filename: 'document.pdf',
                file_data: `data:application/pdf;base64,${m.media.data}`,
              },
            },
          ],
        });
      } else {
        if (!provider.supportsImages) {
          throw new Error(`${provider.label} chưa hỗ trợ đọc hình ảnh.`);
        }
        apiMessages.push({
          role: m.role,
          content: [
            { type: 'text', text: m.text },
            {
              type: 'image_url',
              image_url: { url: `data:${m.media.mimeType};base64,${m.media.data}` },
            },
          ],
        });
      }
    } else {
      apiMessages.push({ role: m.role, content: m.text });
    }
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${provider.apiKey}`,
  };
  if (provider.id === 'openrouter') {
    headers['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000';
    headers['X-Title'] = 'DEVIC Wealth';
  }

  const body: Record<string, unknown> = {
    model: provider.model,
    messages: apiMessages,
    temperature: expectJson ? 0.1 : 0.4,
  };
  if (expectJson) {
    body.response_format = { type: 'json_object' };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 55000);
  try {
    let resp = await fetch(provider.baseUrl, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!resp.ok && expectJson && resp.status === 400) {
      delete body.response_format;
      resp = await fetch(provider.baseUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    }
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`${provider.label} HTTP ${resp.status}: ${errText.slice(0, 220)}`);
    }
    const json = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    };
    const content = json.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((c) => c.text || '').join('\n').trim();
    }
    return '';
  } finally {
    clearTimeout(timer);
  }
}

async function callAnthropic(
  provider: ThirdPartyProvider,
  messages: NormalizedChatMessage[],
  systemInstruction: string | undefined
): Promise<string> {
  const apiMessages = messages.map((m) => {
    if (m.media) {
      if (m.media.mimeType === 'application/pdf') {
        return {
          role: m.role,
          content: [
            {
              type: 'document',
              source: {
                type: 'base64',
                media_type: 'application/pdf',
                data: m.media.data,
              },
            },
            { type: 'text', text: m.text },
          ],
        };
      }
      return {
        role: m.role,
        content: [
          {
            type: 'image',
            source: {
              type: 'base64',
              media_type: m.media.mimeType,
              data: m.media.data,
            },
          },
          { type: 'text', text: m.text },
        ],
      };
    }
    return { role: m.role, content: m.text };
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 55000);
  try {
    const resp = await fetch(provider.baseUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': provider.apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: provider.model,
        max_tokens: 4096,
        ...(systemInstruction ? { system: systemInstruction } : {}),
        messages: apiMessages,
      }),
      signal: controller.signal,
    });
    if (!resp.ok) {
      const errText = await resp.text().catch(() => '');
      throw new Error(`${provider.label} HTTP ${resp.status}: ${errText.slice(0, 220)}`);
    }
    const json = (await resp.json()) as {
      content?: Array<{ type?: string; text?: string }>;
    };
    return (json.content || [])
      .filter((c) => c.type === 'text')
      .map((c) => c.text || '')
      .join('\n')
      .trim();
  } finally {
    clearTimeout(timer);
  }
}

async function discoverProviderCandidateModels(provider: ThirdPartyProvider): Promise<string[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const url = provider.kind === 'anthropic'
        ? 'https://api.anthropic.com/v1/models?limit=100'
        : provider.baseUrl.replace(/\/chat\/completions\/?$/, '/models');
      const headers: Record<string, string> = provider.kind === 'anthropic'
        ? { 'x-api-key': provider.apiKey, 'anthropic-version': '2023-06-01' }
        : { Authorization: `Bearer ${provider.apiKey}` };
      const resp = await fetch(url, { headers, signal: controller.signal });
      if (!resp.ok) return [];
      const json = (await resp.json().catch(() => ({}))) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string }>;
      };
      const rawIds = (json.data || json.models || [])
        .map((m) => String(m.id || m.name || '').trim())
        .filter(Boolean);

      const nonChat = /embed|whisper|tts|guard|moderation|image|rerank|audio|dall|transcribe|safety|reward|ocr|vision-preview/i;
      let filtered = rawIds.filter((id) => !nonChat.test(id));
      if (provider.id === 'openrouter' && (!provider.modelExplicitlySet || /:free$|^openrouter\/free$/i.test(provider.model))) {
        const freeOnly = filtered.filter((id) => /:free$|^openrouter\/free$/i.test(id));
        if (freeOnly.length > 0) filtered = freeOnly;
      }
      const score = (id: string) => (
        (provider.id === 'openrouter' && /(:free$|^openrouter\/free$)/i.test(id) ? 10 : 0) +
        (/flash-lite|8b-instant|llama3\.1-8b|claude|gpt-4o|gpt-4\.1|gpt-oss|gemini|deepseek|llama-3|qwen|mistral|grok/i.test(id) ? 2 : 0)
      );
      return Array.from(new Set(filtered.sort((a, b) => score(b) - score(a)))).slice(0, 6);
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return [];
  }
}

async function discoverGeminiFallbackModels(): Promise<string[]> {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return [];
  try {
    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&key=${encodeURIComponent(apiKey)}`,
      { signal: AbortSignal.timeout(10000) }
    );
    if (!resp.ok) return [];
    const json = (await resp.json().catch(() => ({}))) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    return (json.models || [])
      .filter((m) => /gemini/i.test(m.name || '') && (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter((m) => /flash/i.test(m) && !/image|tts|live|embed|audio|thinking/i.test(m))
      .slice(0, 4);
  } catch {
    return [];
  }
}

async function callThirdPartyWithAutoModel(
  provider: ThirdPartyProvider,
  messages: NormalizedChatMessage[],
  systemInstruction: string | undefined,
  expectJson: boolean
): Promise<{ text: string; model: string; label: string }> {
  const cacheKey = `${provider.id}:${provider.apiKey.slice(-6)}`;
  const cached = discoveredModelCache.get(cacheKey);
  const initialModels = Array.from(new Set([cached, provider.model].filter(Boolean) as string[]));
  let lastErr: unknown;

  const invokeModel = async (modelName: string): Promise<string> => {
    const candidateProvider: ThirdPartyProvider = {
      ...provider,
      model: modelName,
      label: `${getProviderDisplayName(provider.id)} (${modelName})`,
    };
    const raw = candidateProvider.kind === 'anthropic'
      ? await callAnthropic(candidateProvider, messages, systemInstruction)
      : await callOpenAiCompatible(candidateProvider, messages, systemInstruction, expectJson);
    if (expectJson) {
      const cleaned = stripJsonCodeFences(raw || '');
      const parsed = JSON.parse(cleaned);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`${candidateProvider.label}: phản hồi JSON không hợp lệ`);
      }
      return cleaned;
    }
    return raw;
  };

  for (const m of initialModels) {
    try {
      const txt = await invokeModel(m);
      if (txt) {
        discoveredModelCache.set(cacheKey, m);
        return { text: txt, model: m, label: `${getProviderDisplayName(provider.id)} (${m})` };
      }
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (/HTTP (401|403)/.test(msg)) {
        throw err;
      }
    }
  }

  const discovered = await discoverProviderCandidateModels(provider);
  const extraModels = discovered.filter((m) => !initialModels.includes(m));
  for (const m of extraModels) {
    try {
      const txt = await invokeModel(m);
      if (txt) {
        discoveredModelCache.set(cacheKey, m);
        return { text: txt, model: m, label: `${getProviderDisplayName(provider.id)} (${m})` };
      }
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      if (/HTTP (401|403)/.test(msg)) {
        throw err;
      }
    }
  }

  throw (lastErr instanceof Error ? lastErr : new Error(`${provider.label}: không tìm được model hoạt động`));
}

async function generateWithAllProviders(
  contents: unknown,
  config: Record<string, unknown>,
  preferredProvider?: string,
  clientApiKey?: string,
  clientThirdPartyKeys?: Record<string, string>,
  options?: { modelOverride?: string; customBase?: string; customKey?: string; strictProvider?: boolean }
): Promise<{
  text: string;
  engine: string;
  sources: Array<{ uri: string; title: string }>;
}> {
  const ai = getGeminiClientOrNull(clientApiKey);
  const thirdPartyAll = getConfiguredThirdPartyProviders(clientThirdPartyKeys);
  let lastErr: unknown = new Error('Chưa cấu hình API AI nào trên máy chủ.');

  const pref = (preferredProvider || 'auto').trim().toLowerCase();
  const { messages, media } = normalizeContentsToMessages(contents);
  const systemInstruction = typeof config.systemInstruction === 'string' ? config.systemInstruction : undefined;
  const expectJson = config.responseMimeType === 'application/json';
  const isPdf = media?.mimeType === 'application/pdf';
  const isImage = Boolean(media && media.mimeType.startsWith('image/'));

  if (options?.customKey && (options.customBase || pref)) {
    const defaultBases: Record<string, string> = {
      deepseek: 'https://api.deepseek.com/v1/chat/completions',
      groq: 'https://api.groq.com/openai/v1/chat/completions',
      cerebras: 'https://api.cerebras.ai/v1/chat/completions',
      openrouter: 'https://openrouter.ai/api/v1/chat/completions',
      mistral: 'https://api.mistral.ai/v1/chat/completions',
      openai: 'https://api.openai.com/v1/chat/completions',
      nvidia: 'https://integrate.api.nvidia.com/v1/chat/completions',
      xai: 'https://api.x.ai/v1/chat/completions',
      together: 'https://api.together.xyz/v1/chat/completions'
    };
    const bUrl = options.customBase
      ? (options.customBase.endsWith('/chat/completions') ? options.customBase : options.customBase.replace(/\/$/, '') + '/chat/completions')
      : (defaultBases[pref] || 'https://api.openai.com/v1/chat/completions');
    const existing = thirdPartyAll.find(p => p.id === pref);
    if (existing) {
      existing.apiKey = options.customKey;
      if (options.modelOverride) existing.model = options.modelOverride;
      if (options.customBase) existing.baseUrl = bUrl;
    } else {
      thirdPartyAll.unshift({
        id: pref || 'custom',
        label: `${getProviderDisplayName(pref)} (${options.modelOverride || 'custom'})`,
        kind: pref === 'anthropic' ? 'anthropic' : 'openai',
        baseUrl: pref === 'anthropic' ? 'https://api.anthropic.com/v1/messages' : bUrl,
        apiKey: options.customKey,
        model: options.modelOverride || 'default',
        modelExplicitlySet: Boolean(options.modelOverride),
        supportsImages: true,
        supportsPdf: false
      });
    }
  } else if (options?.modelOverride) {
    const existing = thirdPartyAll.find(p => p.id === pref);
    if (existing) {
      existing.model = options.modelOverride;
      existing.modelExplicitlySet = true;
    }
  }

  const tryGemini = async () => {
    if (!ai) return null;
    let triedNotFoundOnly = true;
    const attemptGeminiModel = async (model: string) => {
      let delay = 800;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents: contents as Parameters<typeof ai.models.generateContent>[0]['contents'],
            config,
          });
          const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
          const sources = chunks
            .map((c) => ({
              uri: c?.web?.uri || '',
              title: c?.web?.title || '',
            }))
            .filter((s) => s.uri && s.title);
          return {
            text: response.text || '',
            engine: `Gemini (${model})`,
            sources,
          };
        } catch (err) {
          lastErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          if (!/404|NOT_FOUND/i.test(msg)) triedNotFoundOnly = false;
          if (/GenerateRequestsPerDay|PerDay|404|NOT_FOUND|400|INVALID_ARGUMENT/i.test(msg)) {
            break;
          }
          if (/429|RESOURCE_EXHAUSTED|503|UNAVAILABLE|timeout/i.test(msg) && attempt === 0) {
            await new Promise((r) => setTimeout(r, delay));
            delay *= 2;
            continue;
          }
          break;
        }
      }
      return null;
    };

    if (options?.modelOverride && (pref === 'gemini' || pref === 'auto')) {
      const r = await attemptGeminiModel(options.modelOverride);
      if (r) return r;
    }

    for (const model of GEMINI_FALLBACK_MODELS) {
      const r = await attemptGeminiModel(model);
      if (r) return r;
    }
    if (triedNotFoundOnly) {
      const extraGem = await discoverGeminiFallbackModels();
      for (const m of extraGem) {
        if ((GEMINI_FALLBACK_MODELS as readonly string[]).includes(m)) continue;
        const r = await attemptGeminiModel(m);
        if (r) return r;
      }
    }
    return null;
  };

  const tryOneThirdParty = async (provider: ThirdPartyProvider) => {
    if (isPdf && !provider.supportsPdf) return null;
    if (isImage && !provider.supportsImages) return null;
    try {
      const res = await callThirdPartyWithAutoModel(provider, messages, systemInstruction, expectJson);
      if (res.text) {
        return {
          text: res.text,
          engine: res.label,
          sources: [] as Array<{ uri: string; title: string }>,
        };
      }
    } catch (err) {
      lastErr = err;
    }
    return null;
  };

  const preferredThird = pref && pref !== 'auto' && pref !== 'gemini'
    ? thirdPartyAll.find((p) => p.id === pref)
    : undefined;
  if (preferredThird) {
    const r = await tryOneThirdParty(preferredThird);
    if (r) return r;
    if (options?.strictProvider) {
      throw new Error(formatAiError(lastErr));
    }
  }

  if (options?.strictProvider && pref === 'gemini') {
    const r = await tryGemini();
    if (r) return r;
    throw new Error(formatAiError(lastErr));
  }

  const gemRes = await tryGemini();
  if (gemRes) return gemRes;

  for (const provider of thirdPartyAll) {
    if (preferredThird && provider.id === preferredThird.id) continue;
    const r = await tryOneThirdParty(provider);
    if (r) return r;
  }

  if (isPdf && thirdPartyAll.length > 0) {
    throw new Error(
      'Gemini mặc định đang chạm giới hạn và các API dự phòng hiện tại chưa hỗ trợ đọc file PDF nhị phân (cần OpenRouter hoặc Anthropic cho PDF, hoặc bạn chuyển file sang Excel/CSV).'
    );
  }

  throw new Error(formatAiError(lastErr));
}

function normalizeVNPrice(raw: unknown): number {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw < 1000 ? Math.round(raw * 1000) : Math.round(raw);
  }
  let s = String(raw ?? '').trim();
  if (!s) return 0;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s)) {
    s = s.replace(/\./g, '').replace(',', '.');
  } else {
    s = s.replace(/,/g, '.').replace(/\s+/g, '');
  }
  const n = parseFloat(s.replace(/[^0-9.-]/g, ''));
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1000 ? Math.round(n * 1000) : Math.round(n);
}

function buildGoogleSheetCsvUrls(rawUrl: string, sheetName?: string): string[] {
  const u = rawUrl.trim();
  if (!u) return [];
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    throw new Error('Link Google Sheet không đúng định dạng URL.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Chỉ hỗ trợ đường dẫn http/https.');
  }
  const host = parsed.hostname.toLowerCase();
  const isGoogleSheet = host === 'docs.google.com' && parsed.pathname.includes('/spreadsheets/');
  const isCsvDirect = u.toLowerCase().includes('output=csv') || u.toLowerCase().includes('format=csv') || parsed.pathname.toLowerCase().endsWith('.csv');

  if (!isGoogleSheet && !isCsvDirect) {
    throw new Error('Vui lòng dán link Google Sheets (docs.google.com/spreadsheets/...) hoặc link xuất CSV hợp lệ.');
  }

  if (isCsvDirect && !isGoogleSheet) {
    return [u];
  }
  if (/export\?.*format=csv/i.test(u) || /gviz\/tq\?.*out:csv/i.test(u)) {
    return [u];
  }

  const idMatch = u.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (!idMatch) {
    throw new Error('Không tìm thấy ID bảng tính trong link Google Sheet.');
  }
  const spreadsheetId = idMatch[1];
  const gidMatch = u.match(/[?#&]gid=([0-9]+)/);
  const gid = gidMatch ? gidMatch[1] : '0';

  const urls: string[] = [];
  if (sheetName && sheetName.trim()) {
    urls.push(
      `https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName.trim())}`
    );
  }
  urls.push(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/gviz/tq?tqx=out:csv&gid=${gid}`);
  urls.push(`https://docs.google.com/spreadsheets/d/${spreadsheetId}/export?format=csv&gid=${gid}`);
  return urls;
}

async function fetchSheetText(urls: string[]): Promise<string> {
  let lastError = 'Không thể tải dữ liệu từ Google Sheet.';
  for (const url of urls) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const resp = await fetch(url, {
        signal: controller.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; DEVICWealthBot/1.0)',
          Accept: 'text/csv,text/plain,*/*',
        },
        redirect: 'follow',
      });
      if (!resp.ok) {
        lastError = `Google Sheet trả về HTTP ${resp.status}.`;
        continue;
      }
      const text = await resp.text();
      const head = text.slice(0, 500).toLowerCase();
      if (!text.trim() || head.includes('accounts.google.com') || head.includes('<!doctype html') || head.includes('<html')) {
        lastError = 'Google Sheet đang ở chế độ riêng tư. Hãy bật "Bất kỳ ai có đường liên kết (Người xem)" hoặc dán trực tiếp nội dung bảng vào ô bên dưới.';
        continue;
      }
      return text;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error(lastError);
}

function htmlTablesToText(html: string): string {
  return html
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<\/(p|div|li|h[1-6]|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function extractUploadedPortfolioContent(
  fileName: string,
  fileMimeType: string,
  fileBase64: string
): Promise<
  | { kind: 'text'; text: string; sourceLabel: string }
  | { kind: 'media'; mimeType: string; data: string; sourceLabel: string }
> {
  const lowerName = fileName.toLowerCase();
  const cleanBase64 = fileBase64.replace(/^data:[^;]+;base64,/, '').trim();
  const buffer = Buffer.from(cleanBase64, 'base64');

  if (!buffer.length) {
    throw new Error('File tải lên đang trống.');
  }
  if (buffer.length > 16 * 1024 * 1024) {
    throw new Error('File vượt quá giới hạn 15MB.');
  }

  // PDF or Image -> send directly to multimodal AI
  if (
    lowerName.endsWith('.pdf') ||
    fileMimeType === 'application/pdf' ||
    fileMimeType.startsWith('image/') ||
    /\.(png|jpe?g|webp|gif|bmp)$/i.test(lowerName)
  ) {
    let resolvedMime = fileMimeType;
    if (lowerName.endsWith('.pdf')) resolvedMime = 'application/pdf';
    else if (lowerName.endsWith('.png')) resolvedMime = 'image/png';
    else if (/\.(jpe?g)$/i.test(lowerName)) resolvedMime = 'image/jpeg';
    else if (lowerName.endsWith('.webp')) resolvedMime = 'image/webp';
    else if (!resolvedMime) resolvedMime = 'application/pdf';
    return {
      kind: 'media',
      mimeType: resolvedMime,
      data: cleanBase64,
      sourceLabel: `File ${fileName}`,
    };
  }

  // Excel / Spreadsheet
  if (
    /\.(xlsx|xls|xlsm|xlsb|ods)$/i.test(lowerName) ||
    fileMimeType.includes('spreadsheet') ||
    fileMimeType.includes('ms-excel')
  ) {
    const workbook = XLSX.read(buffer, { type: 'buffer' });
    const parts = workbook.SheetNames.map((name) => {
      const sheet = workbook.Sheets[name];
      const csv = XLSX.utils.sheet_to_csv(sheet).trim();
      return csv ? `=== Sheet: ${name} ===\n${csv}` : '';
    }).filter(Boolean);
    const combined = parts.join('\n\n').trim();
    if (!combined) {
      throw new Error('File Excel không có dữ liệu bảng để đọc.');
    }
    return {
      kind: 'text',
      text: combined,
      sourceLabel: `File Excel (${fileName})`,
    };
  }

  // Word .docx
  if (
    lowerName.endsWith('.docx') ||
    fileMimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const htmlRes = await mammoth.convertToHtml({ buffer });
    const textFromHtml = htmlTablesToText(htmlRes.value || '');
    const rawRes = await mammoth.extractRawText({ buffer });
    const text = textFromHtml.length >= (rawRes.value || '').trim().length ? textFromHtml : (rawRes.value || '').trim();
    if (!text) {
      throw new Error('File Word (.docx) không có nội dung văn bản hoặc bảng.');
    }
    return {
      kind: 'text',
      text,
      sourceLabel: `File Word (${fileName})`,
    };
  }

  // Legacy binary .doc
  if (lowerName.endsWith('.doc') || fileMimeType === 'application/msword') {
    throw new Error('File Word định dạng cũ (.doc) chưa hỗ trợ trực tiếp. Vui lòng lưu lại thành .docx hoặc .pdf rồi thả vào nhé.');
  }

  // CSV / TSV / TXT / JSON / HTML fallback
  const text = buffer.toString('utf8').trim();
  if (!text) {
    throw new Error('Không đọc được nội dung văn bản từ file.');
  }
  return {
    kind: 'text',
    text,
    sourceLabel: `File (${fileName})`,
  };
}

async function startServer(): Promise<void> {
  const app = express();
  const httpServer = http.createServer(app);
  app.use(express.json({ limit: '25mb' }));

  // Health check (never returns secret keys)
  app.get('/api/health', (_req, res) => {
    const providers = getConfiguredProviderNames();
    res.json({ ok: true, aiReady: providers.length > 0, providers });
  });

  // Server-side proxy for Vietnamese stock prices (avoids browser CORS issues)
  app.get('/api/stocks/prices', async (req, res) => {
    const rawTickers = String(req.query.tickers || '');
    const tickers = rawTickers
      .split(',')
      .map((s) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''))
      .filter(Boolean)
      .slice(0, 60);

    if (!tickers.length) {
      res.status(400).json({ error: 'Thiếu danh sách mã cổ phiếu.' });
      return;
    }

    const prices: Record<string, { price: number; source: string }> = {};

    try {
      const r = await fetch(`https://bgapidatafeed.vps.com.vn/getliststockdata/${tickers.join(',')}`, {
        signal: AbortSignal.timeout(7000),
      });
      if (r.ok) {
        const list = await r.json();
        if (Array.isArray(list)) {
          for (const item of list) {
            const sym = String(item?.sym || '').toUpperCase();
            const p = normalizeVNPrice(item?.lastPrice || item?.r);
            if (sym && p > 0) prices[sym] = { price: p, source: 'VPS' };
          }
        }
      }
    } catch {
      // Fallback to next source
    }

    const missing = tickers.filter((t) => !prices[t]);
    if (missing.length > 0) {
      await Promise.all(
        missing.map(async (ticker) => {
          try {
            const r = await fetch(
              `https://api-finfo.vndirect.com.vn/v4/stock_prices?sort=date&size=1&q=code:${encodeURIComponent(ticker)}`,
              { signal: AbortSignal.timeout(6000) }
            );
            if (r.ok) {
              const json = await r.json();
              const close = json?.data?.[0]?.close;
              const p = normalizeVNPrice(close);
              if (p > 0) prices[ticker] = { price: p, source: 'VNDirect' };
            }
          } catch {
            // Skip
          }
        })
      );
    }

    res.json({ ok: true, prices });
  });

  // AI-powered Google Sheet / Raw Table / Uploaded File (PDF, Excel, Word, CSV, Image) reader with 3rd-party fallback
  app.post('/api/stocks/parse-sheet', async (req, res) => {
    try {
      const sheetUrl = typeof req.body?.sheetUrl === 'string' ? req.body.sheetUrl.trim() : '';
      const sheetName = typeof req.body?.sheetName === 'string' ? req.body.sheetName.trim() : '';
      const rawText = typeof req.body?.rawText === 'string' ? req.body.rawText.trim() : '';
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
      const fileMimeType = typeof req.body?.fileMimeType === 'string' ? req.body.fileMimeType.trim() : '';
      const fileBase64 = typeof req.body?.fileBase64 === 'string' ? req.body.fileBase64.trim() : '';
      const preferredProvider = typeof req.body?.preferredProvider === 'string' ? req.body.preferredProvider : undefined;

      let tableText = rawText;
      let mediaPart: { mimeType: string; data: string } | null = null;
      let fetchedFrom = 'Dữ liệu dán trực tiếp';

      if (fileBase64 && fileName) {
        const extracted = await extractUploadedPortfolioContent(fileName, fileMimeType, fileBase64);
        fetchedFrom = extracted.sourceLabel;
        if (extracted.kind === 'media') {
          mediaPart = { mimeType: extracted.mimeType, data: extracted.data };
        } else {
          tableText = rawText ? `${rawText}\n\n${extracted.text}` : extracted.text;
        }
      } else if (!tableText) {
        if (!sheetUrl) {
          res.status(400).json({ error: 'Vui lòng dán link Google Sheet, dán dữ liệu bảng, hoặc thả file (PDF, Excel, Word, CSV).' });
          return;
        }
        const urls = buildGoogleSheetCsvUrls(sheetUrl, sheetName);
        tableText = await fetchSheetText(urls);
        fetchedFrom = sheetName ? `Google Sheet (tab "${sheetName}")` : 'Google Sheet';
      }

      const trimmedTable = tableText.slice(0, 60000);

      const prompt = `Bạn là chuyên gia phân tích dữ liệu chứng khoán Việt Nam. Hãy đọc dữ liệu từ ${fetchedFrom} (có thể là bảng danh mục cổ phiếu đang nắm giữ, sao kê tài khoản chứng khoán PDF/Excel/Word, nhật ký giao dịch, hoặc sổ cổ tức với nhiều kiểu đặt tên cột khác nhau bằng tiếng Việt hoặc tiếng Anh). Chỉ trả về JSON hợp lệ đúng cấu trúc: {"summary": string, "openPositions": [], "tradeLog": [], "dividends": []}.

Nhiệm vụ:
1. Trích xuất chính xác danh sách **Cổ phiếu đang nắm giữ (openPositions)**:
   - \`ticker\`: Mã cổ phiếu viết hoa (VD: HPG, VNM, MBB, FPT, ACB...). Bỏ qua các dòng tổng cộng (Total, Tổng, Sum) hoặc dòng trống.
   - \`broker\`: Sàn/CTCK lưu ký (VD: TCBS, VPS, SSI, VNDirect, MBS...; nếu không có cột sàn thì ghi "TCBS").
   - \`sector\`: Nhóm ngành tiếng Việt phù hợp (VD: "Ngân hàng", "Công nghiệp & VLXD", "Tiêu dùng", "Dầu khí & Phân bón", "Công nghệ & Viễn thông", "Bất động sản", "Chứng khoán", "Thủy sản / Khác"). Nếu tài liệu có cột ngành thì dùng, nếu không thì tự phân loại chuẩn theo mã cổ phiếu VN.
   - \`qty\`: Số lượng cổ phiếu mua gốc hoặc tổng số lượng đang giữ (số nguyên >= 0). Nếu chỉ có 1 cột "Tổng SL / Khối lượng" và không tách cổ tức, đặt hết vào \`qty\` và để \`divQty = 0\`.
   - \`divQty\`: Số lượng cổ phiếu thưởng/cổ tức (nếu tách riêng, mặc định 0).
   - \`avgCost\`: Giá vốn trung bình trên 1 cổ phiếu tính bằng **VNĐ** (VD: 25400, KHÔNG phải 25.4; nếu bảng ghi 25.4 hoặc 25,4 thì đổi thành 25400). Nếu không có giá vốn nhưng có tổng vốn và số lượng thì lấy tổng vốn / số lượng.
   - \`marketPrice\`: Giá thị trường hiện tại trên 1 cổ phiếu tính bằng **VNĐ** (VD: 28000; nếu bảng ghi 28.0 thì đổi thành 28000). Nếu tài liệu không có cột giá thị trường thì lấy bằng \`avgCost\`.
   - \`reason\`: Ghi chú / luận điểm đầu tư nếu có.
   - Nếu tài liệu là nhật ký nhiều lệnh mua/bán của cùng 1 mã mà không có bảng tổng hợp sẵn, hãy tổng hợp gộp thành vị thế đang nắm giữ ròng cho từng mã (chỉ giữ mã có số lượng ròng > 0).

2. Nếu tài liệu có **Nhật ký giao dịch (tradeLog)** rõ ràng (có ngày giao dịch mua/bán), trích xuất tối đa 50 lệnh gần nhất:
   - \`date\`: định dạng DD/MM/YYYY
   - \`broker\`: tên CTCK
   - \`ticker\`: mã CP viết hoa
   - \`qty\`: khối lượng > 0
   - \`buyPrice\`: giá mua (VNĐ)
   - \`sellPrice\`: giá bán (VNĐ, 0 nếu đang giữ)
   - \`netPnl\`: lãi/lỗ ròng (VNĐ, 0 nếu đang giữ)
   - \`status\`: "OPEN", "WIN", hoặc "LOSS"
   - \`note\`: ghi chú

3. Nếu tài liệu có **Lịch sử nhận cổ tức (dividends)** rõ ràng, trích xuất các đợt cổ tức:
   - \`date\`: DD/MM/YYYY hoặc MM/YYYY
   - \`monthNum\`: số tháng 1-12
   - \`ticker\`: mã CP viết hoa
   - \`broker\`: CTCK
   - \`type\`: "Tiền mặt" hoặc "Cổ phiếu"
   - \`rate\`: tỷ lệ (VD: "15%")
   - \`shares\`: số CP chốt quyền
   - \`netCash\`: tiền mặt thực nhận (VNĐ)
   - \`stockReceived\`: số CP nhận thêm
   - \`note\`: ghi chú

4. Viết \`summary\` ngắn gọn (1-2 câu tiếng Việt) mô tả AI đã đọc được gì từ nguồn dữ liệu.
${trimmedTable ? `\nDữ liệu bảng/văn bản đính kèm:\n\`\`\`\n${trimmedTable}\n\`\`\`` : ''}`;

      const contents = mediaPart
        ? [
            { inlineData: { mimeType: mediaPart.mimeType, data: mediaPart.data } },
            { text: prompt },
          ]
        : prompt;

      const clientApiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : undefined;
      const clientThirdPartyKeys = req.body?.thirdPartyKeys && typeof req.body.thirdPartyKeys === 'object' ? req.body.thirdPartyKeys : undefined;
      const modelOverride = typeof req.body?.modelOverride === 'string' ? req.body.modelOverride.trim() : undefined;
      const customBase = typeof req.body?.customBase === 'string' ? req.body.customBase.trim() : undefined;
      const customKey = typeof req.body?.customKey === 'string' ? req.body.customKey.trim() : undefined;

      const aiRes = await generateWithAllProviders(contents, {
        systemInstruction: 'Bạn là bộ trích xuất dữ liệu tài chính chuẩn xác. Luôn chỉ trả về DUY NHẤT một JSON object hợp lệ dùng dấu ngoặc kép chuẩn ("), không markdown, không giải thích thêm.',
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            summary: { type: Type.STRING },
            openPositions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  ticker: { type: Type.STRING },
                  broker: { type: Type.STRING },
                  sector: { type: Type.STRING },
                  qty: { type: Type.NUMBER },
                  divQty: { type: Type.NUMBER },
                  avgCost: { type: Type.NUMBER },
                  marketPrice: { type: Type.NUMBER },
                  reason: { type: Type.STRING },
                },
                required: ['ticker', 'qty', 'avgCost', 'marketPrice'],
              },
            },
            tradeLog: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  date: { type: Type.STRING },
                  broker: { type: Type.STRING },
                  ticker: { type: Type.STRING },
                  qty: { type: Type.NUMBER },
                  buyPrice: { type: Type.NUMBER },
                  sellPrice: { type: Type.NUMBER },
                  netPnl: { type: Type.NUMBER },
                  status: { type: Type.STRING },
                  note: { type: Type.STRING },
                },
              },
            },
            dividends: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  date: { type: Type.STRING },
                  monthNum: { type: Type.NUMBER },
                  ticker: { type: Type.STRING },
                  broker: { type: Type.STRING },
                  type: { type: Type.STRING },
                  rate: { type: Type.STRING },
                  shares: { type: Type.NUMBER },
                  netCash: { type: Type.NUMBER },
                  stockReceived: { type: Type.NUMBER },
                  note: { type: Type.STRING },
                },
              },
            },
          },
          required: ['summary', 'openPositions'],
        },
      }, preferredProvider, clientApiKey, clientThirdPartyKeys, { modelOverride, customBase, customKey });

      const parsed = JSON.parse(stripJsonCodeFences(aiRes.text || '{}')) as {
        summary?: string;
        openPositions?: Array<Record<string, unknown>>;
        tradeLog?: Array<Record<string, unknown>>;
        dividends?: Array<Record<string, unknown>>;
      };

      const cleanPositions = (Array.isArray(parsed.openPositions) ? parsed.openPositions : [])
        .map((p) => {
          const ticker = String(p.ticker || '')
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '');
          const qty = Math.max(0, Math.round(Number(p.qty) || 0));
          const divQty = Math.max(0, Math.round(Number(p.divQty) || 0));
          const avgCost = normalizeVNPrice(p.avgCost);
          const marketPrice = normalizeVNPrice(p.marketPrice) || avgCost;
          return {
            ticker,
            broker: String(p.broker || 'TCBS').trim() || 'TCBS',
            sector: String(p.sector || 'Khác').trim() || 'Khác',
            qty,
            divQty,
            avgCost,
            marketPrice,
            refPrice: marketPrice,
            priceSource: 'AI Google Sheet',
            reason: String(p.reason || '').trim(),
          };
        })
        .filter((p) => p.ticker && p.ticker.length <= 10 && (p.qty > 0 || p.divQty > 0));

      const cleanTrades = (Array.isArray(parsed.tradeLog) ? parsed.tradeLog : [])
        .map((t) => {
          const ticker = String(t.ticker || '')
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '');
          const qty = Math.max(0, Math.round(Number(t.qty) || 0));
          const buyPrice = normalizeVNPrice(t.buyPrice);
          const sellPrice = t.sellPrice ? normalizeVNPrice(t.sellPrice) : 0;
          const netPnl = Math.round(Number(t.netPnl) || 0);
          const rawStatus = String(t.status || '').toUpperCase();
          const status = ['OPEN', 'WIN', 'LOSS'].includes(rawStatus)
            ? rawStatus
            : sellPrice > 0
              ? netPnl >= 0
                ? 'WIN'
                : 'LOSS'
              : 'OPEN';
          return {
            date: String(t.date || '').trim() || new Date().toLocaleDateString('vi-VN'),
            broker: String(t.broker || 'TCBS').trim() || 'TCBS',
            ticker,
            qty,
            buyPrice,
            sellPrice,
            netPnl,
            status,
            note: String(t.note || '').trim(),
          };
        })
        .filter((t) => t.ticker && t.qty > 0);

      const cleanDividends = (Array.isArray(parsed.dividends) ? parsed.dividends : [])
        .map((d) => {
          const ticker = String(d.ticker || '')
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9]/g, '');
          const monthNum = Math.min(12, Math.max(1, Math.round(Number(d.monthNum) || 1)));
          return {
            date: String(d.date || '').trim(),
            monthNum,
            ticker,
            broker: String(d.broker || 'TCBS').trim() || 'TCBS',
            type: String(d.type || '').includes('Cổ phiếu') ? 'Cổ phiếu' : 'Tiền mặt',
            rate: String(d.rate || '').trim(),
            shares: Math.max(0, Math.round(Number(d.shares) || 0)),
            netCash: Math.max(0, Math.round(Number(d.netCash) || 0)),
            stockReceived: Math.max(0, Math.round(Number(d.stockReceived) || 0)),
            note: String(d.note || '').trim(),
          };
        })
        .filter((d) => d.ticker && (d.netCash > 0 || d.stockReceived > 0));

      res.json({
        ok: true,
        engine: aiRes.engine,
        summary: parsed.summary || `Đã đọc ${cleanPositions.length} mã cổ phiếu từ ${fetchedFrom}.`,
        openPositions: cleanPositions,
        tradeLog: cleanTrades,
        dividends: cleanDividends,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      res.status(400).json({ ok: false, error: message });
    }
  });

  // Server-side AI endpoint for Advisor Chat, Diagnostic Report, and Search Grounding (Gemini + 3rd-party fallback)
  app.post('/api/ai/generate', async (req, res) => {
    try {
      const contents = req.body?.contents;
      const systemInstruction = typeof req.body?.systemInstruction === 'string' ? req.body.systemInstruction : undefined;
      const useSearch = Boolean(req.body?.useSearch);
      const responseMimeType = typeof req.body?.responseMimeType === 'string' ? req.body.responseMimeType : undefined;
      const preferredProvider = typeof req.body?.preferredProvider === 'string' ? req.body.preferredProvider : undefined;

      if (!contents) {
        res.status(400).json({ ok: false, error: 'Thiếu nội dung gửi tới AI.' });
        return;
      }

      const config: Record<string, unknown> = {};
      if (systemInstruction) config.systemInstruction = systemInstruction;
      if (useSearch && !responseMimeType) {
        config.tools = [{ googleSearch: {} }];
      }
      if (responseMimeType) {
        config.responseMimeType = responseMimeType;
      }

      const clientApiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : undefined;
      const clientThirdPartyKeys = req.body?.thirdPartyKeys && typeof req.body.thirdPartyKeys === 'object' ? req.body.thirdPartyKeys : undefined;
      const modelOverride = typeof req.body?.modelOverride === 'string' ? req.body.modelOverride.trim() : undefined;
      const customBase = typeof req.body?.customBase === 'string' ? req.body.customBase.trim() : undefined;
      const customKey = typeof req.body?.customKey === 'string' ? req.body.customKey.trim() : undefined;
      const strictProvider = Boolean(req.body?.strictProvider);

      const result = await generateWithAllProviders(
        contents,
        config,
        preferredProvider,
        clientApiKey,
        clientThirdPartyKeys,
        { modelOverride, customBase, customKey, strictProvider }
      );

      res.json({
        ok: true,
        text: result.text,
        sources: result.sources,
        engine: result.engine,
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: formatAiError(err) });
    }
  });

  // Test all server-configured AI providers (Gemini + 3rd-party Secrets) without exposing keys
  app.post('/api/ai/test', async (req, res) => {
    const results: Array<{ id: string; label: string; ok: boolean; latencyMs: number; detail: string }> = [];
    const clientApiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : undefined;
    const clientThirdPartyKeys = req.body?.thirdPartyKeys && typeof req.body.thirdPartyKeys === 'object' ? req.body.thirdPartyKeys : undefined;
    const ai = getGeminiClientOrNull(clientApiKey);
    if (ai && !clientApiKey) {
      const t0 = Date.now();
      let gemOk = false;
      let gemDetail = '';
      for (const model of GEMINI_FALLBACK_MODELS) {
        try {
          await ai.models.generateContent({ model, contents: 'Reply 1 word: OK' });
          gemOk = true;
          gemDetail = `Sẵn sàng (${model})`;
          break;
        } catch (err) {
          gemDetail = err instanceof Error ? err.message : String(err);
        }
      }
      if (!gemOk) {
        const extra = await discoverGeminiFallbackModels();
        for (const m of extra) {
          try {
            await ai.models.generateContent({ model: m, contents: 'Reply 1 word: OK' });
            gemOk = true;
            gemDetail = `Sẵn sàng (${m})`;
            break;
          } catch (err) {
            gemDetail = err instanceof Error ? err.message : String(err);
          }
        }
      }
      results.push({
        id: 'gemini',
        label: 'Gemini (Mặc định)',
        ok: gemOk,
        latencyMs: Date.now() - t0,
        detail: gemOk ? gemDetail : gemDetail.slice(0, 140),
      });
    }

    const thirdParty = getConfiguredThirdPartyProviders(clientThirdPartyKeys);
    for (const p of thirdParty) {
      const t0 = Date.now();
      try {
        const resProbe = await callThirdPartyWithAutoModel(
          p,
          [{ role: 'user', text: 'Reply 1 word: OK' }],
          undefined,
          false
        );
        results.push({
          id: p.id,
          label: resProbe.label,
          ok: Boolean(resProbe.text),
          latencyMs: Date.now() - t0,
          detail: `Tự nhận model: ${resProbe.model}`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        results.push({
          id: p.id,
          label: p.label,
          ok: false,
          latencyMs: Date.now() - t0,
          detail: msg.slice(0, 140),
        });
      }
    }

    res.json({ ok: true, results });
  });

  // Proxy to discover / list available models without browser CORS issues
  app.post('/api/ai/models', async (req, res) => {
    try {
      const providerId = String(req.body?.providerId || '').toLowerCase().trim();
      const apiKey = String(req.body?.apiKey || '').trim();
      const customBase = String(req.body?.baseUrl || '').trim();

      if (providerId === 'gemini') {
        const key = apiKey || process.env.GEMINI_API_KEY || '';
        if (!key) return res.status(400).json({ ok: false, error: 'Thiếu Gemini API key' });
        const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`, {
          signal: AbortSignal.timeout(8000),
        });
        const j = (await resp.json().catch(() => ({}))) as {
          models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
          error?: { message?: string };
        };
        if (!resp.ok) return res.status(resp.status).json({ ok: false, error: j.error?.message || 'Lỗi Gemini' });
        const models = (j.models || [])
          .filter((m) => /gemini/.test(m.name || '') && (m.supportedGenerationMethods || []).includes('generateContent'))
          .map((m) => (m.name || '').replace('models/', ''))
          .sort()
          .reverse();
        return res.json({ ok: true, models });
      }

      if (providerId === 'anthropic') {
        const key = apiKey || process.env.ANTHROPIC_API_KEY || '';
        if (!key) return res.status(400).json({ ok: false, error: 'Thiếu Anthropic API key' });
        const resp = await fetch('https://api.anthropic.com/v1/models?limit=100', {
          headers: {
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
          },
          signal: AbortSignal.timeout(8000),
        });
        const j = (await resp.json().catch(() => ({}))) as {
          data?: Array<{ id?: string }>;
          error?: { message?: string };
        };
        if (!resp.ok) return res.status(resp.status).json({ ok: false, error: j.error?.message || 'Lỗi Anthropic' });
        const models = (j.data || []).map((m) => m.id).filter(Boolean);
        return res.json({ ok: true, models });
      }

      const defaultBases: Record<string, string> = {
        deepseek: 'https://api.deepseek.com/v1',
        groq: 'https://api.groq.com/openai/v1',
        cerebras: 'https://api.cerebras.ai/v1',
        openrouter: 'https://openrouter.ai/api/v1',
        mistral: 'https://api.mistral.ai/v1',
        openai: 'https://api.openai.com/v1',
        nvidia: 'https://integrate.api.nvidia.com/v1',
        xai: 'https://api.x.ai/v1',
        together: 'https://api.together.xyz/v1',
      };

      const envKeys: Record<string, string | undefined> = {
        deepseek: process.env.DEEPSEEK_API_KEY,
        groq: process.env.GROQ_API_KEY,
        cerebras: process.env.CEREBRAS_API_KEY,
        openrouter: process.env.OPENROUTER_API_KEY,
        mistral: process.env.MISTRAL_API_KEY,
        openai: process.env.OPENAI_API_KEY,
        nvidia: process.env.NVIDIA_API_KEY,
        xai: process.env.XAI_API_KEY,
        together: process.env.TOGETHER_API_KEY,
      };

      const key = apiKey || envKeys[providerId] || '';
      if (!key) return res.status(400).json({ ok: false, error: `Thiếu API key cho ${providerId}` });

      const base = (customBase || defaultBases[providerId] || '').replace(/\/$/, '');
      if (!base) return res.status(400).json({ ok: false, error: 'Thiếu base URL' });

      const resp = await fetch(base + '/models', {
        headers: {
          Authorization: `Bearer ${key}`,
        },
        signal: AbortSignal.timeout(7000),
      });
      const j = (await resp.json().catch(() => ({}))) as {
        data?: Array<{ id?: string; name?: string }>;
        models?: Array<{ id?: string; name?: string }>;
        error?: { message?: string };
      };
      if (!resp.ok) return res.status(resp.status).json({ ok: false, error: j.error?.message || 'HTTP ' + resp.status });
      const raw = (j.data || j.models || []).map((m) => m.id || m.name).filter(Boolean);
      return res.json({ ok: true, models: raw });
    } catch (err: unknown) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  if (isProd) {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  } else {
    process.env.DISABLE_HMR = 'true';
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: { server: httpServer },
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    const providers = getConfiguredProviderNames();
    console.log(`DEVIC Wealth server listening on http://localhost:${PORT} | AI engines: ${providers.join(', ') || 'None'}`);
  });
}

void startServer();
