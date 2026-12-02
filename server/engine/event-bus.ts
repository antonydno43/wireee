import { EventEmitter } from 'node:events';
import type { ExecutionStatus, WorkflowLogEntry } from '../../src/core/types';

export interface WorkflowLogStreamPayload {
  workspaceId: string;
  workflowId: string;
  entry: WorkflowLogEntry;
}

export interface WorkflowExecutionStatusPayload {
  workspaceId: string;
  workflowId: string;
  executionId: string;
  status: ExecutionStatus;
  triggerType?: string;
  durationMs?: number | null;
  finishedAt?: string | null;
}

class ExecutionEventBus {
  private emitter = new EventEmitter();

  constructor() {
    this.emitter.setMaxListeners(200);
  }

  private channelKey(workspaceId: string, workflowId: string): string {
    return `${workspaceId}:${workflowId}`;
  }

  emitLog(payload: WorkflowLogStreamPayload): void {
    this.emitter.emit(`log:${this.channelKey(payload.workspaceId, payload.workflowId)}`, payload.entry);
  }

  emitStatus(payload: WorkflowExecutionStatusPayload): void {
    this.emitter.emit(
      `status:${this.channelKey(payload.workspaceId, payload.workflowId)}`,
      payload
    );
  }

  subscribe(
    workspaceId: string,
    workflowId: string,
    handlers: {
      onLog: (entry: WorkflowLogEntry) => void;
      onStatus: (status: WorkflowExecutionStatusPayload) => void;
    }
  ): () => void {
    const key = this.channelKey(workspaceId, workflowId);
    const logEvent = `log:${key}`;
    const statusEvent = `status:${key}`;

    this.emitter.on(logEvent, handlers.onLog);
    this.emitter.on(statusEvent, handlers.onStatus);

    return () => {
      this.emitter.off(logEvent, handlers.onLog);
      this.emitter.off(statusEvent, handlers.onStatus);
    };
  }
}

export const executionEventBus = new ExecutionEventBus();
