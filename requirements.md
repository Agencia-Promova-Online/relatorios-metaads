# Requisitos do Meta Ads Command Center

## Produto

- Exibir métricas de contas Meta Ads com filtros por conta e período, incluindo período personalizado.
- Manter a leitura alinhada ao Ads Manager: janela de atribuição `1d_click`, Resultados exclusivamente como conversões de formulário e Conversas iniciadas em métrica independente.
- Permitir análise de campanhas, conjuntos e anúncios com métricas de investimento, entrega, cliques, CTR, resultados, conversas e custo.
- Na página Anúncios, organizar os dados em cascata semelhante ao Gerenciador de Anúncios: nível 1 Campanha, nível 2 Conjunto, nível 3 Anúncio. Cada nível deve poder ser expandido e recolhido, mostrando os totais consolidados do respectivo agrupamento.
- Preservar busca geral, filtros por coluna, ordenação, rolagem horizontal por arraste e preview do criativo na página Anúncios.
- Remover o card ROAS da visão geral. Relatórios PDF não devem conter ROAS; CSV, tabelas e visões existentes preservam apenas o que já é suportado pela interface.
- Permitir alternar o cálculo de Custo por Resultado entre Resultados e Conversas iniciadas.
- Disponibilizar sincronização Meta Graph API, status/última sincronização, atualização automática, recomendações de IA e links compartilhados somente leitura com contas autorizadas.

## Meta Leads Ads

- Oferecer áreas para Base de leads, Campos personalizados e Páginas conectadas; o mapeamento Meta → CRM deve ficar junto à lista de Páginas, aberto em painel lateral ao selecionar uma Página.
- Em cada Página conectada, listar seus formulários com estado “Configurado” ou “Não configurado” e ação “Combinar campos” para mapear perguntas aos campos personalizados; permitir sincronizar leads por formulário.
- Conectar páginas pelo fluxo OAuth com ação “Conectar Página”. Usar Facebook Login for Business com `config_id` configurado no servidor e permissões de integração (incluindo `business_management`) definidas no Meta Developers. Sem configuração Business, o fallback OAuth deve solicitar apenas escopos de leitura necessários. Inspecionar o token com `debug_token`, confirmar App ID/validade e exibir permissões e erros de descoberta sem expor tokens. Descobrir ativos via paginação em `me/accounts`, `me/adaccounts` e, quando disponíveis, `me/businesses/{id}/owned_pages`, `client_pages`, `owned_ad_accounts` e `client_ad_accounts`; enviar `appsecret_proof` nas chamadas Graph, deduplicar por ID, persistir antes de sincronizações lentas e exibir contagens descobertas/salvas/falhas. A autorização Meta controla quais ativos ficam acessíveis; nunca afirmar descoberta integral se a API não os retornar.
- Receber novos leads por Webhook `Page / leadgen`, validar a assinatura HMAC `X-Hub-Signature-256`, persistir cada evento em uma fila SQL durável antes de responder `200`, e processar com retry/backoff mesmo após reinicialização do container. Deduplicar entregas pelo par Página/ID do lead e deduplicar persistência/evento pelo ID do lead Meta; IDs distintos devem permanecer como submissões separadas mesmo quando compartilham e-mail, preservando formulário, campos cifrados e horário de conversão fornecido pela Meta no histórico.
- Centralizar os leads recebidos no banco sem expiração ou limite artificial de quantidade; não aplicar política automática de retenção ou descarte. A lista deve ser paginada e oferecer total armazenado e busca.
- Permitir acompanhar o histórico/detalhes do lead, registrar abertura e atualizar status de atendimento/conversão.
- Permitir criar campos personalizados e mapear as perguntas dos formulários Meta para esses campos.
- Exibir as URLs e o token de verificação necessários para cadastrar OAuth e Webhook no Meta Developers.

## Dependências operacionais externas

- Registrar a URI de retorno OAuth e o callback/token do Webhook nas configurações da aplicação Meta, habilitar `Page / leadgen` e obter permissões/revisões que a Meta exigir para as páginas em questão.
- A conexão real e a confirmação de eventos dependem da autorização de uma conta Facebook com acesso às páginas e da configuração dessas opções no Meta Developers.

## Segurança e acesso

- Tokens de acesso Meta devem permanecer criptografados no banco; segredos de aplicação e chaves devem ser lidos da configuração segura do servidor e nunca expostos em respostas da aplicação.
- Permitir atualizar App ID e App Secret pela área protegida de Configurações mediante senha administrativa; mostrar App ID ativo, manter App Secret sempre mascarado, cifrá-lo no banco e nunca retorná-lo ao navegador.
- Usar `state` OAuth de uso único, `appsecret_proof` nas chamadas Graph quando aplicável e validar a assinatura dos Webhooks antes de enfileirar notificações.
- Links compartilhados devem limitar contas autorizadas e expor somente a visualização configurada.
