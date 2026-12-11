# Ponte local do MyLiso Filmes

O app Filmes usa uma ponte local para manter o certificado cliente fora do navegador. A ponte deste repositório **não contém as credenciais da API**: ao iniciar, ela consulta o Worker autorizado em `MYLISO_CREDENTIALS_URL` (por padrão, o Worker de credenciais do projeto), valida `apiHostapi`, `AesKeyBase64`, `clientPfxBase64`, `clientPfxPassphrase` e `streamProxyBase` e mantém os valores somente em memória.

Execute a ponte em uma rede local confiável, por exemplo:

```sh
MYLISO_CREDENTIALS_URL='https://myliso-credentials.masterotaku487.workers.dev/' \
  node tools/myliso_roku_bridge.cjs
```

O módulo Filmes instala Node.js e inicia automaticamente a ponte junto com o servidor web quando o serviço é ligado. O app acessa `http://127.0.0.1:8787` por padrão. O pareamento é local e sem PIN; o token é gerado novamente a cada execução, usado uma vez e enviado apenas como Bearer token. A porta não deve ser publicada na Internet.

O Worker é consultado por `POST /credentials` com a origem local `http://127.0.0.1:8098` e precisa retornar JSON com `apiHost`, `apiAesKeyBase64`, `clientPfxBase64`, `clientPfxPassphrase` e `streamProxyBase` (a ponte também aceita os nomes legados). Se o Worker exigir o código de ativação configurado no próprio Worker, forneça-o somente por variável de ambiente: `MYLISO_CREDENTIALS_CODE='seu-codigo'`. Nunca coloque esse código no JavaScript do app ou no Git. A origem pode ser ajustada com `MYLISO_CREDENTIALS_ORIGIN` se a porta local do serviço mudar. Se o Worker bloquear uma requisição, a ponte encerra sem iniciar a API e não registra o corpo da resposta nem qualquer valor de credencial.

Para verificar somente o certificado, sem autenticar na API upstream:

```sh
MYLISO_CREDENTIALS_URL='https://myliso-credentials.masterotaku487.workers.dev/' \
  node tools/myliso_roku_bridge.cjs --check-cert
```
