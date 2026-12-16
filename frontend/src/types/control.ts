// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
// Read models for the operations control center, served by the runtime API (docs/frontend-api-contract.md,
// "Control center read models") and by the demo adapter. A runtime that predates these endpoints is
// reported as not available (BackendGapError).
import type { Severity, StageKind } from './domain';

/** GET /workflows/{workflowId}/definition: the process template a run is built from. */
export interface WorkflowDefinition {
  id: string;
  name: string;
  version: string | null;
  description: string;
  /** Where the definition was loaded from (for example a file under company/workflows). */
  source: string | null;
  stages: WorkflowDefinitionStage[];
}

export interface WorkflowDefinitionStage {
  key: string;
  title: string;
  kind: StageKind;
  dependsOn: string[];
  gate: string | null;
  /** Agent roles the stage is assigned to. */
  roles: string[];
  expectedOutputs: string[];
  /** Plain text purpose of the stage. */
  purpose: string | null;
}

/** GET /missions/{id}/log: bounded, paged mission output. Text is always plain text. */
export interface ExecutionLogLine {
  seq: number;
  at: string;
  stream: 'stdout' | 'stderr' | 'system';
  level: Severity;
  text: string;
}

export interface ExecutionLog {
  missionId: string;
  lines: ExecutionLogLine[];
  nextCursor: string | null;
  /** True when the runtime dropped lines (retention cap). */
  truncated: boolean;
}

/** One stored version of a deliverable. */
export interface DeliverableVersion {
  version: number;
  status: string;
  createdAt: string | null;
  producedBy: string | null;
  missionId: string | null;
  summary: string | null;
  contentType: string;
  sizeBytes: number | null;
  sha256: string | null;
  /** Publication exports written by "kelvyron deliverable export" for this version, newest first. */
  exports: DeliverableExport[];
}

/** One publication export of a version (GET /deliverables/{id}/versions/{n}/exports/{name}). */
export interface DeliverableExport {
  name: string;
  format: 'pdf' | 'html';
  draft: boolean;
  sizeBytes: number | null;
  sha256: string;
  exportedAt: string | null;
}

/** POST /deliverables/{id}/versions/{n}/export: the document the runtime just generated. */
export interface GeneratedExport {
  name: string;
  format: 'pdf' | 'html';
  draft: boolean;
  approved: boolean;
  sizeBytes: number | null;
  /** Set when a PDF was asked but no Chrome or Chromium was found: the HTML was written instead. */
  fallback: string | null;
}

/** GET /deliverables and GET /deliverables/{id}: a deliverable with its origin and history. */
export interface DeliverableRecord {
  id: string;
  name: string;
  kind: string | null;
  status: string;
  latestVersion: number | null;
  taskId: string;
  taskTitle: string | null;
  workflowRunId: string | null;
  stageKey: string | null;
  projectId: string | null;
  producedBy: string | null;
  missionId: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  versions: DeliverableVersion[];
}

/** GET /deliverables/{id}/versions/{n}/content. Displayed as text only, never as HTML. */
export interface DeliverableContent {
  deliverableId: string;
  version: number;
  contentType: string;
  text: string;
  truncated: boolean;
}
