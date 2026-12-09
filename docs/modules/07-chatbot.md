# Module 07: AI Chatbot and Service

Sellable independently.

## Purpose

Answers customer questions on WhatsApp, uses business data through ports, and hands off to a human when it cannot answer. Stores conversations and the FAQ knowledge base. Sends through Core transport. Does not own catalog, orders, or customer identity.

## Position

| Property | Value |
|---|---|
| Hard dependency | Core |
| Provides | `ConversationPort`, `PartyMergePort` |
| Consumed by | CRM (timeline links) |
| Optional | Sales for order status, Warehouse for stock answers, Core AI gateway for language answers |
| Sellable | yes |

## Owns

- channel connection and webhook state
- conversations and messages
- FAQ knowledge base
- intent matching and confidence
- canned replies
- human handoff and assignment
- unknown-question capture
- inbox header counts
- rate limiting per conversation

## Does not own

- product catalog or stock quantity (Core, Warehouse)
- order state or payment state (Sales)
- customer identity, profile, stage, spend (Core, CRM)
- WhatsApp transport code (Core), Telegram and other channels later
- AI provider keys and usage limits (Core)
- content posts or publishing (Content)
- full service desk ticketing with SLAs across teams (out of scope)

## Tables

| Table | Purpose |
|---|---|
| `bot_channels` | channel type, account ref, status, webhook secret ref |
| `bot_conversations` | channel id, party id nullable, customer handle, status, assigned user, last message at, service window ends at |
| `bot_messages` | conversation id, direction, sender type, body, provider message id, status, time |
| `bot_faqs` | question pattern, variants, answer, tags, active, hit count |
| `bot_faq_variants` | faq id, pattern. Unique per faq and pattern |
| `bot_unknown_questions` | conversation id nullable, question, normalized unique, count, status open or converted or dismissed, faq id, first and last seen at |
| `bot_rate_limits` | one row per conversation: tokens, blocked until, violations, updated at |
| `bot_canned_replies` | shortcut, body, tags |

Add-on tables, applied only when licensed:

| Table | Arrives with |
|---|---|
| `bot_llm_runs` | LLM answer add-on. Conversation id, question, mode answer or handoff, confidence, source, created at |

## Features

| ID | Feature | Phase | Acceptance |
|---|---|---|---|
| CB-01 | WhatsApp channel | P1 | Connect a number through the TAKTIS Meta app, verify the webhook token, receive messages, store provider message id, ignore duplicates |
| CB-02 | Conversation threads | P1 | One thread per handle and channel, status bot, needs human, resolved. Reopening a resolved thread creates a new open state, not a new thread |
| CB-03 | Message and agent reply | P1 | Inbound and outbound stored in order. Free-form reply only inside the 24-hour window, template required outside, a blocked reply explains why |
| CB-04 | FAQ knowledge base | P1 | Question patterns and variants, active flag, exact and fuzzy match, admin can test a question and see the matched answer |
| CB-05 | Answers from business data | P1 | Order status through `OrderPort`, business hours and address from Core settings. Stock answers optional when Warehouse is installed. Each answer names its source |
| CB-06 | Human handoff | P1 | Unmatched or low confidence sets needs human, assigns or leaves unassigned, alerts the owner once. No SLA timer |
| CB-07 | Canned replies | P1 | Shortcut expands to text in the agent composer |
| CB-08 | Unknown-question capture | P1 | Unmatched questions stored as candidates with count, one click converts to FAQ |
| CB-09 | LLM answer mode | P2 | Retrieval over FAQs and business data, answer only above confidence threshold, fallback to handoff, no invented order data. Add-on only |
| CB-10 | Additional channels | P3 | Telegram, web widget, Instagram DM through Core adapters. Later add-on |
| CB-11 | Inbox counts | P1 | Counts on the inbox header: open, needs human, resolved today, handoff rate. No analytics screen |
| CB-12 | Abuse handling | P1 | Per conversation rate limit, block after repeated abuse, log blocks |

## Ports provided

```ts
interface ConversationPort {
  listByParty(partyId: string, limit: number): Promise<PortResult<Array<{
    conversationId: string; channel: string; status: string;
    lastMessageAt: string; transcriptUrl: string;
  }>>>;
}

interface PartyMergePort {
  repoint(fromPartyId: string, toPartyId: string, tx: Tx): number;
}
```

## Ports consumed

`PartyPort`, `OrderPort`, `StockPort`, `CatalogPort`, `MessagingPort`, `AiPort`, `AuditPort`, `NotificationPort`, `SchedulerPort`.

## Events

Produced: `chatbot.handoff.requested`, `chatbot.conversation.resolved`. Post-commit notifications.
Consumed: `core.party.merged` as a refresh signal only. Conversations are repointed by `PartyMergePort`, inside the Core merge transaction.

## Channel rules

| Situation | Rule |
|---|---|
| Customer messages within 24 hours | Free-form reply allowed |
| Customer silent for more than 24 hours | Only an approved template may be sent, otherwise the reply is blocked with a reason |
| Provider delivery failure | Message status failed, retry through outbox, surface in the thread |
| Duplicate provider message id | Ignored, not stored twice |
| Unknown customer handle | Party created through `PartyPort` with source channel, conversation linked |

These rules follow the WhatsApp Cloud API service window and template requirement. Verify against current provider documentation at implementation time. The Meta app belongs to TAKTIS; the client connects their own WABA (ADR-016).

## Stack

| Layer | Choice | Note |
|---|---|---|
| Inbound | Core verifies and normalizes provider callbacks, then calls the chatbot handler | module never parses provider signatures |
| UI | Server components for inbox list, client component for thread and composer | polling or revalidate on focus, no websocket |
| Matching | Normalized text, exact variants, then token overlap score | embeddings only if the AI add-on needs them |
| LLM | `AiPort` with a strict system prompt and retrieved context only | add-on, no free-form database access |
| Rate limit | Token bucket per conversation in SQLite | survives restart |
| Tests | `node:test`, 24-hour window logic, duplicate message, handoff trigger, confidence fallback | |

## Integration points

| Counterpart | Mechanism | Contract |
|---|---|---|
| Core transport | Send text, template, media; delivery status | never calls Meta directly |
| Core inbound API | `/api/v1/webhooks/whatsapp` normalized event | idempotent by provider message id |
| Sales | `OrderPort.getStatus`, tracking number | read only |
| Warehouse | `StockPort.getAvailability` | read only, answer says "per stock data" |
| CRM | `ConversationPort`, `chatbot.conversation.resolved` | read only |
| Core merge | `PartyMergePort.repoint` | updates conversation party references inside the merge transaction |
| Core AI | `AiPort` | add-on, disabled means rules only |

## Non-goals

| Do not implement | Belongs to |
|---|---|
| Product catalog or price | Core |
| Stock quantity | Warehouse |
| Order or payment state | Sales |
| Customer profile, stage, spend | CRM and Core |
| WhatsApp transport code | Core transport |
| Content posts | Content |
| AI provider key management | Core AI gateway |
| Full ticketing with multi-team SLA | later, dedicated service desk |
| Model training or fine-tuning | not a product feature |

## Resolved questions

1. Keyword matching normalizes a small Indonesian slang and abbreviation dictionary first. Embeddings wait for the AI add-on.
2. The bot answers price questions only from the Core catalog and only if the client enables it.
3. Instagram DM is a later add-on, after a client asks. Approval is slow and not on the base path.

## Acceptance checklist

- [ ] Duplicate webhook delivery stores one message
- [ ] Reply outside the 24-hour window is blocked with a clear reason
- [ ] Order question with Sales absent answers that lookup is unavailable, no crash
- [ ] Low confidence triggers handoff and alerts the owner once
- [ ] AI add-on disabled means rules-only mode, same UI
- [ ] Merging two parties repoints conversations in the same transaction
