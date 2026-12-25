import type { AuditBundle } from "@ash/shared";

export interface AuditRecord {
  fingerprint: string;
  programSlug: string;
  projectId: string;
  commitSha: string;
  shipVersion: number;
  ingestVersion: number;
  snapshotVersion: number;
  auditedAt: string;
  auditedBy: string;
  isPartial: boolean;
  bundle: AuditBundle;
  syncedAt: string | null;
}

export interface AuditListOptions {
  programSlug?: string;
  projectId?: string;
  includePartial?: boolean;
  limit?: number;
}

export interface AuditStore {
  getByFingerprint(fingerprint: string): AuditRecord | null;
  getLatest(programSlug: string, projectId: string, options?: { includePartial?: boolean }): AuditRecord | null;
  list(options?: AuditListOptions): AuditRecord[];
  save(record: AuditRecord): void;
  markSynced(fingerprint: string, syncedAt?: string): void;
  deleteForProject(programSlug: string, projectId: string): number;
  clearAll(): number;
  close(): void;
}
