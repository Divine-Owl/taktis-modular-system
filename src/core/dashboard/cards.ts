import type Database from 'better-sqlite3';
import type { ModuleManifest, ModuleId } from '../manifest/types';

export interface DashboardCard {
  moduleId: ModuleId;
  name: string;
  label: string;
  summary: string;
  href: string;
}

/**
 * CR-16: one card per installed manifest, supplied by the manifest itself.
 * Core performs no KPI math; a manifest with no dashboard block gets no card.
 */
export function dashboardCards(
  manifests: readonly ModuleManifest[],
  installed: readonly string[],
  sqlite?: Database.Database,
): DashboardCard[] {
  const installedSet = new Set(installed);
  return manifests
    .filter((manifest) => installedSet.has(manifest.id) && manifest.dashboard !== null)
    .map((manifest) => ({
      moduleId: manifest.id,
      name: manifest.name,
      label: manifest.dashboard?.label ?? manifest.name,
      summary:
        manifest.dashboard?.summaryFor && sqlite
          ? manifest.dashboard.summaryFor(sqlite)
          : manifest.dashboard?.summary ?? '',
      href: manifest.navItems[0]?.href ?? `/${manifest.id}`,
    }));
}
