import type { PartyMergePort } from '../ports/party-merge';

export interface RegisteredMergePort {
  moduleId: string;
  port: PartyMergePort;
}

const registry: RegisteredMergePort[] = [];

export function registerPartyMergePort(moduleId: string, port: PartyMergePort): void {
  if (registry.some((entry) => entry.moduleId === moduleId)) {
    throw new Error(`merge port for ${moduleId} is already registered`);
  }
  registry.push({ moduleId, port });
}

export function listPartyMergePorts(): RegisteredMergePort[] {
  return [...registry];
}

export function clearPartyMergePorts(): void {
  registry.length = 0;
}
