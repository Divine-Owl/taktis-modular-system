import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { resetLicenseState, setLicenseState } from '@/core/license/license';
import {
  getEnabledModules,
  getEnabledNavItems,
  getEnabledWidgets,
  isModuleEnabled,
} from '@/core/modules/registry';

const originalModulesEnv = process.env.TAKTIS_MODULES;

afterEach(() => {
  if (originalModulesEnv === undefined) {
    delete process.env.TAKTIS_MODULES;
  } else {
    process.env.TAKTIS_MODULES = originalModulesEnv;
  }
  resetLicenseState();
});

test('TAKTIS_MODULES=chatbot,sales returns only chatbot and sales from getEnabledModules()', () => {
  process.env.TAKTIS_MODULES = 'chatbot,sales';
  resetLicenseState();

  const enabled = getEnabledModules();
  assert.deepEqual(enabled, ['chatbot', 'sales']);
  assert.equal(isModuleEnabled('chatbot'), true);
  assert.equal(isModuleEnabled('sales'), true);
  assert.equal(isModuleEnabled('warehouse'), false);
  assert.equal(isModuleEnabled('production'), false);
  assert.equal(isModuleEnabled('crm'), false);
  assert.equal(isModuleEnabled('content'), false);
});

test('getEnabledNavItems() derives nav from enabled manifests and excludes disabled modules', () => {
  process.env.TAKTIS_MODULES = 'chatbot,sales';
  resetLicenseState();

  const nav = getEnabledNavItems('owner');
  const moduleIds = new Set(nav.map((item) => item.moduleId));
  assert.equal(moduleIds.has('chatbot'), true);
  assert.equal(moduleIds.has('sales'), true);
  assert.equal(moduleIds.has('warehouse'), false);
  assert.equal(moduleIds.has('production'), false);
  assert.equal(moduleIds.has('crm'), false);
  assert.equal(moduleIds.has('content'), false);
});

test('getEnabledWidgets() derives dashboard widgets only for enabled modules', () => {
  process.env.TAKTIS_MODULES = 'chatbot,sales';
  resetLicenseState();

  const widgets = getEnabledWidgets();
  const widgetIds = widgets.map((w) => w.moduleId).sort();
  assert.deepEqual(widgetIds, ['chatbot', 'sales']);
});

test('valid license restricts enabled modules to licensed subset', () => {
  process.env.TAKTIS_MODULES = 'chatbot,sales,warehouse';
  setLicenseState({
    valid: true,
    readOnly: false,
    reason: 'ok',
    claims: {
      licenseId: 'lic-1',
      modules: ['sales'],
      addons: [],
      coreRange: '^0.1',
      issuedAt: '2026-12-01T00:00:00.000Z',
      expiresAt: null,
    },
    source: null,
  });

  assert.deepEqual(getEnabledModules(), ['sales']);
  assert.equal(isModuleEnabled('sales'), true);
  assert.equal(isModuleEnabled('chatbot'), false);
  assert.equal(isModuleEnabled('warehouse'), false);
});
