import { EventEmitter } from 'node:events';
import type { AgentName, LogLevel } from '../../../shared/schemas.js';

export interface AgentEventPayloads {
  log: {
    agent: AgentName;
    level: LogLevel;
    action: string;
    message: string;
    metadata?: Record<string, unknown> | null;
  };
  'hazard:created': { hazardId: string };
  'hazard:updated': { hazardId: string; active: boolean };
  'weather:updated': { count: number; stale: boolean };
  'plan:proposed': { planId: string; requestId: string };
  'plan:updated': { planId: string; status: string };
  'request:held': { requestId: string; reason: string };
  'state:changed': { reason: string };
}

export class AgentEventBus {
  private emitter = new EventEmitter();

  emit<K extends keyof AgentEventPayloads>(event: K, payload: AgentEventPayloads[K]): void {
    this.emitter.emit(event, payload);
  }

  on<K extends keyof AgentEventPayloads>(
    event: K,
    listener: (payload: AgentEventPayloads[K]) => void,
  ): () => void {
    this.emitter.on(event, listener);
    return () => {
      this.emitter.off(event, listener);
    };
  }
}
