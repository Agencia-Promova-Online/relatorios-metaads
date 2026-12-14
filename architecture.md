# Arquitetura e direção visual

## Stack e limites

O projeto usa React 19, TypeScript, Vite, Tailwind 4, tRPC 11, Drizzle ORM e MySQL/TiDB. A integração Meta Graph API e a agregação de métricas ficam no servidor; a página principal consome um `DashboardSnapshot` e renderiza estados live ou snapshot. Alterações desta etapa são de apresentação e agregação local da árvore, sem mudar o contrato da API.

## Integração Meta Leads Ads

- `server/metaLeads.ts` centraliza OAuth, troca/criptografia de tokens, assinatura de páginas para `leadgen`, sincronização paginada da Graph API, processamento autenticado do Webhook, campos/mapeamentos e persistência de leads.
- As rotas Express de OAuth e Webhook são registradas no servidor; o corpo bruto é preservado para validar `X-Hub-Signature-256`. O fluxo OAuth usa `state` descartável para impedir reutilização.
- A migração `drizzle/0004_leads_ads_integration.sql` cria as tabelas de integração sem apagar dados anteriores. Não há expiração automática nem limite artificial de quantidade para leads persistidos. A consulta da interface aplica paginação `LIMIT/OFFSET` e informa o total.
- `client/src/pages/MetaLeadsView.tsx` reúne Base de leads, Campos personalizados e Páginas conectadas. Selecionar uma Página abre drawer com seus formulários, estado de mapeamento e ação “Combinar campos”; abrir o nome de um lead registra a consulta e revela seus campos, e o status pode ser atualizado para acompanhar atendimento e conversão.
- O OAuth usa Facebook Login for Business (`config_id` em segredo de produção; sem `scope` concorrente) e solicita `business_management` somente no fallback padrão. A descoberta percorre cursors com validação de host, proteção contra ciclo e retry para respostas transitórias; consulta edges de portfólio `owned_pages`/`client_pages` e de contas de anúncios quando acessíveis, além das listas diretas. Os ativos são deduplicados por ID e persistidos antes da inscrição de Webhooks/sincronização de formulários com concorrência limitada. O callback e a tela mostram contagens descobertas, salvas e falhas; a quantidade disponível continua dependente dos ativos e permissões concedidos pela Meta. A página de Páginas também informa redirect URI OAuth, callback de Webhook e token de verificação, que o operador cadastra no Meta Developers com `Page / leadgen` habilitado.
- App ID e App Secret podem ser substituídos em Configurações com senha administrativa armazenada como segredo de servidor. O App Secret é cifrado na tabela `meta_api_settings`, nunca retorna ao browser; as credenciais de banco têm prioridade sobre o fallback de ambiente.
- Tokens de usuário/página são cifrados antes da persistência e não devem ser enviados à interface.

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
