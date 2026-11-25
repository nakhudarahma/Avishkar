/**
 * CI gate: service-role / ORM boundaries + secret scan.
 * Usage: node scripts/ci-checks.mjs   (from backend/)
 */
import { execSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = process.cwd();
let failures = 0;
const fail = (msg) => {
  failures++;
  console.error(`  [FAIL] ${msg}`);
};
const pass = (msg) => console.log(`  [PASS] ${msg}`);

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const tsFiles = walk(join(root, 'src')).filter((f) => f.endsWith('.ts'));

// --- 1. Single DB access layer (@supabase/supabase-js only, no Prisma in runtime src/) ---
console.log('\n-- Boundary: no Prisma usage inside backend/src --');
let prismaOk = true;
for (const f of tsFiles) {
  const text = readFileSync(f, 'utf8');
  const rel = relative(root, f).replaceAll('\\', '/');
  if (/from\s+['"]@prisma\/client['"]|new\s+PrismaClient\s*\(/.test(text)) {
    fail(`Prisma reference found in ${rel}; unified backend uses @supabase/supabase-js`);
    prismaOk = false;
  }
}
if (prismaOk) pass('no PrismaClient or @prisma/client imports in backend/src');

// --- 2. Service-role key may only be read in src/config/env.ts and src/utils/supabase.ts ---
console.log('\n-- Boundary: SUPABASE_SERVICE_ROLE_KEY usage --');
let serviceRoleOk = true;
const allowedServiceRoleFiles = new Set(['src/config/env.ts', 'src/utils/supabase.ts']);
for (const f of tsFiles) {
  const text = readFileSync(f, 'utf8');
  const rel = relative(root, f).replaceAll('\\', '/');
  if (/SUPABASE_SERVICE_ROLE_KEY/.test(text) && !allowedServiceRoleFiles.has(rel)) {
    fail(`SUPABASE_SERVICE_ROLE_KEY referenced outside allowed boundary: ${rel}`);
    serviceRoleOk = false;
  }
}
if (serviceRoleOk) {
  pass('SUPABASE_SERVICE_ROLE_KEY only referenced in src/config/env.ts and src/utils/supabase.ts');
}

// --- 3. Secret scan over git tracked files ---
console.log('\n-- Secret scan (git tracked files) --');
let tracked = [];
try {
  const repoRoot = execSync('git rev-parse --show-toplevel', {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  tracked = execSync('git ls-files', { cwd: repoRoot, encoding: 'utf8' })
    .split(/\r?\n/)
    .filter(Boolean)
    .map((f) => join(repoRoot, f));
} catch {
  console.log('  [SKIP] not inside a git repository');
}

const patterns = [
  { name: 'postgres connection string with credentials', re: /postgres(?:ql)?:\/\/[^\s'"]+:[^\s'"]+@/ },
  { name: 'hardcoded DB password', re: /Nirikshan@2026/ },
  { name: 'hardcoded demo account password', re: /NirikshanDemo#2026/ },
  { name: 'JWT-looking literal', re: /eyJhbGciOi[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\./ },
  { name: 'Supabase service-role key assignment', re: /SUPABASE_SERVICE_ROLE_KEY\s*=\s*['"][^'"]{20,}['"]/ },
];

let secretsOk = true;
const selfPath = join(root, 'scripts', 'ci-checks.mjs');
for (const fullPath of tracked) {
  if (fullPath === selfPath) continue;
  let text;
  try {
    text = readFileSync(fullPath, 'utf8');
  } catch {
    continue;
  }
  for (const p of patterns) {
    if (p.re.test(text)) {
      fail(`${p.name} in tracked file ${relative(root, fullPath).replaceAll('\\', '/')}`);
      secretsOk = false;
    }
  }
}
if (secretsOk && tracked.length > 0) pass('no secrets found in git tracked files');

if (failures > 0) {
  console.error(`\nci-checks: ${failures} failure(s)`);
  process.exit(1);
}
console.log('\nci-checks: all green');
