# Hazel — servidor (Supabase)

Projeto Supabase `hazel` (região sa-east-1). Agentes em uma única Edge Function: `agentes`.

| Rota | Agente | O que faz |
|---|---|---|
| `POST /functions/v1/agentes/classificar` | Classificador | Lê título, descrição e foto do rótulo; devolve ONU, ANTT, ANAC, Correios, marketplaces e opções de envio |
| `POST /functions/v1/agentes/envio` | Envio | Correios, Loggi, transportadora habilitada, carga aérea; quantidade limitada e PE 188 |
| `POST /functions/v1/agentes/marketplace` | Marketplace | Política do Mercado Livre e da Shopee por categoria |
| `POST /functions/v1/agentes/regras` | Regras | Confere fontes oficiais e registra mudanças para revisão humana |

Base regulatória: tabelas `antt_relacao` (2.858 linhas da Relação da Resolução ANTT 5.998/2022), `categorias` (30 categorias de e-commerce) e `regras`. Dados em `dados/`.

A IA (Anthropic) entra quando o segredo `ANTHROPIC_API_KEY` estiver configurado em Edge Functions → Secrets. Sem ele, o classificador funciona só por regras.

Regras e categorias ficam em `rascunho` até aprovação humana. O expedidor continua responsável pela declaração.
