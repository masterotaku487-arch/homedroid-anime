// CORS is intentionally open at the owner's request. This endpoint returns private MyLiso
// credentials; CORS is not authentication and this endpoint should not be treated as secret.
const MAX_PARTS = 60
const MAX_CHUNK_CHARS = 4000
const MAX_BUNDLE_BYTES = 180_000

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '300',
    'Cache-Control': 'no-store, private',
    'Pragma': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  }
}

function json(value, status, headers) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' },
  })
}

function directCredentials(env) {
  const host = String(env.apiHost || '').trim()
  const key = String(env.apiAesKeyBase64 || '').trim()
  const pfx = String(env.clientPfxBase64 || '').trim()
  const passphrase = env.clientPfxPassphrase
  const proxy = String(env.streamProxyBase || 'https://stream-cdn.masterotaku487.workers.dev').trim()
  if (!host || !key || !pfx || typeof passphrase !== 'string' || proxy !== 'https://stream-cdn.masterotaku487.workers.dev') return null
  if (!/^(?=.{1,253}$)[a-zA-Z0-9.-]+$/.test(host)) return null
  return { apiHost: host, apiAesKeyBase64: key, clientPfxBase64: pfx, clientPfxPassphrase: passphrase, streamProxyBase: proxy }
}

function bundledCredentials(env) {
  const partCount = Number(env.MYLISO_BUNDLE_PART_COUNT)
  if (!Number.isInteger(partCount) || partCount < 1 || partCount > MAX_PARTS) return null
  let encoded = ''
  for (let index = 0; index < partCount; index += 1) {
    const key = 'MYLISO_BUNDLE_B64_' + String(index).padStart(2, '0')
    const part = env[key]
    if (typeof part !== 'string' || !part || part.length > MAX_CHUNK_CHARS) return null
    encoded += part
  }
  try {
    const binary = atob(encoded)
    if (binary.length > MAX_BUNDLE_BYTES) return null
    const bytes = Uint8Array.from(binary, character => character.charCodeAt(0))
    const bundle = JSON.parse(new TextDecoder().decode(bytes))
    if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle)) return null
    const host = String(bundle.apiHost || '').trim()
    const key = String(bundle.apiAesKeyBase64 || '').trim()
    const pfx = String(bundle.clientPfxBase64 || '').trim()
    const passphrase = bundle.clientPfxPassphrase
    const proxy = bundle.streamProxyBase || 'https://stream-cdn.masterotaku487.workers.dev'
    if (!/^(?=.{1,253}$)[a-zA-Z0-9.-]+$/.test(host) || !key || !pfx || typeof passphrase !== 'string') return null
    if (proxy !== 'https://stream-cdn.masterotaku487.workers.dev') return null
    return { apiHost: host, apiAesKeyBase64: key, clientPfxBase64: pfx, clientPfxPassphrase: passphrase, streamProxyBase: proxy }
  } catch {
    return null
  }
}

function getCredentials(env) {
  return directCredentials(env) || bundledCredentials(env)
}

export default {
  async fetch(request, env) {
    const headers = corsHeaders()
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })

    const url = new URL(request.url)
    if (url.pathname !== '/credentials') return json({ error: 'Rota não encontrada.' }, 404, headers)
    if (request.method !== 'POST') return json({ error: 'Método não permitido.' }, 405, headers)

    const bundle = getCredentials(env)
    if (!bundle) return json({ error: 'Configuração do Worker ausente ou inválida.' }, 503, headers)
    return json(bundle, 200, headers)
  },
}
