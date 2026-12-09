import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { appendAudit } from "../../core/audit/audit";
import { withTx } from "../../core/db/tx";
import type { FilePort } from "../../core/ports/file";
import {
  fail,
  ok,
  type PortFailureReason,
  type PortResult,
} from "../../core/ports/result";
import type { AssetRow, AssetKind } from "./schema";

class Abort extends Error {
  constructor(
    readonly reason: PortFailureReason,
    message: string,
  ) {
    super(message);
  }
}

export interface AssetInput {
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  tags?: string[] | string | null;
  altText?: string;
  actorUserId: string;
}

export function assetById(
  sqlite: Database.Database,
  assetId: string,
): AssetRow | null {
  return (
    (sqlite.prepare("SELECT * FROM cnt_assets WHERE id = ?").get(assetId) as
      AssetRow | undefined) ?? null
  );
}

export function assetTags(asset: AssetRow): string[] {
  return asset.tags === "" ? [] : asset.tags.split(",");
}

export function assetUsage(sqlite: Database.Database, assetId: string): number {
  return (
    sqlite
      .prepare("SELECT COUNT(*) AS n FROM cnt_posts WHERE asset_id = ?")
      .get(assetId) as { n: number }
  ).n;
}

export function listAssets(
  sqlite: Database.Database,
  filter: { kind?: AssetKind; tag?: string } = {},
): AssetRow[] {
  const rows = sqlite
    .prepare("SELECT * FROM cnt_assets ORDER BY created_at DESC, id")
    .all() as AssetRow[];
  return rows.filter((row) => {
    if (filter.kind && row.kind !== filter.kind) return false;
    if (filter.tag && !assetTags(row).includes(filter.tag)) return false;
    return true;
  });
}

function kindOf(mimeType: string): AssetKind | null {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("video/")) return "video";
  return null;
}

export function normalizeAssetTags(
  input: string[] | string | null | undefined,
): string[] {
  if (!input) return [];
  const raw = Array.isArray(input) ? input : input.split(/[\s,]+/);
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const tag = entry.trim().replace(/^#+/, "").toLowerCase();
    if (tag === "" || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

/**
 * CT-07: media enters through FilePort, which enforces the Core mime allowlist
 * and size limit. The module only classifies the file as image or video and
 * stores tags plus alt text on the asset row.
 */
export function ingestAsset(
  sqlite: Database.Database,
  files: FilePort,
  input: AssetInput,
  now = new Date(),
): PortResult<{ asset: AssetRow }> {
  if (input.filename.trim() === "")
    return fail("conflict", "filename is required");
  const kind = kindOf(input.mimeType);
  if (!kind)
    return fail("conflict", `unsupported asset type: ${input.mimeType}`);
  if (input.bytes.byteLength === 0) return fail("conflict", "file is empty");

  const tags = normalizeAssetTags(input.tags);
  const id = randomUUID();
  const ts = now.toISOString();
  try {
    return withTx(sqlite, (tx) => {
      const stored = files.store(
        {
          moduleId: "content",
          filename: input.filename,
          mimeType: input.mimeType,
          bytes: input.bytes,
        },
        tx,
      );
      if (!stored.ok)
        throw new Abort(stored.reason, stored.message ?? "file store failed");

      tx.sqlite
        .prepare(
          "INSERT INTO cnt_assets (id, file_id, kind, tags, alt_text, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          id,
          stored.data.fileId,
          kind,
          tags.join(","),
          (input.altText ?? "").trim(),
          input.actorUserId,
          ts,
        );
      appendAudit(
        tx,
        {
          moduleId: "content",
          actorUserId: input.actorUserId,
          action: "content.asset.created",
          entityType: "asset",
          entityId: id,
          metadata: { kind, size: stored.data.size },
        },
        now,
      );
      const asset = assetById(tx.sqlite, id);
      if (!asset) return fail("conflict", "asset was not stored");
      return ok({ asset });
    });
  } catch (error) {
    if (error instanceof Abort) return fail(error.reason, error.message);
    throw error;
  }
}

/** CT-07: an asset used by a post cannot be deleted. */
export function deleteAsset(
  sqlite: Database.Database,
  input: { assetId: string; actorUserId: string },
  now = new Date(),
): PortResult<void> {
  const asset = assetById(sqlite, input.assetId);
  if (!asset) return fail("conflict", "asset not found");
  const used = assetUsage(sqlite, asset.id);
  if (used > 0) return fail("conflict", `asset is used by ${used} post(s)`);

  return withTx(sqlite, (tx) => {
    tx.sqlite.prepare("DELETE FROM cnt_assets WHERE id = ?").run(asset.id);
    appendAudit(
      tx,
      {
        moduleId: "content",
        actorUserId: input.actorUserId,
        action: "content.asset.deleted",
        entityType: "asset",
        entityId: asset.id,
        metadata: { fileId: asset.file_id },
      },
      now,
    );
    return ok(undefined);
  });
}
