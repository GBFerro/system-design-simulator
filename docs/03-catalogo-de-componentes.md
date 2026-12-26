# Spec 03: Catálogo de componentes e regras de aresta

Parte da [v2](00-visao-geral.md) · Fase 1 (CMP-03/04 na Fase 6) · Status: CMP-01, CMP-02 e regras de aresta implementados; CMP-03 substituído pelas tecnologias dos componentes (implementado, ver [Presets](#presets-cmp-03)); CMP-04 pendente

| Campo               | Valor                                                                                               |
| ------------------- | --------------------------------------------------------------------------------------------------- |
| Requisitos          | CMP-01 (P0), CMP-02 (P0), CMP-03 (P1), CMP-04 (P1), regras de aresta                                |
| Depende de          | Nada; é a base da [Spec 04](04-motor-de-simulacao.md)                                               |
| Consumida por       | 04 (motor), 05 (migração), 08 (chaos), 10 (preços)                                                  |
| Arquivos principais | `data/components.ts`, novo `domain/components/` (registry + schemas), `types/`, aba Props do painel |

## Objetivo

Trocar os três números fixos por nó (`maxQPS`, `latencyMs`, `replicas`) por um schema de parâmetros por tipo, que gera o formulário do painel, os defaults e os insumos do motor e do custo. Trocar o "fan-out 100% para cada filho" por uma regra de chamada em cada aresta.

## Requisitos

1. **CMP-01 (P0)** Cada tipo declara um schema de parâmetros (`ParamSpec[]`) que gera o formulário do painel e os valores default. Nada de formulário escrito à mão.
2. **CMP-02 (P0)** Os componentes atuais continuam (os ids são usados por `problems.ts`, `conceptLibrary.ts` e `learningPath.ts`). Novos: Client/Traffic Source, Worker Pool, WAF, Read Replica explícita, DLQ, Autoscaler.
3. **CMP-03 (P1)** Presets por tecnologia (Redis, Memcached, Postgres, DynamoDB, Kafka, RabbitMQ, SQS) que só preenchem defaults do schema. **Substituído** pela feature [tecnologias dos componentes](../.specs/features/component-technologies/spec.md) (TEC-01…TEC-51), que vai além de preencher defaults.
4. **CMP-04 (P1)** Componente custom com schema próprio (hoje só tem label, QPS e latência).

**Contagem atual:** `components.ts` tem hoje 36 ids (a spec original dizia 37 e o `CLAUDE.md` diz 30). Atualizar o `CLAUDE.md` junto com esta spec.

## Design

### `ParamSpec`

```ts
type ParamValue = number | string | boolean;

interface ParamSpec {
  key: string; // ex.: "instances", "hitRate", "ttlSec"
  label: string;
  kind: "number" | "percent" | "duration" | "enum" | "boolean";
  default: ParamValue;
  min?: number;
  max?: number;
  step?: number;
  unit?: string; // "ms", "rps", "s", "GB"
  options?: { value: string; label: string }[]; // kind = "enum"
  group?: "capacity" | "latency" | "resilience" | "advanced"; // preço não é param: fica no PricingSpec (Spec 10)
  help?: string; // uma linha, aparece como tooltip
  visibleIf?: (p: Record<string, ParamValue>) => boolean;
}

interface ComponentSchema {
  id: string; // mesmo id de components.ts
  params: ParamSpec[];
  pricing: PricingSpec; // ver Spec 10 (tabela em domain/components/pricing.ts)
  routing: RoutingKind; // ver Spec 04: "lb" | "service" | "cache" | "queue" | "rate-limiter" | "breaker" | "fixed"
}
```

- `ComponentNodeData` ganha `params: Record<string, ParamValue>`. Valores fora do schema são descartados e valores inválidos voltam ao default na validação.
- O painel Props renderiza por `group`, com os grupos `advanced` recolhidos.
- `maxQPS`, `latencyMs` e `replicas` viram params (`capacityPerInstance`, `serviceTimeMs`, `instances`), com migração na [Spec 05](05-persistencia-e-compartilhamento.md).

### Catálogo de parâmetros

| Tipo                       | Parâmetros principais                                                                                                                                           | Efeito na simulação                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Client / Traffic Source    | RPS base, padrão de carga, mix read/write, tipos de request                                                                                                     | Gera as chegadas (Poisson)                                                                               |
| DNS                        | TTL, disponibilidade                                                                                                                                            | Falha de DNS derruba 100% das chegadas novas                                                             |
| CDN                        | Hit rate de estáticos, latência de edge                                                                                                                         | Hit responde na edge; miss segue para a origem                                                           |
| Load Balancer              | Algoritmo (round robin, least connections, weighted, hash), health check (intervalo, falhas para marcar down)                                                   | Distribui entre instâncias saudáveis e demora o intervalo do health check para tirar uma instância morta |
| API Gateway / Rate Limiter | Limite por segundo, algoritmo (token bucket, sliding window), ação ao exceder (429 ou fila)                                                                     | Descarta ou atrasa o excedente                                                                           |
| App Server / Service       | Instâncias, concorrência por instância, service time (média e p99), timeout, retries (máx., backoff, jitter), autoscaling (min, max, utilização alvo, cooldown) | Fila M/M/c por instância; timeouts e retries geram carga extra                                           |
| Cache                      | Hit rate ou (keyspace, capacidade, TTL, LRU/LFU), write strategy (cache-aside, write-through, write-behind), proteção contra stampede                           | Miss vira chamada ao banco; o flush derruba o hit rate                                                   |
| SQL DB                     | Primary + N read replicas, pool de conexões, latência de read/write, capacidade de write, shards                                                                | Pool esgotado enfileira; writes só vão para o primary; replication lag                                   |
| NoSQL                      | Partições, replication factor, consistency level                                                                                                                | Hot partition limita o throughput                                                                        |
| Queue / Stream             | Partições, consumers, profundidade máx., retenção, DLQ, semântica (at-least-once, exactly-once)                                                                 | Absorve picos; lag = profundidade ÷ taxa de consumo                                                      |
| Worker Pool                | Concorrência, tempo de processamento                                                                                                                            | Consome a fila                                                                                           |
| Circuit Breaker            | Limiar de erro, tempo aberto, probes em half-open                                                                                                               | Abre e falha rápido em vez de esperar o timeout                                                          |
| Object Storage / Search    | Latência, throughput, shards/réplicas                                                                                                                           | Serviços com capacidade fixa                                                                             |

Os demais tipos atuais (service mesh, monitoring, graph DB, vector DB, etc.) começam com o schema genérico de "serviço de capacidade fixa" (instâncias, capacidade por instância, service time) e ganham parâmetros específicos quando fizer sentido.

### Regras de aresta

Cada aresta ganha, além de `label`, `protocol` e `async` (que já existem em `SerializedEdge.data`), uma regra. Desde o schema v3 ([fluxo da requisição](../.specs/features/request-flow/spec.md)), a regra é um **link com uma lista de chamadas**: o link guarda o que é da rede, e cada chamada guarda o que é de quem chama.

```ts
type EdgeCallKind = "always" | "reads" | "writes" | "fraction" | "on_miss" | "after_miss";

interface EdgeCall {
  kind: EdgeCallKind;
  fraction?: number; // 0–1, só para kind = "fraction"
  missOf?: string; // kind = "after_miss": id do nó do cache que a fonte chama antes
  step?: number; // 1..MAX_CALL_STEP; sem passo = implícito (callPlan)
  callsPerRequest: number; // default 1; 0 = link de controle
}

interface EdgeRule {
  calls: EdgeCall[]; // 1..MAX_EDGE_CALLS
  networkLatencyMs: number; // default por protocolo
  packetLoss: number; // 0–1, default 0
}
```

Isso substitui o "fan-out 100% para cada filho". O motor aplica as chamadas conforme o tipo do nó de origem ([Spec 04](04-motor-de-simulacao.md), roteamento). As condições:

- `always`: toda requisição; `reads`/`writes`: pelo mix de leitura; `fraction`: uma parcela fixa.
- `on_miss` (read-through, "miss do próprio cache"): só sai de um nó com `hitRate`, como CDN → origem.
- `after_miss` (look-aside, "leituras após miss em…"): as leituras que deram miss na chamada da mesma fonte ao cache `missOf`. Se a chamada ao cache falhar, conta como miss e a requisição não falha por causa do cache.

Os limites existem só como as constantes `MAX_EDGE_CALLS` (8) e `MAX_CALL_STEP` (20) de `domain/graph/edgeRules.ts`. A ordem das chamadas de um nó é resolvida só em `domain/graph/callPlan.ts`: sem passo explícito, as chamadas rodam em sequência na ordem das arestas; chamadas no mesmo passo rodam em paralelo.

**Defaults ao conectar:**

- Saída de Cache ou CDN → `on_miss` (read-through)
- Saída de LB → `always` (o LB divide por algoritmo, a regra da aresta não se aplica)
- Service → SQL DB com read replica: aresta para o primary `writes`, para a réplica `reads`
- Service → banco (SQL ou NoSQL) quando o serviço já chama um cache de forma síncrona → `[writes, after_miss(missOf: esse cache)]` (look-aside); com read replica, o banco fica só com `writes`
- Qualquer outro caso → `always`

O painel Props da aresta (`EdgeCallsForm`) edita as chamadas: condição, cache da chamada look-aside, passo e chamadas por requisição, além de adicionar e remover chamadas (uma aresta tem sempre ao menos uma). O menu de contexto ([Spec 02](02-editor-confiavel.md), CAN-04) edita uma aresta de uma chamada e, com mais de uma, leva ao painel.

### Novos componentes

| Id             | Tipo           | Observação                                                                                        |
| -------------- | -------------- | ------------------------------------------------------------------------------------------------- |
| `client`       | Traffic Source | Nó explícito de entrada; os designs sem ele continuam funcionando pela regra atual de entry point |
| `worker-pool`  | Worker Pool    | Consumidor de fila                                                                                |
| `waf`          | WAF            | Filtro com latência fixa e taxa de bloqueio                                                       |
| `read-replica` | Read Replica   | Recebe `reads`; tem replication lag                                                               |
| `dlq`          | DLQ            | Destino de mensagens que excederam as tentativas                                                  |
| `autoscaler`   | Autoscaler     | Controla `instances` dos nós ligados a ele                                                        |

Cada novo componente entra em `components.ts`, ganha entrada na Concept Library e ícone. Nenhuma solução de referência precisa usá-los na Fase 1.

### Presets (CMP-03)

**Status: substituído e implementado pelas tecnologias dos componentes** ([spec](../.specs/features/component-technologies/spec.md), [design](../.specs/features/component-technologies/design.md)). O preset de params que só preenchia defaults virou um parâmetro `technology` nos 10 tipos centrais (Load Balancer, API Gateway, SQL Database, Read Replica, NoSQL Database, Cache, Message Queue, Pub/Sub, Search, Object Storage), com `generic` ("Generic — custom numbers") como padrão do schema:

- **Dados:** `domain/components/technologies/` guarda cada tecnologia real (PostgreSQL, MySQL, Aurora PostgreSQL, DynamoDB, Cassandra, ScyllaDB, MongoDB, NLB, ALB, HAProxy, Envoy, AWS API Gateway, Kong, Redis, Memcached, Kafka, RabbitMQ, SQS Standard, SQS FIFO, SNS, OpenSearch, S3) com capacidade, tempo de serviço, classes de instância, preço, fonte citada (URL, ano), premissas de carga e o rótulo de evidência (measured, derived ou estimate).
- **Edição:** escolher a tecnologia ou a classe no Props grava o preset nos params (um passo de undo); "Reset to benchmark" volta aos números da tabela. A paleta e o Ctrl/Cmd+K listam as tecnologias; um nó criado pela entrada do tipo nasce com a tecnologia padrão dele.
- **Motor:** diferente do preset original, a tecnologia muda o comportamento, não só os números: primário de escrita no SQL, quorum e partição quente no NoSQL, partições de consumo do Kafka, fan-out de shards do OpenSearch, prefixos do S3 e cotas dos serviços gerenciados. Um nó `generic` dá o resultado de antes, bit a bit.
- **Custo:** `pricingOf` cobra a classe por instância-hora, ou leituras e escritas à parte num serviço gerenciado, sem multiplicar por `instances`.

As referências continuam em `generic`.

**Conjunto de réplicas (CAP).** Todo store de dados com tecnologia resolve dos params quantas cópias tem (`replicas`), quantas precisam estar em dia para atender uma leitura (`readQuorum`) ou uma escrita (`writeQuorum`) e se uma leitura pode vir de uma cópia atrasada (`eventualReads`), em `profile.ts`. É o que a falha **Replica loss** usa ([Spec 04](04-motor-de-simulacao.md)); o rótulo CP/AP não decide nada.

| Store (tecnologia)  | `replicas`                     | `readQuorum`                                     | `writeQuorum` | `eventualReads`          |
| ------------------- | ------------------------------ | ------------------------------------------------ | ------------- | ------------------------ |
| Cassandra, ScyllaDB | `min(RF, instances)`           | pelo `consistencyLevel` (ONE 1, QUORUM, ALL RF)  | igual         | só com `ONE`             |
| DynamoDB            | 3                              | 2 com leitura `strong`, senão 1                  | 2             | sem `strong`             |
| MongoDB             | membros por shard (`m`)        | 1 com `secondaryPreferred`, senão maioria de `m` | maioria       | com `secondaryPreferred` |
| SQL Database        | `instances`                    | 1                                                | 1             | não                      |
| Read Replica (SQL)  | `instances`                    | 1                                                | 1             | sim                      |
| Redis               | `instances`                    | 1                                                | 1             | sim                      |
| OpenSearch          | `min(instances, 1 + replicas)` | 1                                                | 1             | sim                      |
| S3                  | 3                              | 1                                                | 1             | não                      |

No MongoDB, `secondaryPreferred` só vale se há secundários. Memcached e `generic` não têm conjunto de réplicas.

### Custom (CMP-04)

O componente `custom` ganha um editor de schema simples: o usuário escolhe o `routing` e adiciona params de uma lista curta (capacidade, service time, instâncias, hit rate, error rate).

## Critérios de aceite

- [x] Todo id de `components.ts` tem schema com defaults válidos
- [x] O painel Props é gerado pelo schema; nenhum formulário por tipo escrito à mão
- [x] Os ids referenciados em `problems.ts`, `conceptLibrary.ts` e `learningPath.ts` continuam existindo
- [x] Toda aresta tem `EdgeRule` depois da migração ([Spec 05](05-persistencia-e-compartilhamento.md))
- [x] Cache → DB criado pela UI nasce com `on_miss` (read-through); o look-aside é Service → Cache `reads` + Service → DB `[writes, after_miss]`
- [x] Os 6 componentes novos aparecem na paleta com entrada na Concept Library

## Testes

- Vitest: cada schema valida seus próprios defaults; valor fora de `min`/`max` volta ao default
- Vitest: script que cruza os ids de `problems.ts`, `conceptLibrary.ts` e `learningPath.ts` com o registry
