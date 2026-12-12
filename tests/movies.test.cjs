const test = require('node:test')
const assert = require('node:assert/strict')
const Core = require('../app/src/main/assets/filmes/movie-core.js')
const fs = require('node:fs')
const path = require('node:path')
const dir = path.join(__dirname, '../app/src/main/assets/filmes')
const bundledBridge = fs.readFileSync(path.join(dir, 'myliso-bridge.cjs'), 'utf8')
const launcher = fs.readFileSync(path.join(dir, 'start-filmes.sh'), 'utf8')

test('normaliza resultados de filmes e preserva poster, título e id', () => {
  const movie = Core.normalize({ mediaId: 'm1', name: 'Filme autorizado', posterUrl: 'https://img.example/poster.jpg', rating: 8.4 })
  assert.deepEqual(movie, { mediaId: 'm1', name: 'Filme autorizado', posterUrl: 'https://img.example/poster.jpg', rating: 8.4, id: 'm1', title: 'Filme autorizado', image: 'https://img.example/poster.jpg', score: 8.4 })
})

test('extrai listas de respostas comuns do bridge', () => {
  assert.equal(Core.list({ data: { items: [{ id: '1' }] } })[0].id, '1')
  assert.equal(Core.list([{ id: '2' }])[0].id, '2')
})

test('extrai episódios e recursos de metadados', () => {
  const resources = Core.resources({ seasons: [{ episodes: [{ title: 'Filme', resource: [{ id: 'r1' }] }] }] })
  assert.equal(resources.length, 1)
  assert.equal(resources[0].resource[0].id, 'r1')
})

test('extrai fonte HLS ou MP4 do bridge', () => {
  assert.equal(Core.stream({ source: 'http://127.0.0.1:8787/play/a/index.m3u8' }), 'http://127.0.0.1:8787/play/a/index.m3u8')
  assert.equal(Core.stream({ data: { sourceMp4: 'https://cdn.example/movie.mp4' } }), 'https://cdn.example/movie.mp4')
})

test('gera URLs do proxy CDN para playlists HLS, segmentos M4S e MP4', () => {
  for (const source of [
    'https://cdn.example/path/master.m3u8?token=a%2Fb',
    'https://cdn.example/path/segment.m4s?token=c',
    'https://cdn.example/path/movie.mp4?token=d',
  ]) {
    const proxy = new URL(Core.buildProxyUrl(source))
    assert.equal(proxy.origin, Core.PROXY_BASE)
    assert.equal(proxy.searchParams.get('url'), source)
  }
  assert.equal(Core.isHlsUrl(Core.buildProxyUrl('https://cdn.example/master.m3u8')), true)
  assert.equal(Core.isHlsUrl(Core.buildProxyUrl('https://cdn.example/master.m3m8')), true)
  assert.equal(new URL(Core.buildProxyUrl('https://cdn.example/master.m3m8')).pathname, '/proxy/master.m3u8')
  assert.throws(() => Core.buildProxyUrl('https://127.0.0.1/private.m3u8'), /HTTP\(S\) públicas/)
  assert.throws(() => Core.buildProxyUrl('file:///private/movie.mp4'), /HTTP\(S\) públicas/)
})

test('bundle de filmes possui login persistente, home, player e retorno por histórico', () => {
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8')
  const js = fs.readFileSync(path.join(dir, 'movie.js'), 'utf8')
  assert.match(html, /Homedroid Filmes/)
  assert.match(html, /Em alta/)
  assert.match(html, /Lançamentos/)
  assert.match(js, /localStorage\.setItem\(STORE\.email/)
  assert.match(js, /history\.pushState\(\{ page:\s*'player'\s*\}/)
  assert.match(js, /history\.back\(\)/)
})

test('bridge MyLiso do app usa CJS local com certificado embutido e rotas compatíveis', () => {
  assert.match(bundledBridge, /EMBEDDED_API_ASSET/)
  assert.match(bundledBridge, /API_SEED/)
  assert.match(bundledBridge, /PFX_PASSWORD_SEED/)
  assert.match(bundledBridge, /tls\.createSecureContext/)
  assert.doesNotMatch(bundledBridge, /MYLISO_CREDENTIALS_URL/)
  assert.match(bundledBridge, /req\.method === 'OPTIONS'/)
  assert.match(bundledBridge, /Access-Control-Allow-Origin/)
  assert.match(bundledBridge, /http:\/\/127\.0\.0\.1:8098/)
  assert.match(bundledBridge, /localApp/)
  assert.match(bundledBridge, /require\('\.\/movie-core\.js'\)/)
  assert.match(bundledBridge, /MovieCore\.buildProxyUrl\(source\)/)
  for (const route of ['/pair', '/health', '/api/login', '/api/search', '/api/metadata', '/api/stream']) {
    assert.ok(bundledBridge.includes(`'${route}'`), `missing local bridge route ${route}`)
  }
  assert.match(launcher, /node \/var\/lib\/filmes\/myliso-bridge\.cjs/)
  assert.match(launcher, /httpd -f -p 8098/)
})
