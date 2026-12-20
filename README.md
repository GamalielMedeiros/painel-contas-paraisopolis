# Contas Públicas de Paraisópolis

Painel das contas públicas de Paraisópolis-MG, atualizado automaticamente todos os dias.

**Painel:** https://gamalielmedeiros.github.io/painel-contas-paraisopolis/

## O que mostra

- Receita prevista x arrecadada, por origem e as maiores receitas
- Despesa por órgão, função, fonte de recurso e natureza (dotação, empenhado, liquidado, pago)
- O que foi lançado desde a atualização anterior
- Maiores fornecedores e credores
- Licitações, contratos do ano e contratos que vencem em 60 dias
- Diárias pagas
- Restos a pagar, repasses (duodécimo da Câmara) e emendas impositivas
- LRF: despesa com pessoal sobre a RCL (Executivo e Câmara), dívida e prazos de entrega ao SICONFI

Tudo separado entre **Prefeitura** e **SAAE**.

## De onde vêm os dados

- Dados abertos do [Portal da Transparência de Paraisópolis](https://portal.sgpcloud.net:9116/transparencia/) (sistema Fiorilli)
- API de dados abertos do [SICONFI – Tesouro Nacional](https://apidatalake.tesouro.gov.br/docs/siconfi/)

## Como funciona

| Arquivo | Função |
|---|---|
| `.github/workflows/atualizar.yml` | Roda todo dia às 06:17 (Brasília), coleta e publica |
| `coletor/coletar.mjs` | Baixa os dados das duas fontes |
| `coletor/agregar.mjs` | Monta os totais e listas do painel |
| `docs/index.html` | O painel |
| `docs/data/painel.json` | Dados do dia |
| `docs/data/historico.json` | Um registro por dia, para a evolução |
| `dados/estado.json` | Lançamentos já vistos, para saber o que é novo |

Para atualizar na hora: aba **Actions** → **Atualizar painel** → **Run workflow**.

Se o portal não responder, o painel mantém os dados do dia anterior e avisa no topo. O GitHub também manda um e-mail avisando da falha.
