import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { createTestContext } from './helpers.js';

const here = dirname(fileURLToPath(import.meta.url));
const specPath = resolve(here, '../openapi.yaml');
const METHODS = ['get', 'post', 'put', 'patch', 'delete'] as const;

interface Operation {
  responses?: Record<string, unknown>;
}
interface Spec {
  openapi: string;
  paths: Record<string, Record<string, Operation | undefined>>;
  components: { schemas: Record<string, unknown>; parameters: Record<string, unknown>; responses: Record<string, unknown> };
}

function loadSpec(): Spec {
  return parse(readFileSync(specPath, 'utf8')) as Spec;
}

/** `/api/lists/{listId}` -> `/api/lists/:listId` so it can be compared with Hono. */
function normalizeSpecPath(path: string): string {
  return path.replace(/\{([^}]+)\}/g, ':$1');
}

function documentedRoutes(spec: Spec): Set<string> {
  const routes = new Set<string>();
  for (const [path, item] of Object.entries(spec.paths)) {
    for (const method of METHODS) {
      if (item[method] !== undefined) routes.add(`${method.toUpperCase()} ${normalizeSpecPath(path)}`);
    }
  }
  return routes;
}

function mountedRoutes(app: unknown): Set<string> {
  const routes = (app as { routes: Array<{ path: string; method: string }> }).routes;
  return new Set(
    routes
      // `ALL` entries are middleware registrations, not endpoints.
      .filter((route) => route.method !== 'ALL')
      .map((route) => `${route.method} ${route.path}`),
  );
}

test('openapi.yaml and the mounted router describe the same endpoints', async () => {
  const ctx = await createTestContext();
  try {
    const documented = documentedRoutes(loadSpec());
    const mounted = mountedRoutes(ctx.app);

    const documentedButNotMounted = [...documented].filter((route) => !mounted.has(route)).sort();
    const mountedButNotDocumented = [...mounted].filter((route) => !documented.has(route)).sort();

    assert.deepEqual(documentedButNotMounted, [], 'documented endpoints with no handler');
    assert.deepEqual(mountedButNotDocumented, [], 'mounted endpoints missing from openapi.yaml');
  } finally {
    await ctx.close();
  }
});

test('every $ref in openapi.yaml resolves', () => {
  const text = readFileSync(specPath, 'utf8');
  const spec = loadSpec();
  const refs = [...text.matchAll(/#\/components\/([a-zA-Z]+)\/([A-Za-z0-9_]+)/g)];

  const unresolved = [...new Set(refs.map((match) => `${match[1]}/${match[2]}`))].filter((ref) => {
    const [section, name] = ref.split('/') as [keyof Spec['components'], string];
    return spec.components[section]?.[name] === undefined;
  });

  assert.deepEqual(unresolved, []);
});

test('documented paths are well formed', () => {
  const spec = loadSpec();
  assert.equal(spec.openapi, '3.1.0');

  for (const [path, item] of Object.entries(spec.paths)) {
    assert.ok(path.startsWith('/'), `${path} must be absolute`);
    const methods = Object.keys(item).filter((key) => (METHODS as readonly string[]).includes(key));
    assert.ok(methods.length > 0, `${path} has no operations`);

    for (const method of methods) {
      const operation = item[method];
      assert.ok(operation?.responses && Object.keys(operation.responses).length > 0, `${method} ${path} has no responses`);
    }
  }
});
