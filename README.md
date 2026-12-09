# 💌 Slowmail privado (v2.2)

Cartas digitais lentas para duas pessoas (Carlos e Isabela). Cada carta demora um tempo aleatório (padrão: 1 a 3 dias) para chegar. Agora com **fotos**, **banco de dados permanente** e **PWA com avisos** ("Chegou uma carta!").

## Novidades da v2.2: selo, carimbo e papel de carta

| Recurso | Como funciona |
|---|---|
| **Selo postal + carimbo** | Cada carta ganha um dos 6 selos (🤍 coração, 🕊 pássaro, 🌸 flor, ⭐ estrela, 🌙 lua, ☕ xícara), sorteado ao enviar. O envelope mostra o selo com serrilha e o carimbo dos Correios com a data de envio. |
| **Lacre de cera** | Ao abrir, o envelope vira, o lacre racha em duas metades que caem, a aba abre e a carta desliza para fora. |
| **Papel e letra por carta** | Quem escreve escolhe 1 entre **6 papéis** (creme, rosé, azul, menta, pergaminho, lilás) e 1 entre **6 letras** (manuscrita, cursiva, caderno, caneta, máquina, clássica). A prévia aparece no próprio campo de texto. A última escolha fica lembrada no aparelho. |
| **Baú** | Cada carta antiga volta com o próprio papel, letra e selo. |

**Atualização sem perder nada:** o servidor cria as colunas novas (`paper`, `ink`, `stamp`) sozinho ao iniciar. Cartas antigas viram papel creme, letra manuscrita e selo de coração. Não há nada para rodar à mão.

Os tipos de papel, letra e selo ficam em listas no `server.js` e no `public/app.js`. Se quiser adicionar um, edite nos dois lugares.

## O que mudou na v2

| Pedido | Como foi resolvido |
|---|---|
| Reiniciar o site perdia as cartas | Tudo fica no **Postgres do Supabase**, fora do servidor. A data de entrega é um horário gravado no banco, então reiniciar, dormir ou reimplantar o site não afeta nada. |
| Anexar imagens | Até **4 fotos por carta**. Elas são reduzidas no próprio aparelho (de 5 MB para ~0,3–1 MB) e só aparecem depois que a carta é entregue e aberta. |
| App com notificação | **PWA** instalável + **Web Push**. O aviso não mostra o texto da carta (sem spoiler na tela de bloqueio). |

## Stack
- **Backend:** Node.js + Express + PostgreSQL (`pg`) + `web-push`
- **Frontend:** HTML + CSS + JS puro (sem build), service worker e manifest
- **Hospedagem sugerida:** Supabase (banco) + Render (site) + cron-job.org (ping), tudo no plano gratuito

---

## Passo a passo para publicar

### 1. Supabase (o banco)
1. Crie uma conta em supabase.com e um **New project**. Escolha uma região próxima e uma **senha do banco só com letras e números** (guarde-a).
2. Com o projeto pronto, clique em **Connect** (topo da página) e copie a string **Session pooler** (formato URI). Troque `[YOUR-PASSWORD]` pela senha do banco.
   - Use o *pooler*: o Render gratuito só tem IPv4 e a conexão direta do Supabase é IPv6.
   - Não acrescente `?sslmode=...` no final.
3. Não precisa criar tabelas: o site cria sozinho na primeira vez que sobe.

### 2. Gerar chaves (não precisa de `npm install`)
```bash
node scripts/keys.js
```
Ele imprime `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `SESSION_SECRET` e `CRON_SECRET`. Copie e guarde.

### 3. GitHub
Crie um repositório e envie a pasta (o `.gitignore` já exclui `.env` e `node_modules`).

### 4. Render (o site)
1. **New → Web Service**, conecte o repositório. (O arquivo `render.yaml` já traz as configurações.)
2. Build: `npm install` · Start: `npm start`
3. Em **Environment**, cadastre:

| Variável | Valor |
|---|---|
| `DATABASE_URL` | string do Supabase (passo 1) |
| `PASSWORD_CARLOS` / `PASSWORD_ISABELA` | senhas de vocês (se você já tinha `PASSWORD_AMIGA`, ela continua valendo, mas prefira renomear) |
| `SESSION_SECRET`, `CRON_SECRET` | gerados no passo 2 |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | gerados no passo 2 |
| `VAPID_SUBJECT` | `mailto:seu-email@exemplo.com` |
| `NODE_ENV` | `production` |
| `NODE_VERSION` | `22` |

4. Quando terminar o deploy, o Render mostra o endereço do site.

### 5. Cron (mantém o site acordado e os avisos pontuais)
O plano gratuito do Render **põe o site para dormir após ~15 min sem visitas**. Um site dormindo não consegue mandar o aviso na hora da entrega. A solução é um "ping" a cada poucos minutos:

1. Crie uma conta gratuita em **cron-job.org**.
2. Novo cron job com a URL `https://SEU-SITE.onrender.com/api/tick?key=SEU_CRON_SECRET`, executando **a cada 5 minutos** (ou a cada minuto).

Sem o cron, tudo funciona, mas o aviso só sai quando o site acordar (por exemplo, quando alguém abrir o app). Os limites do plano gratuito do Render podem mudar; confira no site deles.

### 6. Instalar o app e ativar os avisos (cada pessoa, no próprio aparelho)
- **Android (Chrome):** abra o site, toque em **📲 Instalar app** (ou menu ⋮ → *Instalar app*), entre com seu nome e senha e toque em **🔔 Ativar avisos de novas cartas**.
- **iPhone/iPad (iOS 16.4 ou mais novo):** abra o site no **Safari** → **Compartilhar** → **Adicionar à Tela de Início**. Abra o app **pelo ícone novo**, entre com a senha de novo (o app instalado não compartilha o login do Safari) e toque em **🔔 Ativar avisos**. No iPhone os avisos só funcionam com o app instalado.
- **Computador (Chrome/Edge):** ative os avisos direto no site. Funciona enquanto o navegador estiver aberto.

Use **testar** ao lado de "Avisos ativados" para receber um aviso de teste na hora.

---

## Rodar localmente (opcional)
```bash
npm install
cp .env.example .env      # Windows (CMD): copy .env.example .env
npm start                 # http://localhost:3000
```
Precisa da `DATABASE_URL` (pode ser o mesmo Supabase). Para testar sem esperar dias: `MIN_HOURS=0.02` e `MAX_HOURS=0.05` (entrega em 1 a 3 minutos). O service worker e os avisos funcionam em `localhost`.

Se o `npm` bloquear no PowerShell do Windows, use o **Prompt de Comando (CMD)** ou `npm.cmd install`. Esta versão não precisa compilar nada (nem Visual Studio).

## Banco de dados
Criado automaticamente (veja `sql.js`):
- `letters`: `id`, `sender`, `receiver`, `content`, `sent_at`, `deliver_at`, `is_read`, `notified`, `paper`, `ink`, `stamp`
- `letter_images`: `id`, `letter_id`, `position`, `mime`, `data` (bytea)
- `push_subscriptions`: `id`, `username`, `endpoint`, `p256dh`, `auth`

O RLS vem ligado nas três tabelas (sem políticas), então a API pública do Supabase não enxerga nada. Só o servidor acessa.

## API
| Método | Rota | Descrição |
|---|---|---|
| POST | `/api/login` | `{user, password}` → token |
| GET | `/api/status` | `ready` / `transit` / `compose`, **sem `content`** |
| POST | `/api/letters` | `{content, images:[dataURL…], paper?, ink?, stamp?}` → sorteia `deliver_at` (valores inválidos dão 400; omitidos usam o padrão, selo sorteado) |
| GET | `/api/letters/:id` | texto + ids das fotos; **403** antes do prazo |
| GET | `/api/letters/:id/images/:imageId` | foto; **403** antes do prazo ou antes de abrir o envelope |
| GET | `/api/chest` | cartas entregues e abertas |
| GET | `/api/push/key` · POST `/api/push/subscribe` · `/unsubscribe` · `/test` | avisos |
| GET | `/api/tick?key=…` | dispara os avisos pendentes (para o cron) |
| GET | `/api/health` | saúde |

## Limites e dicas
- **Espaço:** o Supabase gratuito dá 500 MB. Com fotos de ~0,5 MB, cabem centenas de cartas. O uso aparece no painel do Supabase.
- **Troca de chaves VAPID:** se mudar `VAPID_*`, cada pessoa precisa tocar em *desativar* e *Ativar avisos* de novo.
- **Mudou a senha?** Basta trocar nas variáveis do Render; o login antigo continua valendo até a pessoa sair, e a sessão dura 30 dias.
- **Aviso não chegou?** Confira: permissão de notificação do aparelho, Modo Não Perturbe, se o cron está rodando, e o botão **testar**. No iPhone, o app precisa estar instalado.

## Estrutura
```
server.js          API, login, imagens, push, tick de entrega
sql.js             schema e todas as consultas SQL
scripts/keys.js    gera chaves (sem dependências)
render.yaml        configuração do Render
public/            index.html, app.js, style.css, sw.js, manifest, icons/
```
