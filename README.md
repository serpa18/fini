# Fini — Controle Financeiro Pessoal & Gestão de Cobranças

![Node](https://img.shields.io/badge/Node.js-24%2B-339933?logo=node.js&logoColor=white)
![Fastify](https://img.shields.io/badge/Fastify-4.x-000000?logo=fastify&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-WAL%20(node%3Asqlite)-003B57?logo=sqlite&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-iOS%20%26%20Android-5A0FC8?logo=pwa&logoColor=white)
![Docker](https://img.shields.io/badge/Docker-GHCR%20%2B%20Watchtower-2496ED?logo=docker&logoColor=white)
![License](https://img.shields.io/badge/License-MIT-FFF6E8?labelColor=0A0A0A)

Painel financeiro pessoal **auto-hospedado** com visual **Lumen Obsidian Private**, conectado a bancos e corretoras via **Open Finance (Pluggy)**, com gestão de investimentos (preço médio e proventos), controle de cobranças de clientes, autenticação blindada, **PWA instalável** e **backup automático em dois ambientes** (HD local + Google Drive).

> **Nota de privacidade:** todas as capturas de tela abaixo foram geradas com **dados 100% fictícios** de demonstração.

---

## Capturas de Tela

### Visão Geral (Desktop)
![Fini — Visão Geral (Desktop)](docs/screenshots/visao-geral.png)

### Principais Telas

| Investimentos & Alocação | Proventos & Yield on Cost |
| :---: | :---: |
| ![Fini — Investimentos](docs/screenshots/investimentos.png) | ![Fini — Proventos](docs/screenshots/proventos.png) |

| Cobranças & Ajustes (`± Ajuste`) | Autenticação (Login Blindado) |
| :---: | :---: |
| ![Fini — Cobranças](docs/screenshots/cobrancas.png) | ![Fini — Login](docs/screenshots/login.png) |

### Experiência Mobile / PWA (iPhone)
<p align="center">
  <img src="docs/screenshots/mobile.png" alt="Fini — Mobile / PWA" width="320" />
</p>

---

## O que o Fini faz

### Design **Lumen Obsidian Private** & Acessibilidade
- Interface em preto OLED (`#000000` / `#0A0A0A`) com fio de luz champagne (`#FFF6E8`) e contraste **WCAG AA**.
- Tipografia combinada: **Montserrat**, **Inter** e **JetBrains Mono** (`tabular-nums` para alinhamento perfeito de valores monetários).
- **Layout Mobile 100% alinhado**, com topo compacto em linha única e barra de navegação inferior fixa.
- **Modo Privacidade (`👁`)**: oculta instantaneamente saldos, valores e receitas na tela com um único toque.

### PWA Instalável (iOS e Android)
- Pronto para instalar na tela inicial como aplicativo nativo (`public/manifest.json`, `public/sw.js`, `public/apple-touch-icon.png` 180×180, `public/icon-192.png` e `public/icon-512.png`).
- Service Worker configurado para cachear **apenas assets estáticos** — rotas `/api/*` nunca são armazenadas em cache.
- Suporte a `viewport-fit=cover` e `safe-area-inset` para iPhone (notch/Dynamic Island e barra de gestos).

### Multi-Usuário com Bancos Isolados & Convites
- **Isolamento físico total:** cada usuário possui seu próprio banco SQLite (`data/users/<id>/fini.db`), impossibilitando vazamento ou mistura de dados entre contas.
- **Banco central leve (`data/master.db`):** armazena usuários (`scrypt`), convites com validade/revogação e credenciais de conexão/backup criptografadas em **AES-256-GCM** (`src/crypto.js`).
- **Acesso controlado por convite:** o administrador gera códigos ou links (`/?convite=FINI-XXXX-XXXX`) em **Configurações → Usuários & Convites**, podendo ativar/desativar contas sem enxergar nenhum dado financeiro alheio.
- **Onboarding guiado no primeiro acesso:** cada novo usuário escolhe entre conectar seu próprio **Meu Pluggy** (com passo a passo e botão **Testar conexão**) ou **Começar sem banco agora** (Cobranças, Investimentos e Manual).
- **Migração automática do legado:** na primeira execução multi-usuário, o banco legado (`fini.db`) e credenciais do `.env` são copiados com segurança via `VACUUM INTO` para `data/users/admin/fini.db` (o arquivo original é preservado intacto).

### Autenticação & Blindagem de Segurança
- Login por e-mail e senha (`src/auth.js`) com hash **`scrypt`** e comparação resistente a timing attacks (`timingSafeEqual`).
- Cookie de sessão **`fini_session`** assinado com **HMAC-SHA256** (`HttpOnly`, `SameSite=Lax`, `Secure`).
- Modo **fail-closed** (`APP_AUTH_REQUIRED=true`), bloqueando todas as rotas `/api/*` e downloads quando não autenticado.
- Rate-limit (`429`) contra força bruta após tentativas repetidas.
- Redirecionamento `301` de HTTP → HTTPS em produção, CORS restritivo, `X-Frame-Options: DENY`, `X-Robots-Tag: noindex, nofollow` e `public/robots.txt`.

### Visão Geral, Transações & Edição de Categorias
- Consolidação multi-bancos e multi-corretoras via Pluggy (Open Finance), com sincronização manual e automática diária às 03:00 (`node-cron`).
- Saldo consolidado com centavos, variação mensal, poupança acumulada, ranking de despesas, assinaturas recorrentes e insights do mês.
- Fallback inteligente na virada de ano para gráficos e indicadores.
- **Edição manual de categoria** em qualquer transação, com opção de criar regras **`"Aplicar sempre"`** (salvas em `tx_manual_overrides` e `tx_category_rules`, preservadas entre sincronizações).

### Faturas de Cartão
- Acompanhamento direto das **faturas abertas** por cartão, exibindo valor total, pagamento mínimo, fechamento e vencimento.
- *(A antiga aba de compras parceladas foi removida para manter a interface enxuta e focada no fluxo real de caixa.)*

### Investimentos, Operações & Proventos
- **Visão Geral**: patrimônio investido consolidado, alocação por classe de ativo e por instituição, além de gráfico de evolução patrimonial (`wealth_history`).
- **Operações & Preço Médio**: registro de compras e vendas com cálculo automático de **Preço Médio**, taxa de corretagem padrão XP e **Simulador de Venda** (lucro líquido e IR estimado). *(A antiga opção de restaurar planilha foi removida.)*
- **Proventos**: controle de dividendos, FIIs, JCP e aluguel (BTC), com **auto-importação da XP/Pluggy**, filtros padronizados por ano/tipo/ativo e cálculo de **Yield on Cost (YoC)** global e por papel.

### Cobranças & Controle de Clientes
- Gestão independente de contratos **recorrentes** e cobranças **avulsas**.
- Navegação rápida entre meses (`‹` / `›`), incluindo liberação antecipada de **janeiro do ano seguinte**.
- Barra de progresso mensal (recebido vs. esperado), status de pagamento (Pago, Pendente, Atrasado) e reajustes pontuais ou recorrentes.
- Botão **`± Ajuste`**: permite **somar extras** (serviços adicionais, horas extras) ou **subtrair descontos** por cliente e por mês.

### Backup em 2 Ambientes & Exportação CSV
- Snapshot consistente do SQLite via **`VACUUM INTO`** (seguro com `WAL` ativo), com verificação de integridade e retenção automática (`BACKUP_KEEP`).
- **Destino 1 — HD Local**: diretório configurável via `BACKUP_DIR_LOCAL`.
- **Destino 2 — Google Drive** (duas opções):
  - **Opção A (ZimaOS / Docker):** pasta local sincronizada/montada (`BACKUP_DIR_CLOUD`).
  - **Opção B (Hospedagem Web / cPanel):** envio automático via **Webhook Google Apps Script** (`scripts/gdrive-backup-webhook.gs`) usando `BACKUP_CLOUD_WEBHOOK_URL` e `BACKUP_CLOUD_WEBHOOK_TOKEN`.
- Download manual do arquivo `.db` e **exportação CSV** (UTF-8 com BOM, pronta para Excel) de transações, investimentos, proventos e cobranças.

### Performance & SQLite Nativo
- Utiliza **`node:sqlite`** nativo do **Node.js 24+**, dispensando compilação de módulos C++ nativos.
- Banco configurado em modo **`WAL`**, `synchronous = NORMAL`, `busy_timeout = 5000` e transações em lote para sincronizações rápidas e estáveis.

---

## Estrutura do Projeto

```text
fini/
├── .github/workflows/
│   └── docker-publish.yml          # Build & publish automático no GHCR
├── data/                           # Banco SQLite local (ignorado no Git)
├── docs/screenshots/               # Capturas de tela (dados fictícios)
│   ├── cobrancas.png
│   ├── investimentos.png
│   ├── login.png
│   ├── mobile.png
│   ├── proventos.png
│   └── visao-geral.png
├── public/
│   ├── apple-touch-icon.png        # Ícone iOS (180×180)
│   ├── favicon.svg
│   ├── icon-192.png                # Ícone PWA (192×192)
│   ├── icon-512.png                # Ícone PWA (512×512)
│   ├── index.html                  # SPA (Lumen Obsidian Private)
│   ├── manifest.json               # Manifesto PWA
│   ├── robots.txt                  # Bloqueio de indexação
│   └── sw.js                       # Service Worker (sem cache de /api/*)
├── scripts/
│   └── gdrive-backup-webhook.gs    # Webhook Apps Script para backup no Drive
├── src/
│   ├── analyze.js                  # Consultas, saldos, fluxo, faturas e rankings
│   ├── auth.js                     # Login, convites, scrypt, cookie HMAC e rate-limit
│   ├── backup.js                   # Backup dual isolado (VACUUM INTO) e CSV
│   ├── carteira.js                 # Operações, preço médio e simulador de venda
│   ├── categorizer.js              # Categorização automática de transações
│   ├── cobrancas.js                # Contratos, avulsos, extras/descontos (± Ajuste)
│   ├── crypto.js                   # Criptografia AES-256-GCM de credenciais
│   ├── db.js                       # Compatibilidade legada
│   ├── features.js                 # Orçamentos, patrimônio e regras manuais
│   ├── masterDb.js                 # Banco central (usuários, convites e migração)
│   ├── pluggy.js                   # Cliente Pluggy por usuário + teste de conexão
│   ├── proventos.js                # Proventos, auto-importação XP/Pluggy e YoC
│   ├── server.js                   # Servidor Fastify multi-usuário + Passenger
│   ├── sync.js                     # Sincronização isolada e preservação de overrides
│   ├── userDb.js                   # Gerenciador SQLite isolado por usuário (LRU)
│   └── usersRoutes.js              # Rotas /api/me/* e /api/admin/*
├── .dockerignore
├── .env.example                    # Modelo completo de variáveis de ambiente
├── .gitignore
├── docker-compose.yml              # Stack Fini + Watchtower
├── Dockerfile                      # Imagem Node 24 Alpine
├── LICENSE                         # MIT License (Gabriel Serpa)
├── package.json
└── README.md
```

---

## Como Instalar e Rodar

### Pré-requisitos
- **Node.js 24+** (obrigatório para o módulo nativo `node:sqlite`)
- Conta na [Pluggy](https://www.pluggy.ai/) com `PLUGGY_CLIENT_ID`, `PLUGGY_CLIENT_SECRET` e ao menos um `PLUGGY_ITEM_ID`

### 1. Rodando localmente

```bash
git clone https://github.com/serpa18/fini.git
cd fini
cp .env.example .env
npm install
npm start
```

Acesse `http://localhost:8181`.

Para gerar o hash de senha e o segredo de sessão usados em produção:

```bash
# Hash scrypt da sua senha de login
node -e 'console.log(require("./src/auth").hashPassword("SUA_SENHA_FORTE"))'

# Segredo HMAC-SHA256 (32 bytes hex)
node -e 'console.log(require("crypto").randomBytes(32).toString("hex"))'
```

---

### 2. Hospedagem Web / cPanel (CloudLinux + Phusion Passenger)

O `src/server.js` detecta automaticamente o ambiente **`PhusionPassenger`** e ajusta o `listen()`.

1. No cPanel, acesse **Setup Node.js App** e crie uma aplicação com:
   - **Node.js version:** `24.x`
   - **Application mode:** `Production`
   - **Application root:** pasta do projeto (ex.: `apps/fini`)
   - **Application startup file:** `src/server.js`
2. Configure o arquivo `.env` na raiz do app (usando os valores de `.env.example`), garantindo `APP_AUTH_REQUIRED=true` e `COOKIE_SECURE=true`.
3. Instale as dependências (`Run NPM Install` ou via SSH) e reinicie a aplicação.
4. Ative o **AutoSSL** no subdomínio para HTTPS automático.

**Backup no Google Drive via Webhook (cPanel / hospedagem compartilhada):**
1. Crie um novo projeto em [script.google.com](https://script.google.com/) e cole o conteúdo de [`scripts/gdrive-backup-webhook.gs`](./scripts/gdrive-backup-webhook.gs).
2. Configure a pasta de destino e o token secreto nas propriedades do script.
3. Implante como **App da Web** (`Executar como: Eu`, `Acesso: Qualquer pessoa`).
4. Preencha `BACKUP_CLOUD_WEBHOOK_URL` e `BACKUP_CLOUD_WEBHOOK_TOKEN` no `.env` do Fini.

---

### 3. Docker / ZimaOS + Atualização Automática (Watchtower)

Cada push na branch `main` dispara o workflow [`.github/workflows/docker-publish.yml`](./.github/workflows/docker-publish.yml), publicando a imagem em `ghcr.io/serpa18/fini:latest`.

1. Copie `.env.example` para `.env`, preencha as credenciais e ajuste os volumes locais (`ZIMA_BACKUP_LOCAL` e `ZIMA_BACKUP_GDRIVE`).
2. Suba a stack com Docker Compose:

```bash
docker compose up -d
```

O **Watchtower** incluído no `docker-compose.yml` verifica novas versões da imagem e atualiza o container automaticamente, preservando os dados montados em `/app/data` e os backups em `/app/backups`.

---

## Variáveis de Ambiente

Todas as opções disponíveis em [`.env.example`](./.env.example):

| Variável | Descrição |
| :--- | :--- |
| `PLUGGY_CLIENT_ID` | Client ID da sua aplicação Pluggy |
| `PLUGGY_CLIENT_SECRET` | Client Secret da sua aplicação Pluggy |
| `PLUGGY_ITEM_ID` | ID(s) das conexões bancárias separados por vírgula |
| `PLUGGY_ITEM_NAMES` | Nomes amigáveis das instituições (mesma ordem de `PLUGGY_ITEM_ID`) |
| `PORT` | Porta HTTP do servidor (padrão: `8181`) |
| `APP_USER_NAME` | Nome exibido no avatar/perfil da instância |
| `APP_AUTH_REQUIRED` | Exige login para acessar painel e APIs (`true` recomendado em produção) |
| `APP_AUTH_EMAIL` | E-mail autorizado a fazer login |
| `APP_AUTH_PASSWORD_HASH` | Hash `scrypt` gerado via `src/auth.js` |
| `APP_SESSION_SECRET` | Segredo HMAC (32+ bytes hex) para assinatura de cookies de sessão |
| `APP_MASTER_KEY` | Chave mestra AES-256-GCM para criptografar credenciais por usuário (opcional; padrão usa `APP_SESSION_SECRET`) |
| `COOKIE_SECURE` | Define flag `Secure` no cookie (`true` em produção com HTTPS) |
| `CORS_ORIGINS` | Lista opcional de origens permitidas em CORS (vazio = mesma origem) |
| `BACKUP_DIR_LOCAL` | Pasta do backup em HD local (padrão Docker: `/app/backups/local`) |
| `BACKUP_DIR_CLOUD` | Opção A: pasta montada do Google Drive (ex.: ZimaOS) |
| `BACKUP_CLOUD_WEBHOOK_URL` | Opção B: URL do Web App Google Apps Script (`scripts/gdrive-backup-webhook.gs`) |
| `BACKUP_CLOUD_WEBHOOK_TOKEN` | Token secreto para autenticar o envio ao webhook do Drive |
| `BACKUP_KEEP` | Quantidade de backups mantidos por ambiente (padrão: `15`) |
| `ZIMA_BACKUP_LOCAL` | Caminho real no host montado em `/app/backups/local` (Docker/ZimaOS) |
| `ZIMA_BACKUP_GDRIVE` | Caminho real no host montado em `/app/backups/gdrive` (Docker/ZimaOS) |

---

## Segurança e Dados Sensíveis

- O repositório **não armazena** banco de dados, credenciais ou backups (`.env`, `data/*.db*`, `backups/` e `node_modules/` estão no `.gitignore`).
- Nunca exponha uma instância pública com `APP_AUTH_REQUIRED=false`.
- Ao reportar problemas ou compartilhar prints, utilize dados fictícios.

---

## Licença

Distribuído sob a licença **MIT**. Copyright © 2026 **Gabriel Serpa**.
Consulte o arquivo [`LICENSE`](./LICENSE) para o texto completo.
