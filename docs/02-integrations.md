# Integrations

Date: 2026-12-09
Purpose: one matrix for every integration, internal and external, with a single owner and an explicit contract.

## 1. Integration taxonomy

| Type | Direction | Transport | Owner | Use |
|---|---|---|---|---|
| Kernel port | module to module, in process | typed function call | provider module | consistent reads and writes inside a transaction |
| Domain event | module to module, in process | typed event bus | producer module | notification fan-out after a state change, never a durable write |
| Outbox delivery | app to external | HTTP or SMTP, retried | Core | anything that must survive a restart |
| Inbound module API | external to app | HTTPS, API key | Core auth plus module handler | n8n, marketplace pushes, external forms |
| Outbound webhook | app to client | HTTPS with HMAC | Core | client's own n8n or scripts |
| UI manifest | module to shell | data only | module | nav, pages, permissions, widgets |
| Provider adapter | app to provider | HTTPS | Core | WhatsApp, payments, marketplaces, social, LLM |

Rules:

- A module never calls an external API directly. It calls a Core adapter.
- A module never reads another module's table. It calls a port.
- A module never sends a message itself. It composes content and calls the messaging port.
- External writes require an idempotency key.

## 2. Internal port matrix

Ports are interfaces declared in the kernel. The provider module implements them. Missing provider binds a null adapter.

| Port | Provider | Consumers | Purpose | Null behavior |
|---|---|---|---|---|
| `CatalogPort` | Core | WH, SL, PR, CT | read products, price, HPP, unit, active flag | not applicable, Core always installed |
| `PartyPort` | Core | SL, CM, CB, WH | resolve, create, normalize parties | not applicable |
| `PartyMergePort` | every module that stores `party_id` | Core | repoint a module's own party references during a merge | not called, the module has no party references |
| `StockPort` | Warehouse | SL, PR, CB | availability, reserve, release, consume, receive | `{ ok: false, reason: 'unavailable' }`, writes recorded as `unverified` |
| `LocationPort` | Warehouse | SL, PR, CB | default and active stock locations | `{ ok: false, reason: 'unavailable' }`, consumer skips stock and degrades |
| `OrderPort` | Sales | CB, CM | order status, history, totals by party | `{ ok: false, reason: 'unavailable' }`, chatbot says lookup is off |
| `ConversationPort` | Chatbot | CM | conversations and transcript links by party | `{ ok: false, reason: 'unavailable' }`, CRM timeline omits chat |
| `MessagingPort` | Core | CB, SL, CM, WH | send text, template, media; delivery status | queued in outbox, marked `no_transport` |
| `AiPort` | Core | CB, CT | prompt execution with context and limits | `{ ok: false, reason: 'disabled' }`, features fall back to rules |
| `PaymentPort` | Core adapter | SL | create charge, verify callback, refund | `{ ok: false, reason: 'manual_only' }`, proof upload remains |
| `SchedulerPort` | Core | CT, CM, WH, SL | register, cancel, list jobs | not applicable |
| `AuditPort` | Core | all | append audit entry | not applicable |
| `FilePort` | Core | CT, PR, SL, CB | store, retrieve, sign access | not applicable |
| `NotificationPort` | Core | all | owner alerts over the messaging transport | no in-app inbox; alert is skipped when transport is unavailable |
| `SearchPort` | Core shell | all | global search provider registry | shell hides search |
| `NumberingPort` | Core | SL, WH, PR | sequential document numbers | not applicable |
| `ExportPort` | Core | all | portable export of a module's data. Installed with the export add-on | not applicable |

Every mutating port takes `tx: Tx` as its last argument and joins the caller's transaction. Read ports do not take a handle.

```ts
type PortResult<T> =
  | { ok: true; data: T }
  | { ok: false; reason: 'unavailable' | 'disabled' | 'manual_only' | 'conflict'; message?: string };

interface StockPort {
  getAvailability(productId: string, locationId: string): Promise<PortResult<{
    onHand: number; reserved: number; available: number;
  }>>;
  reserve(input: {
    refType: 'sales_order' | 'production_batch';
    refId: string; locationId: string;
    items: Array<{ productId: string; qty: number }>;
    idempotencyKey: string;
  }, tx: Tx): Promise<PortResult<{ reservationId: string }>>;
  release(reservationId: string, tx: Tx): Promise<PortResult<void>>;
  consume(reservationId: string, tx: Tx): Promise<PortResult<void>>;
  receive(input: {
    productId: string; locationId: string; qty: number; reason: string;
    refType: string; refId: string; idempotencyKey: string;
  }, tx: Tx): Promise<PortResult<void>>;
}

interface LocationPort {
  default(): Promise<PortResult<{ locationId: string; name: string }>>;
  list(): Promise<PortResult<Array<{ locationId: string; name: string; active: boolean }>>>;
}

interface PartyMergePort {
  // Updates only this module's rows. Idempotent: running twice is safe.
  repoint(fromPartyId: string, toPartyId: string, tx: Tx): Promise<void>;
}

interface OrderPort {
  getStatus(orderId: string): Promise<PortResult<{
    status: string; paid: boolean; fulfilled: boolean;
    total: number; updatedAt: string;
  }>>;
  listByParty(partyId: string, limit: number): Promise<PortResult<Array<{
    orderId: string; status: string; total: number; createdAt: string;
  }>>>;
}
```

## 3. Event catalog

Events are post-commit notifications, not the source of truth. Tables remain the record. Internal events are at-most-once: a handler that misses one loses nothing durable, because everything it would update is derived from a table through a port. There is no internal dedupe requirement. Dedupe applies only to inbound webhooks and outbox delivery.

| Event | Producer | Consumers | Emitted | Delivery |
|---|---|---|---|---|
| `core.module.installed` | Core | shell, dashboard | after migrations | in process |
| `core.backup.completed` | Core | owner alert, health | after backup job | in process plus outbox |
| `core.integration.degraded` | Core | owner alert, health | after adapter failure threshold | in process plus outbox |
| `core.party.merged` | Core | shell, dashboard | after merge commit, informational only | in process |
| `sales.order.created` | Sales | dashboard | after commit | in process |
| `sales.order.confirmed` | Sales | dashboard, chatbot | after commit | in process |
| `sales.order.paid` | Sales | dashboard, CRM refresh | after commit | in process |
| `sales.order.fulfilled` | Sales | dashboard | after commit | in process |
| `sales.order.cancelled` | Sales | dashboard | after commit | in process |
| `warehouse.stock.low` | Warehouse | owner alert | after commit | in process plus outbox |
| `warehouse.stock.adjusted` | Warehouse | dashboard | after commit | in process |
| `warehouse.stock.received` | Warehouse | dashboard | after commit | in process |
| `production.batch.started` | Production | dashboard | after commit | in process |
| `production.stage.changed` | Production | dashboard | after commit | in process |
| `production.batch.completed` | Production | dashboard, Sales margin refresh | after commit | in process |
| `content.post.scheduled` | Content | scheduler, dashboard | after commit | in process |
| `content.post.published` | Content | dashboard | after provider success | in process |
| `content.post.failed` | Content | owner alert | after retry exhaustion | in process plus outbox |
| `crm.stage.changed` | CRM | dashboard | after commit | in process |
| `crm.task.due` | CRM | owner alert | at due time | in process plus outbox |
| `chatbot.handoff.requested` | Chatbot | owner alert, CRM refresh | after commit | in process plus outbox |
| `chatbot.conversation.resolved` | Chatbot | dashboard | after commit | in process |

Consumers do not write business records from an event. A consumer either invalidates a view, or refreshes a projection it can rebuild from a port. Two consequences worth stating:

- CRM total spend and order count are computed from `OrderPort.listByParty`, not accumulated from `sales.order.paid`.
- CRM timeline entries come from `OrderPort`, `ConversationPort`, and CRM's own `crm_interactions`, not from events.

External-facing events (outbound webhooks to the client's n8n) keep at-least-once delivery with retry, because there the client's own automation depends on it. Internal events carry no such promise.

Payload rules:

- Always include `eventId`, `occurredAt`, `actorUserId`, `moduleId`, `version`.
- Never include full child records. Include IDs and the minimum fields consumers need.
- Never include secrets or provider tokens.
- Events carry no data a consumer cannot re-read from its owning port.

## 4. Unified external integration matrix

| Integration | Direction | Owner | Consumed by | Contract | Failure handling | Phase |
|---|---|---|---|---|---|---|
| WhatsApp Cloud API (Meta) | inbound webhook, outbound send | Core adapter | CB, SL, CM, WH alerts | verify token, message events, status callbacks, templates | outbox retry, dead letter, health degraded | P1 |
| Telegram Bot API | inbound webhook, outbound send | Core adapter | CB, owner alerts | bot token, webhook secret header | outbox retry | P3 |
| Email SMTP | outbound | Core adapter | CR, SL, CM | provider credentials, template | outbox retry | P3 |
| n8n | inbound and outbound | Core | any module via events | header auth or HMAC, JSON payload | retry, dead letter, manual replay | P1 |
| Midtrans Snap or Xendit | outbound charge, inbound callback | Core adapter | SL | server key, notification signature verification | callback idempotency, manual reconcile | P2 |
| Shopee Open Platform | inbound push, pull orders | Core adapter | SL | partner credentials, signed requests, order push | dedupe by order id, retry pull | P2 |
| TikTok Shop Partner API | inbound webhook, pull orders | Core adapter | SL | app credentials, webhook signature, Events API | dedupe, retry pull | P3 |
| Instagram Graph API | outbound publish, insights | Core adapter | CT | business account, container then publish, insights | retry, failure reason stored | P2 |
| TikTok Content Posting API | outbound publish | Core adapter | CT | app credentials, upload then publish | retry, failure reason | P3 |
| LLM provider, OpenAI-compatible | outbound | Core AI gateway | CB, CT | base URL, key, model, timeout, token budget | fallback to rules, usage log | P2 |
| Google Sheets | outbound export | Core adapter | CR, SL reports | service account or OAuth | manual retry | P3 |
| Object storage or local disk | outbound and inbound | Core storage | CT, SL, CB, PR | volume plus optional S3-compatible target | local first, remote optional | P1 |
| Backup target | outbound | Core | ops | rsync or S3-compatible | alert on failure | P1 |

Provider notes, verified against provider documentation during research, to be re-verified at implementation time:

- WhatsApp Cloud API: a customer message opens a 24-hour service window during which free-form replies are allowed. Outside it, only approved template messages may be sent. This directly constrains CB-03 and CM-10. Sources: `stackbridgelab.com/resources/whatsapp-cloud-api-explained`, `my.mozout.com/knowledgebase/3084`, `convia.id/blog/cara-menggunakan-whatsapp-cloud-api-customer-service`.
- Shopee Open Platform: order changes arrive as push notifications, and orders can also be pulled with `v2.order.get_order_list`. Sources: `open.shopee.com/developer-guide/18`, `open.shopee.com/documents/v2/v2.order.get_order_list`.
- TikTok Shop: webhooks plus an Events API for shop-level configuration; orders are available through the Orders API. Sources: `partner.tiktokshop.com/docv2/page/configuration-guide`, `partner.tiktokshop.com/doc/faqs/7174708423559354882`, `partner.tiktokshop.com/docv2/page/650b1b4bbace3e02b76d1011`.
- n8n Webhook node supports Basic, Header, JWT, and n8n user auth. Source: `docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook`.
- Midtrans Snap and Xendit both expose hosted checkout or invoice APIs with server-side callbacks. Sources: `snap-docs.midtrans.com`, `xendit.github.io/apireference`, `github.com/imrenagi/go-payment`.

## 5. Inbound API conventions

All module APIs share one shape.

```
POST /api/v1/<module>/<resource>
GET  /api/v1/<module>/<resource>
POST /api/v1/webhooks/<provider>
```

| Concern | Rule |
|---|---|
| Authentication | `X-API-Key`, scoped to one module, hashed at rest in `core_api_keys` |
| Idempotency | `Idempotency-Key` required on POST; stored in `core_webhooks_in` with the response |
| Validation | schema validation at the edge, typed errors |
| Errors | `{ error: { code, message, details? } }`, HTTP status meaningful |
| Rate limit | per key, per IP, 429 with `Retry-After` |
| Audit | every write records actor, key id, source IP |
| Versioning | path version `v1`, additive changes only within a version |

Provider callbacks are handled by Core, verified, normalized, and then dispatched to the owning module as an internal event or port call. A module never parses a provider payload.

## 6. Outbound webhook contract

```
POST <client url>
Headers:
  X-Taktis-Event: sales.order.confirmed
  X-Taktis-Event-Id: evt_01J...
  X-Taktis-Timestamp: 1765...
  X-Taktis-Signature: sha256=<hmac of timestamp + "." + body>
Body: { eventId, event, version, occurredAt, data }
```

| Concern | Rule |
|---|---|
| Signing | HMAC-SHA256 with the client's webhook secret, timestamp included to prevent replay |
| Retry | 5 attempts, exponential backoff, then dead letter |
| Replay | manual replay from the admin UI |
| Ordering | not guaranteed across events, guaranteed per aggregate id |
| Timeout | 10 seconds per attempt |

## 7. n8n boundary

n8n is the client's automation tool, not TAKTIS internals.

| TAKTIS does | n8n does |
|---|---|
| emits business events | routes them to client tools |
| exposes authenticated module APIs | calls them to create or update records |
| owns stock, orders, customers | owns arbitrary third-party glue |
| guarantees event delivery to the webhook | guarantees its own workflow execution |

Do not build workflow editing inside TAKTIS. Do not let n8n write directly to the database. It uses the API.

## 8. Sequences

### Order confirmation

```
Sales.confirm(orderId)
  begin transaction (tx)
  CatalogPort.price(items)
  StockPort.reserve(ref=sales_order, locationId, idempotency=orderId, tx)
  write order status, payment expectation
  write outbox(whatsapp confirmation)
  commit
  emit sales.order.confirmed
    Core: dashboard invalidation
    Chatbot: status answer cache refresh
  worker: deliver whatsapp, mark outbox
```

### Inbound WhatsApp question

```
Meta -> Core /api/v1/webhooks/whatsapp (verify signature)
Core normalizes, dedupes on message id
Core -> Chatbot.handleInbound(message)
  PartyPort.resolve(channel handle)
  FAQ match, then OrderPort or StockPort for business answers
  reply composed
Core MessagingPort.sendText within 24h window
if no confident answer: chatbot.handoff.requested -> NotificationPort
```

### Marketplace order

```
Shopee push -> Core adapter (verify, normalize)
Core dedupe by marketplace order id
Sales.ingestOrder(...) -> SL-01 with source=shopee
StockPort.reserve
outbox(owner alert)
```

### Content publish

```
Scheduler fires CT job
Content marks post due
Core adapter publishes to provider
Content stores provider id, status, failure reason
emit content.post.published or content.post.failed
```

## 9. Integration anti-patterns

| Anti-pattern | Why it breaks | Correct approach |
|---|---|---|
| Module calls Meta or Midtrans directly | credentials duplicated, no shared retry, no audit | Core adapter |
| n8n writes to SQLite | bypasses invariants, corrupts stock and margins | authenticated module API |
| Chatbot reads `sales_orders` table | schema coupling, breaks when sales absent | `OrderPort` |
| Sales stores customer name and phone as the key | duplicate customers, broken history | `party_id` from Core |
| Sending WhatsApp inside the DB transaction | provider latency holds locks, partial failure | outbox |
| Trusting provider callback without signature check | forged payments and forged orders | verify in Core adapter |
| One global webhook URL per client for everything | no routing, no retry isolation | per-event subscriptions with dead letter |
| Event as source of truth | lost events lose data | table is truth, event is notification |
| Writing a business record inside an event handler | an at-most-once miss leaves the record wrong with no retry | derive it from the owning port, or write it in the producing transaction |
| Storing `location_name` on orders or posts | rename or new location breaks history | store `location_id`, resolve through the port |
