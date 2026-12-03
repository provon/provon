import { readFileSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import ts from 'typescript';
import { listFiles } from '../tooling/files.js';
import { repositoryRoot } from '../tooling/repository.js';

const root = repositoryRoot;
const apiSourceDir = resolve(root, 'packages/api/src');
const sourceFiles = listFiles(apiSourceDir, {
  extensions: ['.ts'],
  excludeFile: (file) => file.endsWith('.test.ts'),
});

interface ApiRoute {
  file: string;
  line: number;
  method: string;
  path: string;
}

const routeMethods = new Set<string>(['get', 'post', 'put', 'patch', 'delete', 'all']);
const routeReceivers = new Set<string>(['app', 'route', 'runtime.app']);
const staticSegmentPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const parameterSegmentPattern = /^:[a-z][A-Za-z0-9]*$/;
const forbiddenPaths = [
  {
    label: 'use integrations as the primary API resource',
    pattern: /\/connectors(?:\/|$)/,
  },
  {
    label: 'do not expose UI view implementation details',
    pattern: /\/views(?:\/|$)/,
  },
  {
    label: 'use the dashboard-queries resource',
    pattern: /\/dashboard(?:\/|$)/,
  },
  {
    label: 'discovery belongs under the diagnostics namespace',
    pattern: /^\/v1\/projects\/:projectId\/discovery(?:\/|$)/,
  },
  {
    label: 'synchronous Finding discovery must use the discover command',
    pattern: /\/diagnostics\/discovery-runs(?:\/|$)/,
  },
  {
    label: 'trace detail is the primary trace resource',
    pattern: /\/traces\/:traceId\/overview$/,
  },
  {
    label: 'use observed-users to distinguish telemetry identities',
    pattern: /^\/v1\/(?:projects\/:projectId\/)?users$/,
  },
  {
    label: 'use model-price-matches for price resolution',
    pattern: /\/model-prices\/match$/,
  },
  {
    label: 'model price reset deletes the project override',
    pattern: /\/model-prices\/:modelPriceId\/reset$/,
  },
  {
    label: 'use primary workspace resources',
    pattern: /^\/v1\/workspace\/(?:summary|initial)$/,
  },
  {
    label: 'use trace-imports or playground-sessions',
    pattern: /\/imports\/(?:file|online-trace)$/,
  },
  {
    label: 'variant executions are run resources',
    pattern: /\/playground-variants\/:variantId\/run$/,
  },
  {
    label: 'use model lifecycle resources',
    pattern:
      /\/models\/(?:catalog\/refresh|engines\/:engine\/install(?:\/cancel)?|:modelId\/profiles\/:profileId\/(?:download(?:\/cancel)?|start|stop|trial))$/,
  },
  {
    label: 'use resource-oriented Auth endpoints',
    pattern: /^\/v1\/auth\/(?:signout|sign-in|email\/|password\/(?:register|reset(?:\/|$)))/,
  },
  {
    label: 'OAuth callbacks must use the stable root integration callback',
    pattern: /^\/v1\/projects\/:projectId\/integrations\/:kind\/callback$/,
  },
  {
    label: 'use the primary provider authorization endpoint',
    pattern: /\/authorize-url$/,
  },
];

const violations: string[] = [];
const routes = new Map<string, ApiRoute>();

for (const file of sourceFiles) {
  const sourceText = readFileSync(file, 'utf8');
  const sourceFile = ts.createSourceFile(file, sourceText, ts.ScriptTarget.Latest, true);

  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      routeMethods.has(node.expression.name.text) &&
      routeReceivers.has(node.expression.expression.getText(sourceFile))
    ) {
      const pathArgument = node.arguments[0];
      if (
        pathArgument &&
        (ts.isStringLiteral(pathArgument) || ts.isNoSubstitutionTemplateLiteral(pathArgument))
      ) {
        validateRoute({
          file,
          line: sourceFile.getLineAndCharacterOfPosition(pathArgument.getStart()).line + 1,
          method: node.expression.name.text.toUpperCase(),
          path: pathArgument.text,
        });
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
}

const workbenchProductModulesRoot = resolve(root, 'packages/app/src/workbench/product-modules');
for (const file of listFiles(workbenchProductModulesRoot, { extensions: ['.svelte'] })) {
  const source = readFileSync(file, 'utf8');
  if (/[?]\/[A-Za-z][A-Za-z0-9]*/.test(source)) {
    violations.push(
      `${displayPath(file)}: Workbench modules must call @provon/api instead of SvelteKit actions`,
    );
  }
}

if (violations.length > 0) {
  console.error('API route convention check failed:');
  for (const violation of violations) console.error(`- ${violation}`);
  process.exitCode = 1;
} else {
  console.log(`checked ${routes.size} literal API routes for naming convention violations`);
}

function validateRoute(route: ApiRoute): void {
  if (route.path !== '/healthz' && !route.path.startsWith('/v1/')) return;

  const routeKey = `${route.method} ${route.path}`;
  const existing = routes.get(routeKey);
  if (existing) {
    violations.push(
      `${location(route)}: duplicate route ${routeKey}; first declared at ${location(existing)}`,
    );
  } else {
    routes.set(routeKey, route);
  }

  if (route.path === '/healthz') return;

  for (const segment of route.path.split('/').slice(2)) {
    if (segment === '*') continue;
    if (segment === ':id') {
      violations.push(`${location(route)}: generic :id parameter in ${route.path}`);
      continue;
    }
    const valid = segment.startsWith(':')
      ? parameterSegmentPattern.test(segment)
      : staticSegmentPattern.test(segment);
    if (!valid) {
      violations.push(`${location(route)}: invalid path segment "${segment}" in ${route.path}`);
    }
  }

  for (const rule of forbiddenPaths) {
    if (rule.pattern.test(route.path)) {
      violations.push(`${location(route)}: ${rule.label}: ${route.path}`);
    }
  }
}

function location(route: ApiRoute): string {
  return `${displayPath(route.file)}:${route.line}`;
}

function displayPath(file: string): string {
  return relative(root, file);
}
