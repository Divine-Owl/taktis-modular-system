# Module 06: CRM and Database

Sellable independently.

## Purpose

Owns the relationship state around a customer: pipeline stage, interactions, follow-up tasks, fixed filters, and a do-not-contact flag. Identity comes from Core. Orders and conversations are read through ports. CRM never becomes a second customer master, and it does not execute a party merge.

## Position

| Property | Value |
|---|---|
| Hard dependency | Core |
| Provides | `PartyMergePort` |
| Consumed by | nobody at runtime, dashboard widget only |
| Optional | Sales for order history and spend, Chatbot for the conversation timeline |
| Sellable | yes |

## Owns

- customer profile extension: stage, source, notes, birthday, tags
- interaction log
- pipeline stages and moves
- follow-up tasks and reminders
- duplicate detection and merge requests
- fixed filter presets
- contact import
- do-not-contact flag, stored on the Core party
- segmented broadcast, add-on only

## Does not own

- name, phone, email, address, tags as master data (Core party)
- party merge execution (Core)
- orders, payment, margin (Sales)
- message threads and transcripts (Chatbot)
- public content and campaigns (Content)
- stock or production (Warehouse, Production)
- user accounts and permissions (Core)
- invoicing or cash (Sales, future Finance module)

## Tables

| Table | Purpose |
|---|---|
| `crm_profiles` | party id, stage, source, notes, birthday, last contact |
| `crm_stage_moves` | profile id, party id, from stage, to stage, reason, actor, time |
| `crm_interactions` | party id, channel, direction, summary, source module, source id, actor, time |
| `crm_merge_candidates` | party a, party b, normalized phone, status, requested by, time |
| `crm_tasks` | party id, title, due at, assignee, status, source |

Add-on tables, applied only when licensed:

| Table | Arrives with |
|---|---|
| `crm_broadcasts`, `crm_broadcast_recipients` | broadcast add-on |

## Features

| ID | Feature | Phase | Acceptance |
|---|---|---|---|
| CM-01 | Profile extension | P1 | Stage, source, notes, birthday, tags. Created when a party is tagged as a customer or when an order references it |
| CM-02 | Interaction log | P1 | Channel, direction, summary, source module and id. The same source id cannot create two interactions |
| CM-03 | Duplicate detection and merge request | P1 | Detect the same normalized phone, show both records, write a merge request. Core executes the merge through `PartyMergePort`; CRM does not rewrite other modules' rows |
| CM-04 | Pipeline | P1 | Stages lead, contacted, customer, repeat, churned. Manual move with a reason. Stage history visible |
| CM-05 | Tasks and reminders | P1 | Due date, assignee, status. A due task triggers an owner alert through the Core scheduler |
| CM-06 | Filter presets | P1 | Fixed filters: stage, last order range, tag, spend range. Applied to the customer list, not saved as a rule engine |
| CM-07 | Timeline | P1 | One screen per customer: orders via `OrderPort`, conversations via `ConversationPort`, local interactions, merged by time. Built on read |
| CM-08 | Total spend and order count | P1 | Computed from `OrderPort.listByParty` when the profile is opened. No cache, no nightly recompute, no RFM |
| CM-09 | Contact import | P1 | CSV with name and phone, normalize, detect duplicates, dry run before commit |
| CM-10 | Broadcast | P2 | Send to a filtered list through Core transport, template required outside the service window, opt-out excluded, per-recipient result stored. Add-on only |
| CM-11 | Do-not-contact flag | P1 | One flag per party, mirrored in `core_parties`. Broadcast and chatbot respect it. No per-channel consent matrix |

## Ports provided

```ts
interface PartyMergePort {
  repoint(fromPartyId: string, toPartyId: string, tx: Tx): number;
}
```

## Ports consumed

`PartyPort`, `OrderPort`, `ConversationPort`, `MessagingPort`, `SchedulerPort`, `AuditPort`, `FilePort` (import).

## Events

Consumed: `sales.order.paid`, `chatbot.conversation.resolved`, `core.party.merged` as refresh signals only. CRM does not write a record from an event; opening a profile re-reads the ports.
Produced: `crm.stage.changed`, `crm.task.due`. Post-commit notifications.

## Stack

| Layer | Choice | Note |
|---|---|---|
| UI | Server components for lists, client component for timeline and pipeline | no drag library in the base |
| Filters | Fixed filter fields compiled to a query | no user-authored rule JSON |
| Spend | Port read on demand | never the only record, never a cache |
| Import | CSV parser, dry run, per-row errors | |
| Broadcast | Core transport, batching with rate limit, per-recipient status | add-on, 24-hour window and templates enforced by Core |
| Tests | `node:test`, merge request flow, filter evaluation, opt-out exclusion | |

## Integration points

| Counterpart | Mechanism | Contract |
|---|---|---|
| Core | party identity, tags, messaging, scheduler, files | ports |
| Core merge | `PartyMergePort.repoint` | updates CRM rows inside the Core merge transaction |
| Sales | `OrderPort.listByParty` | read only, on demand |
| Chatbot | `ConversationPort` links | read only |
| Content | none | public content is not CRM |
| Dashboard | widget: new leads, due tasks, repeat rate | module computes |

## Non-goals

| Do not implement | Belongs to |
|---|---|
| Party identity editing | Core |
| Party merge execution or rewriting another module's party references | Core |
| Orders, payment, margin | Sales |
| Conversation storage or agent replies | Chatbot |
| Public campaign publishing | Content |
| Stock, production | Warehouse, Production |
| Accounting or invoicing | Sales, future Finance module |
| User accounts | Core |
| AI answer generation | Chatbot |

## Resolved questions

1. Merge is not destructive. The losing party keeps `merged_into_id` and the merge log, replaceable by an admin undo.
2. Tags live in Core as a text column, because sales and chatbot need the same labels. CRM shows and filters them.
3. Broadcast is an add-on, not the base. Base CRM is identity, timeline, pipeline, tasks, filters.

## Acceptance checklist

- [ ] A customer created in Sales appears in CRM without a duplicate party
- [ ] A merge request from CRM repoints sales orders, conversations, and CRM rows in one transaction
- [ ] CRM with Sales absent still works; the timeline omits orders
- [ ] Total spend equals the sum of paid orders returned by `OrderPort`
- [ ] Broadcast excludes the do-not-contact flag and records per-recipient status
- [ ] CRM never writes a sales, chatbot, or warehouse table
