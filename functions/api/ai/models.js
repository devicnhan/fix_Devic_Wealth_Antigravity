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
    const providerId = String(body?.providerId || '').toLowerCase().trim();
    const apiKey = String(body?.apiKey || '').trim();
    const customBase = String(body?.baseUrl || '').trim();

    if (providerId === 'gemini') {
      const key = apiKey || env.GEMINI_API_KEY || '';
      if (!key) return new Response(JSON.stringify({ ok: false, error: 'Thiếu Gemini API key' }), { status: 400 });
      const resp = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&key=${encodeURIComponent(key)}`, {
        signal: AbortSignal.timeout(8000)
      });
      const j = await resp.json().catch(() => ({}));
      if (!resp.ok) return new Response(JSON.stringify({ ok: false, error: j.error?.message || 'Lỗi Gemini' }), { status: resp.status });
      const models = (j.models || [])
        .filter(m => /gemini/.test(m.name || '') && (m.supportedGenerationMethods || []).includes('generateContent'))
        .map(m => (m.name || '').replace('models/', ''))
        .sort()
        .reverse();
      return new Response(JSON.stringify({ ok: true, models }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    if (providerId === 'anthropic') {
      const key = apiKey || env.ANTHROPIC_API_KEY || '';
      if (!key) return new Response(JSON.stringify({ ok: false, error: 'Thiếu Anthropic API key' }), { status: 400 });
      const resp = await fetch('https://api.anthropic.com/v1/models?limit=100', {
        headers: {
          'x-api-key': key,
          'anthropic-version': '2023-06-01'
        },
        signal: AbortSignal.timeout(8000)
      });
      const j = await resp.json().catch(() => ({}));
      if (!resp.ok) return new Response(JSON.stringify({ ok: false, error: j.error?.message || 'Lỗi Anthropic' }), { status: resp.status });
      const models = (j.data || []).map(m => m.id).filter(Boolean);
      return new Response(JSON.stringify({ ok: true, models }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }

    const defaultBases = {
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

    const envKeys = {
      deepseek: env.DEEPSEEK_API_KEY,
      groq: env.GROQ_API_KEY,
      cerebras: env.CEREBRAS_API_KEY,
      openrouter: env.OPENROUTER_API_KEY,
      mistral: env.MISTRAL_API_KEY,
      openai: env.OPENAI_API_KEY,
      nvidia: env.NVIDIA_API_KEY,
      xai: env.XAI_API_KEY,
      together: env.TOGETHER_API_KEY
    };

    const key = apiKey || envKeys[providerId] || '';
    if (!key) return new Response(JSON.stringify({ ok: false, error: `Thiếu API key cho ${providerId}` }), { status: 400 });

    const base = (customBase || defaultBases[providerId] || '').replace(/\/$/, '');
    if (!base) return new Response(JSON.stringify({ ok: false, error: 'Thiếu base URL' }), { status: 400 });

    const resp = await fetch(base + '/models', {
      headers: {
        Authorization: `Bearer ${key}`,
        'HTTP-Referer': 'https://devic.wealth',
        'X-Title': 'DEVIC Wealth AI',
        'User-Agent': 'DEVIC-Wealth/1.0'
      },
      signal: AbortSignal.timeout(7000)
    });
    const j = await resp.json().catch(() => ({}));
    if (!resp.ok) return new Response(JSON.stringify({ ok: false, error: j.error?.message || 'HTTP ' + resp.status }), { status: resp.status });
    const raw = (j.data || j.models || []).map(m => m.id || m.name).filter(Boolean);
    return new Response(JSON.stringify({ ok: true, models: raw }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  } catch (err) {
    return new Response(JSON.stringify({ ok: false, error: err.message || String(err) }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}
