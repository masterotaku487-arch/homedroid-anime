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
const { execFileSync, spawn } = require('node:child_process')

const PACKAGE_NAME = 'com.mylisoflixappv3'
const CREDENTIALS_URL = process.env.MYLISO_CREDENTIALS_URL || 'https://myliso-credentials.masterotaku487.workers.dev/credentials'
const CREDENTIALS_ORIGIN = process.env.MYLISO_CREDENTIALS_ORIGIN || 'http://127.0.0.1:8098'
const CREDENTIALS_CODE = process.env.MYLISO_CREDENTIALS_CODE || ''
const API_TIMEOUT_MS = Number(process.env.MYLISO_API_TIMEOUT_MS || 90000)
const PORT = Math.max(1024, Math.min(65535, Number(process.env.MYLISO_BRIDGE_PORT || 8787)))
let API_AES_KEY
let API_HOST
let API_PORT = 443
let API_BASE_PATH = ''
let API_SNI
let STREAM_PROXY_BASE = ''
const MAX_BODY = 64 * 1024
const DOWNLOAD_DIR = process.env.MYLISO_DOWNLOAD_DIR || path.join(os.homedir(), 'storage', 'downloads', 'MyLiso')
const relayJobs = new Map()
function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const body = '{}'
    const endpoint = new URL(url)
    const request = https.request(endpoint, { method: 'POST', headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      Origin: CREDENTIALS_ORIGIN,
      'User-Agent': 'Homedroid-MyLiso-Bridge/1',
      ...(CREDENTIALS_CODE ? { Authorization: `Bearer ${CREDENTIALS_CODE}` } : {}),
    } }, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let parsed
        try { parsed = JSON.parse(text) } catch { parsed = null }
        if ((response.statusCode || 0) < 200 || (response.statusCode || 0) >= 300) {
          const detail = typeof parsed?.error === 'string' ? parsed.error : ''
          return reject(new Error(`Worker de credenciais HTTP ${response.statusCode || 0}${detail ? `: ${detail}` : '.'}`))
        }
        if (!parsed) return reject(new Error('Worker de credenciais retornou JSON inválido.'))
        resolve(parsed)
      })
    })
    request.setTimeout(API_TIMEOUT_MS, () => request.destroy(new Error('Timeout ao consultar o Worker de credenciais.')))
    request.on('error', reject)
    request.end(body)
  })
}

function requiredString(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`Worker sem ${name}.`)
  return value.trim()
}

async function loadRemoteConfig() {
  const response = await fetchJson(CREDENTIALS_URL)
  const config = response && typeof response.data === 'object' && !Array.isArray(response.data) ? response.data : response
  const hostValue = requiredString(config?.apiHost || config?.apiHostapi, 'apiHost')
  const aesValue = requiredString(config?.apiAesKeyBase64 || config?.AesKeyBase64, 'apiAesKeyBase64')
  const pfxValue = requiredString(config?.clientPfxBase64, 'clientPfxBase64')
  const passphrase = requiredString(config?.clientPfxPassphrase, 'clientPfxPassphrase')
  STREAM_PROXY_BASE = requiredString(config?.streamProxyBase, 'streamProxyBase').replace(/\/$/, '')
  let endpoint
  try { endpoint = new URL(hostValue.includes('://') ? hostValue : `https://${hostValue}`) } catch { throw new Error('apiHostapi inválido no Worker.') }
  if (endpoint.protocol !== 'https:') throw new Error('apiHostapi precisa usar HTTPS.')
  API_HOST = endpoint.hostname
  API_PORT = endpoint.port ? Number(endpoint.port) : 443
  API_BASE_PATH = endpoint.pathname.replace(/\/$/, '')
  API_SNI = endpoint.hostname
  API_AES_KEY = Buffer.from(aesValue, 'base64')
  const pfx = Buffer.from(pfxValue, 'base64')
  if (API_AES_KEY.length !== 32 || !pfx.length) throw new Error('Worker retornou credenciais criptográficas inválidas.')
  const identity = { pfx, passphrase }
  tls.createSecureContext(identity)
  return identity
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
      port: API_PORT,
      method,
      path: `${API_BASE_PATH}${route}`,
      servername: API_SNI,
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
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Accept, Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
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
    '-re', '-i', source,
    '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'copy', '-c:a', 'copy',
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
  console.log(`Relay HLS MPEG-TS (H.264/AAC copiados) iniciado para ${host}`)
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

async function start() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Uso: node tools/myliso_roku_bridge.cjs [--check-cert]')
    console.log('Opcional: MYLISO_BRIDGE_PORT=8787 MYLISO_API_TIMEOUT_MS=90000')
    process.exitCode = 0
    return
  }
  if (process.argv.includes('--secondary')) {
    throw new Error('Este pacote mínimo está configurado para o host primário; use o host que foi validado no Termux.')
  }

  const identity = await loadRemoteConfig()
  if (process.argv.includes('--check-cert')) {
    console.log('Configuração remota carregada e certificado cliente aceito pelo Node.js.')
    return
  }
  const bridgeToken = crypto.randomBytes(32).toString('hex')
  let pairUsed = false
  let accessToken = null
  const mediaIndex = new Map()
  let lastSearchResults = []
  let lastMetadataResources = []

  const server = http.createServer(async (req, res) => {
    const ip = clientIp(req)
    if (!isLanAddress(ip)) return writeJson(res, 403, { error: 'Somente dispositivos da rede local são aceitos.' })
    const url = new URL(req.url, 'http://127.0.0.1')
    if (url.pathname.startsWith('/api/')) console.log(`Roku ${req.method} ${url.pathname}`)

    if (req.method === 'OPTIONS') return writeJson(res, 204, {})

    if (req.method === 'GET' && url.pathname === '/health') {
      return writeJson(res, 200, { ok: true, name: 'MyLiso Roku bridge' })
    }

    if (req.method === 'POST' && url.pathname === '/pair') {
      if (pairUsed) return writeJson(res, 409, { error: 'Ponte já pareada. Reinicie a ponte para gerar uma nova sessão.' })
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
          'Access-Control-Allow-Origin': '*',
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
    if (!pairUsed || !tokenMatches) return writeJson(res, 401, { error: 'Pareie a ponte local antes de usar a API MyLiso.' })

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
      } else if (url.pathname === '/api/stream' && req.method === 'POST') {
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
        const source = String(result.data?.source || '').trim()
        if (source && /\.m3u8(?:\?|$)/i.test(source)) {
          const host = String(req.headers.host || '').split(',')[0]
          if (!host) return writeJson(res, 502, { error: 'Não foi possível descobrir o endereço local do relay.' })
          return writeJson(res, 200, { source: startHlsAudioTranscode(source, host), streamformat: 'hls' })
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
    console.log('Pareamento local sem PIN; mantenha esta porta apenas na rede confiável.')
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
