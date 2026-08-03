#!/usr/bin/env node
// Blocks until both Postgres containers report healthy (used by `npm run setup`).
import { execSync } from 'node:child_process';

const services = ['dataassistant_targetdb', 'dataassistant_appdb', 'dataassistant_catalogdb'];
const timeoutMs = 90_000;
const start = Date.now();

function health(name) {
  try {
    return execSync(`docker inspect -f '{{.State.Health.Status}}' ${name}`, {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
  } catch {
    return 'missing';
  }
}

process.stdout.write('Waiting for databases to become healthy');
while (Date.now() - start < timeoutMs) {
  const statuses = services.map(health);
  if (statuses.every((s) => s === 'healthy')) {
    process.stdout.write('\n✓ both databases healthy\n');
    process.exit(0);
  }
  process.stdout.write('.');
  await new Promise((r) => setTimeout(r, 2000));
}

process.stdout.write('\n✗ timed out waiting for databases\n');
process.exit(1);
