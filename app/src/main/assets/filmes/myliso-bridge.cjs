#!/usr/bin/env node
'use strict'

// Ponte LAN para o canal Roku. O PFX/AES ficam no telefone; nunca no Roku.
// Mantém o accessToken apenas em memória, não baixa nem registra os links HLS.
// Use somente em uma rede local confiável; não exponha esta porta à Internet.

const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const tls = require('node:tls')
const https = require('node:https')
const http = require('node:http')
const readline = require('node:readline/promises')
const { execFileSync, spawn } = require('node:child_process')
const MovieCore = require('./movie-core.js')

const PACKAGE_NAME = 'com.mylisoflixappv3'
const API_AES_KEY = Buffer.from('pEEH6rDhqVTy6Og/XOAbD/417Kv8fNXSF5vamMvH7Wc=', 'base64')
const API_HOST = process.env.MYLISO_HOST || 'x729.l65ad0ku.com'
const API_ASSET = process.env.MYLISO_ASSET || 'x729.bin'
const API_SEED = process.env.MYLISO_KDF_SEED || '027qev4b3jb47l'
const PFX_PASSWORD_SEED = process.env.MYLISO_PFX_SEED || 'osxd179n2ro56w'
const KDF_SUFFIX_1 = 'VOfjqOOT4Zi2U6v'
const KDF_SUFFIX_2 = '_s04hrjs05EvMggV_'
const PFX_SUFFIX_1 = 'Tf5xvwY1H8mG1EE'
const PFX_SUFFIX_2 = '_xhkhQ8gyf4m4Rfg_'
const API_TIMEOUT_MS = Number(process.env.MYLISO_API_TIMEOUT_MS || 90000)
const PORT = Math.max(1024, Math.min(65535, Number(process.env.MYLISO_BRIDGE_PORT || 8787)))
const MAX_BODY = 64 * 1024
const DOWNLOAD_DIR = process.env.MYLISO_DOWNLOAD_DIR || path.join(os.homedir(), 'storage', 'downloads', 'MyLiso')
const relayJobs = new Map()
// Extraído do APK autorizado e embutido neste arquivo; não é gravado em disco.
const EMBEDDED_API_ASSET = Buffer.from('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', 'base64')

function unzip(args, options = {}) {
  return execFileSync('unzip', args, { maxBuffer: 512 * 1024 * 1024, ...options })
}

function readAsset() {
  return Buffer.from(EMBEDDED_API_ASSET)
}

function makeIdentity(inputPath) {
  const encryptedPfx = readAsset(inputPath)
  const packageBytes = Buffer.from(PACKAGE_NAME, 'utf8')
  const kdfPassword = `${API_SEED}${KDF_SUFFIX_1}${KDF_SUFFIX_2}${PACKAGE_NAME}`
  const aesKey = crypto.pbkdf2Sync(kdfPassword, packageBytes, 100000, 32, 'sha256')
  const iv = crypto.createHash('sha256').update(packageBytes).digest().subarray(0, 16)
  const decipher = crypto.createDecipheriv('aes-256-cbc', aesKey, iv)
  const pfx = Buffer.concat([decipher.update(encryptedPfx), decipher.final()])
  const passphrase = `${PFX_PASSWORD_SEED}${PFX_SUFFIX_1}${PFX_SUFFIX_2}${PACKAGE_NAME}`
  tls.createSecureContext({ pfx, passphrase })
  return { pfx, passphrase }
}

function encryptEnvelope(value) {
  const iv = crypto.randomBytes(16)
  const cipher = crypto.createCipheriv('aes-256-cbc', API_AES_KEY, iv)
  const clear = Buffer.from(JSON.stringify(value ?? {}), 'utf8')
  const ciphertext = Buffer.concat([cipher.update(clear), cipher.final()])
  return JSON.stringify({ payload: ciphertext.toString('base64'), iv: iv.toString('base64') })
}

function decodeEnvelope(text) {
  let outer
  try { outer = JSON.parse(text) } catch { return text }
  if (!outer || typeof outer !== 'object' || typeof outer.payload !== 'string' || typeof outer.iv !== 'string') return outer
  let ciphertext = Buffer.from(outer.payload, 'base64')
  if (typeof outer.tag === 'string' && outer.tag) ciphertext = Buffer.concat([ciphertext, Buffer.from(outer.tag, 'base64')])
  const iv = Buffer.from(outer.iv, 'base64')
  if (iv.length !== 16) throw new Error('Envelope de resposta com IV inválido.')
  const decipher = crypto.createDecipheriv('aes-256-cbc', API_AES_KEY, iv)
  const clear = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
  try { return JSON.parse(clear) } catch { return clear }
}

function upstreamRequest(method, route, body, accessToken, identity) {
  const headers = {
    Accept: 'application/json',
    'Accept-Encoding': 'identity',
    'Content-Type': body === undefined ? 'application/json' : 'application/json; charset=utf-8',
  }
  const routeLabel = route.split('?')[0]
  const startedAt = Date.now()
  let wireBody
  if (body !== undefined) {
    wireBody = encryptEnvelope(body)
    headers['Content-Length'] = String(Buffer.byteLength(wireBody))
  }
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`

  return new Promise((resolve, reject) => {
    const req = https.request({
      hostname: API_HOST,
      port: 443,
      method,
      path: route,
      headers,
      pfx: identity.pfx,
      passphrase: identity.passphrase,
      rejectUnauthorized: true,
    }, res => {
      const headerStatus = res.statusCode || 0
      const headerElapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
      console.log(`MyLiso ${method} ${routeLabel}: cabeçalhos HTTP ${headerStatus} em ${headerElapsed}s`)
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => {
        try {
          const status = res.statusCode || 0
          const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)
          console.log(`MyLiso ${method} ${routeLabel}: HTTP ${status} em ${elapsed}s`)
          resolve({ status, data: decodeEnvelope(Buffer.concat(chunks).toString('utf8')) })
        } catch (error) {
          reject(new Error(`Não foi possível decifrar a resposta da API: ${error.message}`))
        }
      })
    })
    req.setTimeout(API_TIMEOUT_MS, () => req.destroy(new Error(`Timeout de ${Math.round(API_TIMEOUT_MS / 1000)}s na API MyLiso.`)))
    req.on('error', reject)
    console.log(`MyLiso ${method} ${routeLabel}: enviando`)
    if (wireBody) req.write(wireBody)
    req.end()
  })
}

function isLanAddress(address) {
  if (!address) return false
  let ip = address.toLowerCase()
  if (ip.startsWith('::ffff:')) ip = ip.slice(7)
  if (ip === '::1' || ip === 'localhost') return true
  if (ip.startsWith('127.') || ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true
  const match = ip.match(/^172\.(\d+)\./)
  if (match && Number(match[1]) >= 16 && Number(match[1]) <= 31) return true
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true
  return false
}

function clientIp(req) {
  return String(req.socket.remoteAddress || '').replace(/^::ffff:/, '')
}

function writeJson(res, status, value) {
  const data = Buffer.from(JSON.stringify(value), 'utf8')
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': data.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(data)
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', chunk => {
      size += chunk.length
      if (size > MAX_BODY) {
        reject(new Error('Corpo HTTP acima do limite de 64 KiB.'))
        req.destroy()
      } else chunks.push(chunk)
    })
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')) }
      catch { reject(new Error('JSON inválido.')) }
    })
    req.on('error', reject)
  })
}

function safeMessage(data) {
  if (data && typeof data === 'object') {
    const message = data.error?.message || data.message
    if (typeof message === 'string') return message.slice(0, 180)
  }
  return 'A API MyLiso rejeitou a solicitação.'
}

function startHlsAudioTranscode(source, host) {
  let sourceUrl
  try { sourceUrl = new URL(source) } catch { throw new Error('URL HLS inválida.') }
  const domain = sourceUrl.hostname.toLowerCase()
  if (sourceUrl.protocol !== 'https:' || sourceUrl.port !== '' ||
      !(domain === 'l1s0-cdn-3123123.com' || domain.endsWith('.l1s0-cdn-3123123.com'))) {
    throw new Error('Host HLS fora da lista permitida.')
  }

  const proxyUrl = new URL('https://stream-cdn.masterotaku487.workers.dev/proxy/stream.m3u8')
  proxyUrl.searchParams.set('url', source)
  const workerSource = proxyUrl.toString()

  const token = crypto.randomBytes(18).toString('hex')
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'myliso-roku-aac-'))
  const playlist = path.join(directory, 'index.m3u8')
  const segmentPattern = path.join(directory, 'segment_%06d.ts')
  const child = spawn('ffmpeg', [
    '-hide_banner', '-loglevel', 'error',
    '-protocol_whitelist', 'file,http,https,tcp,tls,crypto',
    '-reconnect', '1', '-reconnect_at_eof', '1',
    '-reconnect_streamed', '1', '-reconnect_delay_max', '10',
    '-rw_timeout', '15000000', '-allowed_extensions', 'ALL',
    '-user_agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36',
    '-re', '-i', workerSource,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'copy', '-c:a', 'aac', '-profile:a', 'aac_low', '-ac', '2', '-ar', '48000', '-b:a', '128k',
    '-f', 'hls', '-hls_time', '4', '-hls_list_size', '8',
    '-hls_flags', 'delete_segments+append_list+independent_segments',
    '-hls_segment_type', 'mpegts', '-hls_segment_filename', segmentPattern, playlist,
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  const job = { type: 'hls-aac', process: child, directory, lastAccess: Date.now(), closed: false }
  relayJobs.set(token, job)
  child.stderr.on('data', chunk => {
    const safe = chunk.toString().replace(/https?:\/\/[^\s"'<>]+/g, value => `${value.split('?')[0]}?[signed parameters redacted]`)
    console.error(`FFmpeg HLS/AAC: ${safe.trim().slice(-500)}`)
  })
  child.on('error', error => console.error(`Falha ao iniciar FFmpeg HLS/AAC: ${error.message}`))
  child.on('close', code => {
    clearInterval(job.idleTimer)
    job.closed = true
    console.log(`FFmpeg HLS/AAC finalizado (código ${code})`)
    setTimeout(() => {
      relayJobs.delete(token)
      fs.rm(directory, { recursive: true, force: true }, () => {})
    }, 120000).unref?.()
  })
  job.idleTimer = setInterval(() => {
    if (Date.now() - job.lastAccess > 60000 && !child.killed) child.kill('SIGTERM')
  }, 15000)
  job.idleTimer.unref?.()
  const expiry = setTimeout(() => {
    if (!child.killed) child.kill('SIGTERM')
    relayJobs.delete(token)
    fs.rm(directory, { recursive: true, force: true }, () => {})
  }, 2 * 60 * 60 * 1000)
  expiry.unref?.()
  console.log(`Relay HLS MPEG-TS (H.264 copiado; áudio AAC-LC estéreo) iniciado para ${host}`)
  return `http://${host}/play/${token}/index.m3u8`
}

function compactMetadata(value) {
  const root = value && typeof value === 'object' ? (value.data && typeof value.data === 'object' && !Array.isArray(value.data) ? value.data : value) : {}
  const compactResource = resource => {
    if (!resource || typeof resource !== 'object') return null
    const id = String(resource.id || resource.resourceId || '').trim()
    return id ? { id, audioOption: resource.audioOption || resource.audio || '', hasSubititle: !!resource.hasSubititle } : null
  }
  const compactEpisode = episode => {
    if (!episode || typeof episode !== 'object') return null
    const source = episode.resource || episode.resources || []
    const list = Array.isArray(source) ? source : [source]
    const resources = list.map(compactResource).filter(Boolean)
    if (!resources.length) return null
    return { id: episode.id || '', number: episode.number || episode.episodeNumber || 0, title: episode.title || episode.name || '', resource: resources }
  }
  const sourceSeasons = Array.isArray(root.seasons) ? root.seasons : (root.season ? [root.season] : [])
  const seasons = sourceSeasons.map(season => ({
    number: season.number || season.seasonNumber || 0,
    episodes: (Array.isArray(season.episodes) ? season.episodes : (Array.isArray(season.episodeList) ? season.episodeList : [])).map(compactEpisode).filter(Boolean),
  })).filter(season => season.episodes.length)
  if (seasons.length) return { seasons }
  const episodes = (Array.isArray(root.episodes) ? root.episodes : (Array.isArray(root.episodeList) ? root.episodeList : [])).map(compactEpisode).filter(Boolean)
  if (episodes.length) return { episodes }
  const one = compactEpisode(root.episode || root)
  return one ? { episodes: [one] } : {}
}

async function getUrlFromTermux(identity) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  try {
    const email = (process.env.MYLISO_EMAIL || await rl.question('Email MyLiso: ')).trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Email inválido.')
    const queryArg = process.argv.slice(process.argv.indexOf('--get-url') + 1).join(' ').trim()
    const query = (queryArg || await rl.question('Título do vídeo: ')).trim()
    if (!query) throw new Error('Digite o título do vídeo.')

    const login = await upstreamRequest('POST', '/authentication', { email }, null, identity)
    const accessToken = String(login.data?.accessToken || '').trim()
    if (login.status < 200 || login.status >= 300 || !accessToken) throw new Error(safeMessage(login.data))

    const search = await upstreamRequest('GET', `/medias?${new URLSearchParams({ q: query, limit: '20', page: '1' })}`, undefined, accessToken, identity)
    const results = Array.isArray(search.data) ? search.data : (search.data?.data || search.data?.items || search.data?.results || [])
    if (search.status < 200 || search.status >= 300 || !results.length) throw new Error('Nenhum vídeo encontrado.')
    console.log('\nResultados:')
    results.forEach((item, index) => console.log(`${index + 1}. ${item.title || item.name || item.slug || item.id}`))
    const mediaPick = Number((await rl.question('Número do vídeo: ')).trim()) - 1
    if (!Number.isInteger(mediaPick) || !results[mediaPick]) throw new Error('Número de vídeo inválido.')
    const mediaId = String(results[mediaPick].id || results[mediaPick].mediaId || '').trim()
    if (!mediaId) throw new Error('Resultado sem identificador de mídia.')

    const metadata = await upstreamRequest('GET', `/metadata?${new URLSearchParams({ mediaId })}`, undefined, accessToken, identity)
    if (metadata.status < 200 || metadata.status >= 300) throw new Error(safeMessage(metadata.data))
    const compact = compactMetadata(metadata.data)
    const episodes = []
    for (const season of compact.seasons || []) {
      for (const episode of season.episodes || []) episodes.push({ ...episode, season: season.number })
    }
    for (const episode of compact.episodes || []) episodes.push(episode)
    if (!episodes.length) throw new Error('A API não retornou episódios/recursos reproduzíveis.')
    console.log('\nEpisódios/recursos:')
    episodes.forEach((episode, index) => console.log(`${index + 1}. ${episode.title || `Episódio ${episode.number || index + 1}`} — ${episode.resource.length} recurso(s)`))
    const episodePick = Number((await rl.question('Número do episódio: ')).trim()) - 1
    if (!Number.isInteger(episodePick) || !episodes[episodePick]) throw new Error('Número de episódio inválido.')
    const resources = episodes[episodePick].resource || []
    resources.forEach((resource, index) => console.log(`${index + 1}. Recurso ${index + 1}${resource.audioOption ? ` — ${resource.audioOption}` : ''}`))
    const resourcePick = resources.length > 1 ? Number((await rl.question('Número do recurso: ')).trim()) - 1 : 0
    if (!Number.isInteger(resourcePick) || !resources[resourcePick]) throw new Error('Número de recurso inválido.')

    const stream = await upstreamRequest('GET', `/media/stream?${new URLSearchParams({ resourceId: resources[resourcePick].id })}`, undefined, accessToken, identity)
    if (stream.status < 200 || stream.status >= 300) throw new Error(safeMessage(stream.data))
    const source = String(stream.data?.source || '').trim()
    if (!/^https:\/\//i.test(source)) throw new Error('A API não retornou uma URL HTTPS direta para esse recurso.')
    console.log('\nURL ORIGINAL DO VÍDEO:')
    console.log(source)
    const workerTest = new URL('https://stream-cdn.masterotaku487.workers.dev/')
    workerTest.searchParams.set('key', 'NDZNJvk76ge1iZpjWaJ2NVRpaL-lpBkcGK6FVLQa3TY')
    workerTest.searchParams.set('url', source)
    console.log('\nLINK DO WORKER PARA TESTAR:')
    console.log(workerTest.toString())
  } finally {
    rl.close()
  }
}

async function start() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Uso: node myliso_roku_bridge_embedded.cjs [--check-cert]')
    console.log('Opcional: MYLISO_BRIDGE_PORT=8787 MYLISO_API_TIMEOUT_MS=90000')
    process.exitCode = 0
    return
  }
  if (process.argv.includes('--secondary')) {
    throw new Error('Este pacote mínimo está configurado para o host primário; use o host que foi validado no Termux.')
  }

  const identity = makeIdentity()
  if (process.argv.includes('--get-url')) {
    await getUrlFromTermux(identity)
    return
  }
  if (process.argv.includes('--check-cert')) {
    console.log('Certificado primário decifrado e aceito pelo Node.js. Nenhuma chamada de rede foi feita.')
    return
  }
  const pairingPin = String(crypto.randomInt(100000, 1000000))
  const bridgeToken = crypto.randomBytes(32).toString('hex')
  const failedPairAttempts = new Map()
  let pairUsed = false
  let accessToken = null
  const mediaIndex = new Map()
  let lastSearchResults = []
  let lastMetadataResources = []

  const server = http.createServer(async (req, res) => {
    const ip = clientIp(req)
    if (!isLanAddress(ip)) return writeJson(res, 403, { error: 'Somente dispositivos da rede local são aceitos.' })
    const url = new URL(req.url, 'http://127.0.0.1')
    const origin = String(req.headers.origin || '')
    const corsOrigin = ['http://127.0.0.1:8098', 'http://localhost:8098'].includes(origin) ? origin : ''
    if (corsOrigin) {
      res.setHeader('Access-Control-Allow-Origin', corsOrigin)
      res.setHeader('Access-Control-Allow-Headers', 'Accept, Content-Type, Authorization')
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
      res.setHeader('Vary', 'Origin')
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      return res.end()
    }
    if (url.pathname.startsWith('/api/')) console.log(`Roku ${req.method} ${url.pathname}`)

    if (req.method === 'GET' && url.pathname === '/health') {
      return writeJson(res, 200, { ok: true, name: 'MyLiso Roku bridge' })
    }

    if (req.method === 'POST' && url.pathname === '/pair') {
      let body
      try { body = await readJson(req) } catch (error) { return writeJson(res, 400, { error: error.message }) }
      if (pairUsed) return writeJson(res, 409, { error: 'PIN já utilizado. Reinicie a ponte no Termux para parear novamente.' })
      const attempts = failedPairAttempts.get(ip) || 0
      if (attempts >= 5) return writeJson(res, 429, { error: 'Muitas tentativas de pareamento. Reinicie a ponte no Termux.' })
      const candidate = String(body.pin || '')
      const localApp = (ip === '127.0.0.1' || ip === '::1') && !!corsOrigin
      if (!localApp && candidate !== pairingPin) {
        failedPairAttempts.set(ip, attempts + 1)
        return writeJson(res, 401, { error: 'PIN incorreto.' })
      }
      pairUsed = true
      return writeJson(res, 200, { ok: true, token: bridgeToken })
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      const relayMatch = url.pathname.match(/^\/play\/([a-f0-9]+)\/(index\.m3u8|segment_\d+\.ts)$/i)
      if (relayMatch) {
        const job = relayJobs.get(relayMatch[1])
        if (!job || job.type !== 'hls-aac') return writeJson(res, 404, { error: 'Relay HLS expirado.' })
        job.lastAccess = Date.now()
        const fileName = relayMatch[2].toLowerCase()
        const filePath = path.join(job.directory, fileName)
        if (fileName === 'index.m3u8') {
          const deadline = Date.now() + 20000
          while (!fs.existsSync(filePath) && Date.now() < deadline && !job.closed) {
            await new Promise(resolve => setTimeout(resolve, 250))
          }
        }
        let stat
        try { stat = fs.statSync(filePath) } catch {
          res.writeHead(job.closed ? 502 : 503, { 'Retry-After': '2', 'Cache-Control': 'no-store' })
          return res.end(job.closed ? 'FFmpeg não conseguiu criar a playlist HLS.' : 'Preparando primeiro segmento HLS MPEG-TS.')
        }
        res.writeHead(200, {
          'Content-Type': fileName.endsWith('.m3u8') ? 'application/vnd.apple.mpegurl' : 'video/mp2t',
          'Content-Length': stat.size,
          'Cache-Control': 'no-store',
          ...(corsOrigin ? { 'Access-Control-Allow-Origin': corsOrigin, 'Vary': 'Origin' } : {}),
          Connection: 'close',
        })
        if (req.method === 'HEAD') return res.end()
        return fs.createReadStream(filePath).pipe(res)
      }
    }

    if (!url.pathname.startsWith('/api/')) return writeJson(res, 404, { error: 'Rota não encontrada.' })
    const auth = String(req.headers.authorization || '')
    const suppliedToken = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    const tokenMatches = suppliedToken.length === bridgeToken.length && crypto.timingSafeEqual(Buffer.from(suppliedToken), Buffer.from(bridgeToken))
    if (!pairUsed || !tokenMatches) return writeJson(res, 401, { error: 'Pareie o Roku com o PIN mostrado no Termux.' })

    let body = {}
    if (req.method === 'POST') {
      try { body = await readJson(req) } catch (error) { return writeJson(res, 400, { error: error.message }) }
    } else if (req.method !== 'GET') {
      return writeJson(res, 405, { error: 'Método não permitido.' })
    }

    try {
      if (url.pathname === '/api/login' && req.method === 'POST') {
        const email = String(body.email || '').trim()
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return writeJson(res, 400, { error: 'Email inválido.' })
        const result = await upstreamRequest('POST', '/authentication', { email }, null, identity)
        const token = result.data && typeof result.data.accessToken === 'string' ? result.data.accessToken.trim() : ''
        if (result.status < 200 || result.status >= 300 || !token) {
          return writeJson(res, result.status >= 400 ? result.status : 401, { error: safeMessage(result.data) })
        }
        accessToken = token
        return writeJson(res, 200, { ok: true })
      }

      if (!accessToken) return writeJson(res, 401, { error: 'Entre com o email da conta MyLiso no Roku.' })
      let route
      let method = 'GET'
      let apiBody
      if (url.pathname === '/api/search' && req.method === 'POST') {
        const query = String(body.q || '').trim()
        if (!query) return writeJson(res, 400, { error: 'Digite um termo de busca.' })
        route = `/medias?${new URLSearchParams({ q: query, limit: '20', page: '1' })}`
      } else if (url.pathname === '/api/metadata' && req.method === 'POST') {
        let mediaId = String(body.mediaId || body.mediaID || body.id || '').trim()
        const selectedIndex = Number(body.index)
        if (!mediaId && Number.isInteger(selectedIndex) && selectedIndex >= 0 && selectedIndex < lastSearchResults.length) {
          mediaId = String(lastSearchResults[selectedIndex]?.id || lastSearchResults[selectedIndex]?.mediaId || '').trim()
          console.log(`Roku metadata: índice ${selectedIndex} convertido pelo Termux`)
        }
        if (!mediaId || !/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(mediaId)) {
          const lookup = String(body.slug || body.title || body.name || mediaId).trim().toLowerCase()
          mediaId = mediaIndex.get(lookup) || ''
        }
        console.log(`Roku metadata: identificador ${mediaId ? 'resolvido' : 'ausente'}`)
        if (!mediaId) return writeJson(res, 400, { error: 'Não foi possível identificar a mídia selecionada.' })
        route = `/metadata?${new URLSearchParams({ mediaId })}`
      } else if ((url.pathname === '/api/stream' || url.pathname === '/api/raw-stream') && req.method === 'POST') {
        let resourceId = String(body.resourceId || '').trim()
        if (!resourceId) {
          const episodeIndex = Number(body.episodeIndex)
          const resourceIndex = Number(body.resourceIndex || 0)
          const resources = lastMetadataResources[episodeIndex] || []
          resourceId = String(resources[resourceIndex]?.id || resources[resourceIndex]?.resourceId || '').trim()
          if (resourceId) console.log(`Roku stream: índices ${episodeIndex}/${resourceIndex} convertidos pelo Termux`)
        }
        if (!resourceId) {
          const fallback = lastMetadataResources.flat().find(resource => resource && (resource.id || resource.resourceId))
          resourceId = String(fallback?.id || fallback?.resourceId || '').trim()
          if (resourceId) console.log('Roku stream: usando o primeiro recurso válido como fallback')
        }
        if (!resourceId) return writeJson(res, 400, { error: 'resourceId ausente.' })
        route = `/media/stream?${new URLSearchParams({ resourceId })}`
      } else if (url.pathname === '/api/download' && req.method === 'POST') {
        let resourceId = String(body.resourceId || '').trim()
        if (!resourceId) {
          const episodeIndex = Number(body.episodeIndex)
          const resourceIndex = Number(body.resourceIndex || 0)
          const resources = lastMetadataResources[episodeIndex] || []
          resourceId = String(resources[resourceIndex]?.id || resources[resourceIndex]?.resourceId || '').trim()
        }
        if (!resourceId) return writeJson(res, 400, { error: 'resourceId ausente para download.' })
        route = `/media/stream?${new URLSearchParams({ resourceId })}`
      } else if (url.pathname === '/api/logout' && req.method === 'POST') {
        accessToken = null
        return writeJson(res, 200, { ok: true })
      } else {
        return writeJson(res, 404, { error: 'Rota não encontrada.' })
      }

      const result = await upstreamRequest(method, route, apiBody, accessToken, identity)
      if (result.status === 401) accessToken = null
      if (result.status < 200 || result.status >= 300) {
        return writeJson(res, result.status, { error: safeMessage(result.data) })
      }
      if (url.pathname === '/api/search') {
        const list = Array.isArray(result.data) ? result.data : (result.data?.data || result.data?.items || result.data?.results || [])
        lastSearchResults = list
        for (const item of list) {
          const id = String(item?.id || item?.mediaId || '').trim()
          if (!id) continue
          for (const key of [item.slug, item.title, item.name]) {
            if (key) mediaIndex.set(String(key).trim().toLowerCase(), id)
          }
        }
      }
      if (url.pathname === '/api/metadata') {
        const compact = compactMetadata(result.data)
        lastMetadataResources = []
        const seasons = Array.isArray(compact.seasons) ? compact.seasons : []
        for (const season of seasons) for (const episode of season.episodes || []) lastMetadataResources.push(episode.resource || [])
        for (const episode of compact.episodes || []) lastMetadataResources.push(episode.resource || [])
      }
      if (url.pathname === '/api/raw-stream') return writeJson(res, 200, result.data)
      if (url.pathname === '/api/download') {
        const source = String(result.data?.source || result.data?.sourceMp4 || '').trim()
        if (!source) return writeJson(res, 502, { error: 'A API não retornou um link para download.' })
        try { execFileSync('sh', ['-c', 'command -v ffmpeg'], { stdio: 'ignore' }) }
        catch { return writeJson(res, 503, { error: 'FFmpeg não instalado no Termux. Execute: pkg install -y ffmpeg' }) }
        fs.mkdirSync(DOWNLOAD_DIR, { recursive: true })
        const rawName = String(body.filename || `myliso-${Date.now()}`).replace(/[^a-zA-Z0-9._-]/g, '_')
        const output = path.join(DOWNLOAD_DIR, rawName.endsWith('.mp4') ? rawName : `${rawName}.mp4`)
        const ffmpeg = spawn('ffmpeg', ['-y', '-protocol_whitelist', 'file,http,https,tcp,tls,crypto', '-i', source, '-map', '0:v:0', '-map', '0:a?', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k', '-movflags', '+faststart', output], { stdio: 'ignore' })
        ffmpeg.on('error', error => console.error(`Falha no FFmpeg: ${error.message}`))
        console.log(`Download iniciado: ${output}`)
        return writeJson(res, 202, { ok: true, status: 'started', file: output })
      }
      if (url.pathname === '/api/stream') {
        const source = MovieCore.stream(result.data)
        if (source) {
          const proxiedSource = MovieCore.buildProxyUrl(source)
          const nested = result.data?.data && typeof result.data.data === 'object'
          const streamData = nested ? result.data.data : result.data
          const updated = { ...streamData, source: proxiedSource }
          return writeJson(res, 200, nested ? { ...result.data, data: updated } : updated)
        }
      }
      return writeJson(res, 200, url.pathname === '/api/metadata' ? compactMetadata(result.data) : result.data)
    } catch (error) {
      // Não registrar corpo, email, JWT ou URL assinado.
      console.error(`Falha de upstream em ${url.pathname}: ${error.message}`)
      return writeJson(res, 502, { error: 'A ponte não conseguiu obter resposta do serviço MyLiso.' })
    }
  })

  server.requestTimeout = 120000
  server.headersTimeout = 125000
  server.listen(PORT, '0.0.0.0', () => {
    const addresses = []
    for (const list of Object.values(os.networkInterfaces())) {
      for (const item of list || []) {
        if (item.family === 'IPv4' && !item.internal) addresses.push(item.address)
      }
    }
    console.log('Ponte MyLiso Roku iniciada na rede local.')
    console.log(`Porta: ${PORT}`)
    if (addresses.length) for (const address of addresses) console.log(`No canal Roku, use: http://${address}:${PORT}`)
    else console.log(`No canal Roku, use o IP Wi-Fi deste telefone na porta ${PORT}.`)
    console.log(`PIN de pareamento (uso único): ${pairingPin}`)
    console.log('Mantenha este processo aberto durante o uso. Não compartilhe o PIN nem exponha a porta à Internet.')
  })

  process.on('SIGINT', () => {
    accessToken = null
    server.close(() => process.exit(0))
  })
}

start().catch(error => {
  console.error(`Falha ao iniciar ponte: ${error.message}`)
  process.exitCode = 1
})
