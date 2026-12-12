(function(root){
  const PROXY_BASE = 'https://stream-cdn.masterotaku487.workers.dev'
  const list = value => {
    if (Array.isArray(value)) return value
    if (!value || typeof value !== 'object') return []
    for (const key of ['data','items','results','medias','media']) if (Array.isArray(value[key])) return value[key]
    return value.data && typeof value.data === 'object' ? list(value.data) : []
  }
  const text = (value, fallback='') => String(value ?? fallback).trim()
  const image = item => text(item?.poster || item?.posterUrl || item?.cover || item?.coverUrl || item?.image || item?.thumbnail || item?.banner)
  const title = item => text(item?.title || item?.name || item?.originalTitle || 'Filme')
  const id = item => text(item?.id || item?.mediaId || item?._id || item?.slug)
  const normalize = item => item && typeof item === 'object' ? ({...item, id:id(item), title:title(item), image:image(item), score:item.score ?? item.rating ?? item.voteAverage ?? null}) : null
  const stream = value => {
    const root = value?.data && typeof value.data === 'object' ? value.data : value
    return text(root?.source || root?.url || root?.stream || root?.sourceMp4)
  }
  const isHlsUrl = value => /\.(?:m3u8|m3m8)(?:$|[?#])/i.test(String(value || ''))
  const isPublicHostname = hostname => {
    const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '')
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || host.includes(':')) return false
    const octets = host.split('.')
    if (octets.length === 4 && octets.every(part => /^\d{1,3}$/.test(part) && Number(part) <= 255)) {
      const [a, b] = octets.map(Number)
      if (a === 0 || a === 10 || a === 127 || a >= 224) return false
      if (a === 169 && b === 254) return false
      if (a === 172 && b >= 16 && b <= 31) return false
      if (a === 192 && b === 168) return false
      return true
    }
    return host.includes('.') && !host.endsWith('.')
  }
  const buildProxyUrl = (source, base = PROXY_BASE) => {
    const streamUrl = new URL(String(source || ''))
    if (!['https:', 'http:'].includes(streamUrl.protocol) || streamUrl.username || streamUrl.password || !isPublicHostname(streamUrl.hostname)) {
      throw new Error('O proxy aceita apenas URLs HTTP(S) públicas.')
    }
    const basename = streamUrl.pathname.split('/').filter(Boolean).pop() || 'stream'
    let safeName = basename.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-120) || 'stream'
    if (/\.m3m8$/i.test(safeName)) safeName = safeName.replace(/\.m3m8$/i, '.m3u8')
    const proxyUrl = new URL(`/proxy/${safeName}`, base)
    proxyUrl.searchParams.set('url', streamUrl.href)
    return proxyUrl.href
  }
  const resources = metadata => {
    const root = metadata?.data && typeof metadata.data === 'object' ? metadata.data : metadata
    const episodes = Array.isArray(root?.episodes) ? root.episodes : []
    if (episodes.length) return episodes
    const seasons = Array.isArray(root?.seasons) ? root.seasons : []
    return seasons.flatMap(season => Array.isArray(season.episodes) ? season.episodes : [])
  }
  root.MovieCore = {PROXY_BASE,list,text,image,title,id,normalize,stream,isHlsUrl,buildProxyUrl,resources}
  if (typeof module !== 'undefined') module.exports = root.MovieCore
})(typeof window !== 'undefined' ? window : globalThis)
