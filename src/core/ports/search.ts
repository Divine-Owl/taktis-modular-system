import type { PortResult } from './result';

export interface SearchHit {
  title: string;
  href: string;
  subtitle?: string;
}

export interface SearchProvider {
  moduleId: string;
  search(term: string, limit: number): Promise<PortResult<SearchHit[]>>;
}

export interface SearchPort {
  register(provider: SearchProvider): void;
  query(term: string, limit: number): Promise<SearchHit[]>;
  hasProviders(): boolean;
}
