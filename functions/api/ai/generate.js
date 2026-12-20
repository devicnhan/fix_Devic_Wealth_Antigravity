export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization'
    }
  });
}

export async function onRequestPost(context) {
  try {
    const body = await context.request.json().catch(() => ({}));
    const env = context.env || {};
    const contents = body?.contents;
    const systemInstruction = body?.systemInstruction;
    const useSearch = Boolean(body?.useSearch);
    const clientApiKey = body?.apiKey || env.GEMINI_API_KEY || '';
    const preferredProvider = String(body?.preferredProvider || 'auto').trim().toLowerCase();
    const thirdPartyKeys = body?.thirdPartyKeys || {};
    const modelOverride = typeof body?.modelOverride === 'string' ? body.modelOverride.trim() : '';
    const customBase = typeof body?.customBase === 'string' ? body.customBase.trim() : '';
    const customKey = typeof body?.customKey === 'string' ? body.customKey.trim() : '';

    if (!contents) {
      return new Response(JSON.stringify({ ok: false, error: 'Thiếu nội dung gửi tới AI.' }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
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

    const ENV_KEYS = {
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

    // Helper: Call OpenAI-compatible provider
    async function callOpenAiCompat(baseUrl, apiKey, model, label) {
      const cleanBase = baseUrl.replace(/\/+$/, '');
      const endpoint = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 45000);
      try {
        const resp = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
            'HTTP-Referer': 'https://devic.wealth',
            'X-Title': 'DEVIC Wealth AI'
          },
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

    // Helper: Call Anthropic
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

    // Helper: Call Gemini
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

    // 1. SPECIFIC PROVIDER REQUESTED
    if (preferredProvider && preferredProvider !== 'auto') {
      if (preferredProvider === 'gemini') {
        const key = clientApiKey || env.GEMINI_API_KEY;
        if (!key) {
          return new Response(JSON.stringify({ ok: false, error: 'Chưa có Gemini API key' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        }
        const model = modelOverride || 'gemini-2.5-flash-lite';
        const res = await callGemini(key, model);
        return new Response(JSON.stringify(res), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      if (preferredProvider === 'anthropic') {
        const key = customKey || thirdPartyKeys.anthropic || env.ANTHROPIC_API_KEY;
        if (!key) {
          return new Response(JSON.stringify({ ok: false, error: 'Chưa có Claude (Anthropic) API key' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
        }
        const model = modelOverride || 'claude-3-5-sonnet-20241022';
        const res = await callAnthropic(key, model, 'Anthropic');
        return new Response(JSON.stringify(res), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }

      // OpenAI-compatible / NVIDIA / Mistral / DeepSeek / Groq / OpenRouter / xAI / Together / Custom
      const base = (customBase || DEFAULT_BASES[preferredProvider] || '').replace(/\/+$/, '');
      const key = customKey || thirdPartyKeys[preferredProvider] || ENV_KEYS[preferredProvider];
      const label = PROVIDER_NAMES[preferredProvider] || preferredProvider.toUpperCase();
      const model = modelOverride || DEFAULT_MODELS[preferredProvider] || 'gpt-4o-mini';

      if (!key) {
        return new Response(JSON.stringify({ ok: false, error: `Chưa có API key cho ${label}` }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }
      if (!base) {
        return new Response(JSON.stringify({ ok: false, error: `Chưa cấu hình Base URL cho ${label}` }), { status: 400, headers: { 'Content-Type': 'application/json' } });
      }

      const res = await callOpenAiCompat(base, key, model, label);
      return new Response(JSON.stringify(res), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    // 2. AUTO MODE: Fallback chain (Gemini -> third-party providers)
    let lastError = null;

    if (clientApiKey) {
      try {
        const res = await callGemini(clientApiKey, modelOverride || 'gemini-2.5-flash-lite');
        return new Response(JSON.stringify(res), { status: 200, headers: { 'Content-Type': 'application/json' } });
      } catch (gemErr) {
        lastError = gemErr;
      }
    }

    // Build list of available third-party providers
    const providersToTry = [];
    const knownIds = ['openrouter', 'deepseek', 'groq', 'cerebras', 'mistral', 'nvidia', 'xai', 'together', 'openai'];
    for (const id of knownIds) {
      const k = thirdPartyKeys[id] || ENV_KEYS[id];
      if (k) {
        providersToTry.push({
          id,
          label: PROVIDER_NAMES[id] || id,
          base: DEFAULT_BASES[id],
          key: k,
          model: (id === preferredProvider && modelOverride) ? modelOverride : DEFAULT_MODELS[id]
        });
      }
    }

    // Custom providers
    ['custom', 'custom2', 'custom3'].forEach(id => {
      const k = thirdPartyKeys[id] || (id === 'custom' ? env.CUSTOM_AI_API_KEY : '');
      const b = (body?.[`${id}Base`] || (id === 'custom' ? env.CUSTOM_AI_BASE_URL : ''));
      if (k && b) {
        providersToTry.push({
          id,
          label: `Custom (${id})`,
          base: b,
          key: k,
          model: 'gpt-4o-mini'
        });
      }
    });

    for (const p of providersToTry) {
      try {
        const res = await callOpenAiCompat(p.base, p.key, p.model, p.label);
        return new Response(JSON.stringify(res), { status: 200, headers: { 'Content-Type': 'application/json' } });
      } catch (pErr) {
        lastError = pErr;
      }
    }

    const anthropicKey = thirdPartyKeys.anthropic || env.ANTHROPIC_API_KEY;
    if (anthropicKey) {
      try {
        const res = await callAnthropic(anthropicKey, 'claude-3-5-sonnet-20241022', 'Claude');
        return new Response(JSON.stringify(res), { status: 200, headers: { 'Content-Type': 'application/json' } });
      } catch (aErr) {
        lastError = aErr;
      }
    }

    if (!clientApiKey && providersToTry.length === 0 && !anthropicKey) {
      return new Response(JSON.stringify({
        ok: false,
        error: 'Chưa có API key nào được cấu hình. Vui lòng nhập Gemini API Key hoặc API bên thứ 3 trong Cài đặt AI.'
      }), {
        status: 400,
        headers: { 'Content-Type': 'application/json' }
      });
    }

    return new Response(JSON.stringify({
      ok: false,
      error: lastError ? (lastError.message || String(lastError)) : 'Không thể kết nối đến các AI đã cấu hình.'
    }), {
      status: 502,
      headers: { 'Content-Type': 'application/json' }
    });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err.message || String(err) }), {
      status: 500,
      headers: { 'Content-Type': 'application/json' }
    });
  }
}
