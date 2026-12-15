# Arquitetura e direção visual

## Stack e limites

O projeto usa React 19, TypeScript, Vite, Tailwind 4, tRPC 11, Drizzle ORM e MySQL/TiDB. A integração Meta Graph API e a agregação de métricas ficam no servidor; a página principal consome um `DashboardSnapshot` e renderiza estados live ou snapshot. Alterações desta etapa são de apresentação e agregação local da árvore, sem mudar o contrato da API.

## Integração Meta Leads Ads

- `server/metaLeads.ts` centraliza OAuth, inspeção `debug_token`, troca/criptografia de tokens, assinatura de páginas para `leadgen`, sincronização paginada da Graph API, fila durável autenticada do Webhook, campos/mapeamentos e persistência de leads.
- As rotas Express de OAuth e Webhook são registradas no container; o corpo bruto é preservado para validar `X-Hub-Signature-256`. O fluxo OAuth usa `state` descartável e `appsecret_proof` nas chamadas Graph autenticadas. Webhooks verificados são persistidos em `meta_lead_webhook_jobs` antes do HTTP 200 e processados por worker reativável, com lease, idempotência e retry/backoff.
- As migrações aditivas `0004_leads_ads_integration.sql` a `0007_meta_lead_webhook_jobs.sql` criam integração, histórico e fila sem apagar dados anteriores; `pnpm db:migrate`/`pnpm db:push` apenas aplicam migrações registradas e não tentam regenerar o histórico manual sem snapshots. Não há expiração automática nem limite artificial de quantidade para leads persistidos. A consulta da interface aplica paginação `LIMIT/OFFSET` e informa o total.
- `client/src/pages/MetaLeadsView.tsx` reúne Base de leads, Campos personalizados e Páginas conectadas. Selecionar uma Página abre drawer com seus formulários, estado de mapeamento e ação “Combinar campos”; abrir o nome de um lead registra a consulta e revela seus campos, e o status pode ser atualizado para acompanhar atendimento e conversão.
- O OAuth usa Facebook Login for Business (`config_id` em segredo de produção; sem `scope` concorrente) e solicita permissões de leitura, incluindo `ads_read` e `business_management`, somente no fallback padrão. O token é inspecionado após a troca e a tela informa escopos ausentes. A descoberta percorre cursors com validação de host, proteção contra ciclo e retry para respostas transitórias; consulta edges de portfólio `owned_pages`/`client_pages` e de contas de anúncios quando acessíveis, além das listas diretas. Falhas de edges são isoladas para uma permissão ausente em contas de anúncios não impedir a descoberta de Páginas. Os ativos são deduplicados por ID e persistidos antes da inscrição de Webhooks/sincronização de formulários com concorrência limitada. O callback e a tela mostram contagens descobertas/salvas e diagnósticos; a quantidade disponível continua dependente dos ativos e permissões concedidos pela Meta. A página de Páginas também informa redirect URI OAuth, callback de Webhook e token de verificação, que o operador cadastra no Meta Developers com `Page / leadgen` habilitado.
- App ID e App Secret podem ser substituídos em Configurações com senha administrativa armazenada como segredo de servidor. O App Secret é cifrado na tabela `meta_api_settings`, nunca retorna ao browser; as credenciais de banco têm prioridade sobre o fallback de ambiente.
- Tokens de usuário/página são cifrados antes da persistência e não devem ser enviados à interface.
- `contactKey` é um HMAC do e-mail normalizado, nunca o e-mail em claro; a timeline reúne eventos por contato, mantendo uma linha independente por ID de lead Meta e evento `received` único por submissão.
- A publicação encaminha as rotas ao container Express, que serve tanto os arquivos React compilados quanto APIs/OAuth/Webhooks; `/_app/health` fornece prontidão JSON não autenticada.

## Design

**Movimento:** dashboard de operações futurista, com linguagem de centro de comando e baixa luminosidade.

**Princípios:** densidade informativa controlada; hierarquia visual clara; acentos ciano/violeta para estado e foco; interações compactas e reversíveis.

**Paleta:** fundo azul-noturno quase preto para reduzir ruído em análises longas; violeta sinaliza controle e estrutura; ciano sinaliza dados live e navegação; âmbar marca atenção.

**Layout:** composição assimétrica de painéis, barra lateral fixa e tabelas densas. A página de anúncios usa uma tabela única com linhas em árvore, evitando duplicar colunas e mantendo comparação direta entre níveis.

**Elementos de assinatura:** marca em raio, bordas finas luminosas, badges de estado e indentação com trilha vertical/horizontal para comunicar a cascata Campanha → Conjunto → Anúncio.

**Interação:** expandir/recolher revela progressivamente o detalhe; busca, ordenação e filtros permanecem globais; o arraste horizontal é explícito para preservar a interação existente.

**Tipografia:** Space Grotesk para títulos e números; DM Sans para interface, tabelas e microcopy.

**Essência:** um centro de comando preciso para gestores de tráfego explicarem performance a clientes. Personalidade: analítico, futurista e confiável.

**Voz:** objetiva, operacional e sem prometer além dos dados retornados pela Meta. Exemplos: “Desça um nível para localizar o criativo” e “Totais consolidados do agrupamento selecionado”.

**Marca:** wordmark `commandcenter` com raio luminoso como sinal de ativação.
