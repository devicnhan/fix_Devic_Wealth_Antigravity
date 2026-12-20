const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization'
};

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...CORS_HEADERS
    }
  });
}

const DEFAULT_BASES = {
  deepseek: 'https://api.deepseek.com/v1',
  groq: 'https://api.groq.com/openai/v1',
  cerebras: 'https://api.cerebras.ai/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  mistral: 'https://api.mistral.ai/v1',
  openai: 'https://api.openai.com/v1',
  nvidia: 'https://integrate.api.nvidia.com/v1',
  xai: 'https://api.x.ai/v1',
  together: 'https://api.together.xyz/v1'
};

const DEFAULT_MODELS = {
  deepseek: 'deepseek-chat',
  groq: 'llama-3.1-8b-instant',
  cerebras: 'llama3.1-8b',
  openrouter: 'openrouter/free',
  mistral: 'mistral-small-latest',
  openai: 'gpt-4o-mini',
  nvidia: 'meta/llama-3.3-70b-instruct',
  xai: 'grok-3-mini-fast',
  together: 'meta-llama/Llama-3.3-70B-Instruct-Turbo'
};

const PROVIDER_NAMES = {
  deepseek: 'DeepSeek',
  groq: 'Groq',
  cerebras: 'Cerebras',
  openrouter: 'OpenRouter',
  mistral: 'Mistral',
  openai: 'OpenAI',
  nvidia: 'NVIDIA NIM',
  xai: 'Grok (xAI)',
  together: 'Together AI',
  anthropic: 'Claude (Anthropic)',
  nas_freellmapi: 'NAS Synology (FreeLLMAPI)'
};

function getEnvKeys(env) {
  return {
    deepseek: env.DEEPSEEK_API_KEY,
    groq: env.GROQ_API_KEY,
    cerebras: env.CEREBRAS_API_KEY,
    openrouter: env.OPENROUTER_API_KEY,
    mistral: env.MISTRAL_API_KEY,
    openai: env.OPENAI_API_KEY,
    nvidia: env.NVIDIA_API_KEY,
    xai: env.XAI_API_KEY,
    together: env.TOGETHER_API_KEY,
    anthropic: env.ANTHROPIC_API_KEY
  };
}

async function handleAiGenerate(request, env) {
  const body = await request.json().catch(() => ({}));
  const contents = body?.contents;
  const systemInstruction = body?.systemInstruction;
  const useSearch = Boolean(body?.useSearch);
  const clientApiKey = body?.apiKey || env.GEMINI_API_KEY || '';
  const preferredProvider = String(body?.preferredProvider || 'auto').trim().toLowerCase();
  const thirdPartyKeys = body?.thirdPartyKeys || {};
  const modelOverride = typeof body?.modelOverride === 'string' ? body.modelOverride.trim() : '';
  const customBase = typeof body?.customBase === 'string' ? body.customBase.trim() : '';
  const customKey = typeof body?.customKey === 'string' ? body.customKey.trim() : '';
  const envKeys = getEnvKeys(env);

  if (!contents) {
    return jsonResponse({ ok: false, error: 'Thiếu nội dung gửi tới AI.' }, 400);
  }

  const messages = [];
  if (typeof contents === 'string') {
    messages.push({ role: 'user', content: contents });
  } else if (Array.isArray(contents)) {
    for (const item of contents) {
      if (typeof item === 'string') {
        messages.push({ role: 'user', content: item });
      } else if (item && typeof item === 'object') {
        const role = item.role === 'model' || item.role === 'assistant' ? 'assistant' : 'user';
        const txt = Array.isArray(item.parts)
          ? item.parts.map(p => p.text || '').filter(Boolean).join('\n')
          : (item.text || item.content || '');
        messages.push({ role, content: txt });
      }
    }
  }

  async function callOpenAiCompat(baseUrl, apiKey, model, label, providerId) {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
    const headers = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    };
    if (providerId === 'openrouter' || cleanBase.includes('openrouter.ai')) {
      headers['HTTP-Referer'] = 'https://devic.wealth';
      headers['X-Title'] = 'DEVIC Wealth AI';
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const resp = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model,
          messages: [
            ...(systemInstruction ? [{ role: 'system', content: systemInstruction }] : []),
            ...messages
          ]
        }),
        signal: controller.signal
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const errMsg = data.error?.message || data.message || `HTTP ${resp.status}`;
        throw new Error(`${label}: ${errMsg}`);
      }
      const text = data.choices?.[0]?.message?.content || '';
      if (!text) throw new Error(`${label}: phản hồi rỗng`);
      return { ok: true, text, sources: [], engine: `${label} (${model})` };
    } finally {
      clearTimeout(timer);
    }
  }

  async function callAnthropic(apiKey, model, label) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45000);
    try {
      const resp = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01'
        },
        body: JSON.stringify({
          model: model || 'claude-3-5-sonnet-20241022',
          max_tokens: 4096,
          ...(systemInstruction ? { system: systemInstruction } : {}),
          messages: messages.map(m => ({ role: m.role, content: m.content }))
        }),
        signal: controller.signal
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const errMsg = data.error?.message || `HTTP ${resp.status}`;
        throw new Error(`${label}: ${errMsg}`);
      }
      const text = (data.content || []).filter(c => c.type === 'text').map(c => c.text).join('\n').trim();
      if (!text) throw new Error(`${label}: phản hồi rỗng`);
      return { ok: true, text, sources: [], engine: `${label} (${model})` };
    } finally {
      clearTimeout(timer);
    }
  }

  async function callGemini(apiKey, model = 'gemini-2.5-flash-lite') {
    const geminiBody = {};
    if (systemInstruction) {
      geminiBody.systemInstruction = { parts: [{ text: systemInstruction }] };
    }
    geminiBody.contents = messages.map(m => ({
      role: m.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: m.content }]
    }));
    if (useSearch) {
      geminiBody.tools = [{ googleSearch: {} }];
    }
    if (body?.responseMimeType) {
      geminiBody.generationConfig = { responseMimeType: String(body.responseMimeType) };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35000);
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(geminiBody),
        signal: controller.signal
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(`Gemini: ${data.error?.message || 'HTTP ' + resp.status}`);
      }
      const candidate = data.candidates?.[0];
      const text = (candidate?.content?.parts || []).map(p => p.text || '').filter(Boolean).join('\n');
      if (!text) throw new Error('Gemini: phản hồi rỗng');
      const chunks = candidate?.groundingMetadata?.groundingChunks || [];
      const sources = chunks.map(c => ({ uri: c?.web?.uri || '', title: c?.web?.title || '' })).filter(s => s.uri && s.title);
      return { ok: true, text, sources, engine: `Gemini Cloudflare (${model})` };
    } finally {
      clearTimeout(timer);
    }
  }

  if (preferredProvider && preferredProvider !== 'auto') {
    if (preferredProvider === 'gemini') {
      const key = clientApiKey || env.GEMINI_API_KEY;
      if (!key) return jsonResponse({ ok: false, error: 'Chưa có Gemini API key' }, 400);
      return jsonResponse(await callGemini(key, modelOverride || 'gemini-2.5-flash-lite'));
    }

    if (preferredProvider === 'anthropic') {
      const key = customKey || thirdPartyKeys.anthropic || env.ANTHROPIC_API_KEY;
      if (!key) return jsonResponse({ ok: false, error: 'Chưa có Claude (Anthropic) API key' }, 400);
      return jsonResponse(await callAnthropic(key, modelOverride || 'claude-3-5-sonnet-20241022', 'Anthropic'));
    }

    const base = (customBase || DEFAULT_BASES[preferredProvider] || '').replace(/\/+$/, '');
    const key = customKey || thirdPartyKeys[preferredProvider] || envKeys[preferredProvider];
    const label = PROVIDER_NAMES[preferredProvider] || preferredProvider.toUpperCase();
    const model = modelOverride || DEFAULT_MODELS[preferredProvider] || 'gpt-4o-mini';

    if (!key) return jsonResponse({ ok: false, error: `Chưa có API key cho ${label}` }, 400);
    if (!base) return jsonResponse({ ok: false, error: `Chưa cấu hình Base URL cho ${label}` }, 400);

    return jsonResponse(await callOpenAiCompat(base, key, model, label, preferredProvider));
  }

  let lastError = null;
  if (clientApiKey) {
    try {
      return jsonResponse(await callGemini(clientApiKey, modelOverride || 'gemini-2.5-flash-lite'));
    } catch (gemErr) {
      lastError = gemErr;
    }
  }

  const providersToTry = [];
  const knownIds = ['openrouter', 'deepseek', 'groq', 'cerebras', 'mistral', 'nvidia', 'xai', 'together', 'openai'];
  for (const id of knownIds) {
    const k = thirdPartyKeys[id] || envKeys[id];
    if (k) {
      providersToTry.push({
        id,
        label: PROVIDER_NAMES[id] || id,
        base: DEFAULT_BASES[id],
        key: k,
        model: DEFAULT_MODELS[id]
      });
    }
  }

  ['custom', 'custom2', 'custom3'].forEach(id => {
    const k = thirdPartyKeys[id] || (id === 'custom' ? env.CUSTOM_AI_API_KEY : '');
    const b = body?.[`${id}Base`] || (id === 'custom' ? env.CUSTOM_AI_BASE_URL : '');
    if (k && b) {
      providersToTry.push({ id, label: `Custom (${id})`, base: b, key: k, model: 'gpt-4o-mini' });
    }
  });

  for (const p of providersToTry) {
    try {
      return jsonResponse(await callOpenAiCompat(p.base, p.key, p.model, p.label, p.id));
    } catch (pErr) {
      lastError = pErr;
    }
  }

  const anthropicKey = thirdPartyKeys.anthropic || env.ANTHROPIC_API_KEY;
  if (anthropicKey) {
    try {
      return jsonResponse(await callAnthropic(anthropicKey, 'claude-3-5-sonnet-20241022', 'Claude'));
    } catch (aErr) {
      lastError = aErr;
    }
  }

  if (!clientApiKey && providersToTry.length === 0 && !anthropicKey) {
    return jsonResponse({
      ok: false,
      error: 'Chưa có API key nào được cấu hình. Vui lòng nhập Gemini API Key hoặc API bên thứ 3 trong Cài đặt AI.'
    }, 400);
  }

  return jsonResponse({
    ok: false,
    error: lastError ? (lastError.message || String(lastError)) : 'Không thể kết nối đến các AI đã cấu hình.'
  }, 502);
}

async function handleAiModels(request, env) {
  const body = await request.json().catch(() => ({}));
  const providerId = String(body?.providerId || '').toLowerCase().trim();
  const apiKey = String(body?.apiKey || '').trim();
  const customBase = String(body?.baseUrl || '').trim();
  const envKeys = getEnvKeys(env);

  if (providerId === 'gemini') {
    const key = apiKey || env.GEMINI_API_KEY || '';
    if (!key) return jsonResponse({ ok: false, error: 'Thiếu Gemini API key' }, 400);
    const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`, {
      signal: AbortSignal.timeout(8000)
    });
    const j = await resp.json().catch(() => ({}));
    if (!resp.ok) return jsonResponse({ ok: false, error: j.error?.message || 'Lỗi Gemini' }, resp.status);
    const models = (j.models || [])
      .filter(m => /gemini/.test(m.name || '') && (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => (m.name || '').replace('models/', ''))
      .sort()
      .reverse();
    return jsonResponse({ ok: true, models });
  }

  if (providerId === 'anthropic') {
    const key = apiKey || env.ANTHROPIC_API_KEY || '';
    if (!key) return jsonResponse({ ok: false, error: 'Thiếu Anthropic API key' }, 400);
    const resp = await fetch('https://api.anthropic.com/v1/models?limit=100', {
      headers: {
        'x-api-key': key,
        'anthropic-version': '2023-06-01'
      },
      signal: AbortSignal.timeout(8000)
    });
    const j = await resp.json().catch(() => ({}));
    if (!resp.ok) return jsonResponse({ ok: false, error: j.error?.message || 'Lỗi Anthropic' }, resp.status);
    const models = (j.data || []).map(m => m.id).filter(Boolean);
    return jsonResponse({ ok: true, models });
  }

  const key = apiKey || envKeys[providerId] || '';
  if (!key) return jsonResponse({ ok: false, error: `Thiếu API key cho ${providerId}` }, 400);

  const base = (customBase || DEFAULT_BASES[providerId] || '').replace(/\/$/, '');
  if (!base) return jsonResponse({ ok: false, error: 'Thiếu base URL' }, 400);

  const headers = { Authorization: `Bearer ${key}` };
  if (providerId === 'openrouter' || base.includes('openrouter.ai')) {
    headers['HTTP-Referer'] = 'https://devic.wealth';
    headers['X-Title'] = 'DEVIC Wealth AI';
  }
  const resp = await fetch(base + '/models', { headers, signal: AbortSignal.timeout(7000) });
  const j = await resp.json().catch(() => ({}));
  if (!resp.ok) return jsonResponse({ ok: false, error: j.error?.message || 'HTTP ' + resp.status }, resp.status);
  const raw = (j.data || j.models || []).map(m => m.id || m.name).filter(Boolean);
  return jsonResponse({ ok: true, models: raw });
}

async function handleStockPrices(urlObj) {
  const rawTickers = urlObj.searchParams.get('tickers') || '';
  const tickers = rawTickers.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
  const prices = {};
  if (tickers.length) {
    try {
      const r = await fetch(`https://bgapidatafeed.vps.com.vn/getliststockdata/${tickers.join(',')}`);
      if (r.ok) {
        const list = await r.json();
        if (Array.isArray(list)) {
          for (const item of list) {
            const sym = String(item?.sym || '').toUpperCase();
            const p = item?.lastPrice || item?.r;
            if (sym && p) prices[sym] = { price: p < 1000 ? p * 1000 : p, source: 'VPS' };
          }
        }
      }
    } catch {}
  }
  return jsonResponse({ ok: true, prices });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/')) {
      if (request.method === 'OPTIONS') {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }
      try {
        if (url.pathname === '/api/ai/generate' && request.method === 'POST') {
          return await handleAiGenerate(request, env || {});
        }
        if (url.pathname === '/api/ai/models' && request.method === 'POST') {
          return await handleAiModels(request, env || {});
        }
        if (url.pathname === '/api/stocks/prices' && request.method === 'GET') {
          return await handleStockPrices(url);
        }
        return jsonResponse({ ok: false, error: 'Endpoint không tồn tại' }, 404);
      } catch (err) {
        return jsonResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }, 500);
      }
    }

    if (env && env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response('Not found', { status: 404 });
  }
};
