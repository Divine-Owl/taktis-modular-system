# Module 05: Content Automation

Sellable independently.

## Purpose

Plans, approves, and schedules public content. Owns campaigns, posts, the calendar, and the asset library. In the base it produces a copy-ready caption and a reminder; publishing through provider APIs is an add-on. Does not message customers directly and does not compute revenue.

## Position

| Property | Value |
|---|---|
| Hard dependency | Core |
| Provides | no shared port |
| Consumed by | nobody at runtime. Sales attribution via UTM is a later add-on |
| Optional | Core AI gateway for caption drafts, platform credentials for publishing |
| Sellable | yes |

## Owns

- campaigns and objectives
- posts, captions, media, one platform target per post
- content calendar and schedule
- approval workflow
- publishing attempts and failure reasons, add-on only
- asset library and tags
- hashtag sets on a duplicated post
- post performance metrics, later add-on
- UTM tagging, later add-on

## Does not own

- customer records, consent, opt-out (Core and CRM)
- direct WhatsApp or email broadcast (CRM)
- revenue, orders, margin, attribution math (Sales)
- FAQ answers or customer service replies (Chatbot)
- product master or price (Core)
- AI provider keys or usage limits (Core)
- social inbox, comments, or DM handling (later, not the base)

## Tables

| Table | Purpose |
|---|---|
| `cnt_campaigns` | name, objective, start, end, status, optional product link |
| `cnt_posts` | campaign id, title, caption, platform, scheduled at, status, provider post id, failure reason |
| `cnt_assets` | file id, kind image or video, tags, alt text |
| `cnt_post_hashtags` | post id, tag. One row per tag on a post |

Add-on tables, applied only when licensed:

| Table | Arrives with |
|---|---|
| `cnt_publish_attempts` | publishing add-on. Attempt number, status success or failed, provider post id, public url, error |
| `cnt_post_metrics` | post metrics later add-on |
| `cnt_utm_tags` | UTM tagging later add-on |

`cnt_post_targets` and `cnt_templates` are dropped for the base: one platform per post, and duplication replaces a template library.

## Features

| ID | Feature | Phase | Acceptance |
|---|---|---|---|
| CT-01 | Campaign | P1 | Name, objective, period, status. Campaign groups posts and shows counts |
| CT-02 | Post | P1 | Caption, media from the asset library, platform, scheduled time. A draft without a schedule is allowed |
| CT-03 | Calendar | P1 | Month and week view, click to open a post, timezone Asia/Jakarta. No drag requirement |
| CT-04 | Approval | P1 | Draft to review to approved to scheduled. Only approved posts can reach the schedule. Rejection requires a note |
| CT-05 | Publishing | P2 | Publish to Instagram, TikTok, Telegram through Core adapters. Store provider post id and public URL. Add-on only |
| CT-06 | Retry and failure | P2 | A failed publish stores the provider error, retries 3 times, then marks failed and alerts the owner. Ships with CT-05 |
| CT-07 | Asset library | P1 | Upload image or video, tag, alt text, reuse across posts, size limit enforced by Core |
| CT-08 | AI caption draft | P2 | Generate 3 drafts from a brief and product context through `AiPort`, always saved as draft, human approval required. Add-on only |
| CT-09 | Post metrics | P3 | Pull reach, likes, saves, comments per published post daily, store history. Later add-on |
| CT-10 | Duplicate a post | P1 | Copy an existing post with its hashtag set, edit, and reschedule. No separate template library |
| CT-11 | Bulk scheduling | P3 | Duplicate a post across dates or platforms, validate conflicts. Later add-on |
| CT-12 | UTM tagging | P3 | Append UTM parameters to links, store the tag, Sales groups revenue by tag. Later add-on |

## Ports provided

None.

## Ports consumed

`CatalogPort` (optional product reference), `AiPort`, `FilePort`, `SchedulerPort`, `NotificationPort`, `AuditPort`.

## Events

Produced: `content.post.scheduled` in the base. `content.post.published` and `content.post.failed` exist only with the publishing add-on. All post-commit notifications.
Consumed: none in the base.

## Stack

| Layer | Choice | Note |
|---|---|---|
| UI | Server components for calendar data, client component for calendar and editor | no calendar dependency, CSS grid |
| Scheduling | Core scheduler job checks due posts every minute and sends the reminder | lease prevents a double run |
| Media | Core file storage, image dimensions read server-side | no transcoding in the base |
| Publishing | Core adapters for Instagram Graph API, TikTok Content Posting API, Telegram Bot API | add-on, verify each at implementation |
| AI | `AiPort` with a strict prompt, output always draft | add-on, no auto publish |
| Tests | `node:test`, publish idempotency, approval gate | |

## Integration points

| Counterpart | Mechanism | Contract |
|---|---|---|
| Core scheduler | Due-post reminder job | at most one reminder per post per run |
| Core adapters | Publish, fetch metrics | add-on, credentials never in module code |
| Core AI gateway | Caption drafts | add-on, disabled means the button is hidden |
| Sales | UTM tag stored on post, Sales groups by tag | later add-on, no shared table |
| CRM | none | public content is not direct messaging |

## Non-goals

| Do not implement | Belongs to |
|---|---|
| Customer records, consent, opt-out | Core and CRM |
| Direct broadcast to customer segments | CRM |
| Revenue or margin attribution | Sales |
| FAQ answers or service replies | Chatbot |
| Product or price master | Core |
| AI provider key management | Core |
| Social inbox and comment moderation | later, not the base |

## Resolved questions

1. Instagram publishing needs a business account and app review, so it is an add-on. The base does not depend on provider approval.
2. Video limits are enforced per adapter at upload time, not in the module.
3. A campaign has no budget field. Budget implies ad spend, a different product.

## Acceptance checklist

- [ ] Only approved posts can be scheduled
- [ ] The scheduler sends one reminder even if the job runs twice
- [ ] No provider credential is read by module code
- [ ] Duplicating a post copies the hashtag set and creates a new draft
- [ ] Deleting a post does not delete an asset used elsewhere
- [ ] No module file references sales tables
