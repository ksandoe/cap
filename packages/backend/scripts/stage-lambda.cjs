/**
 * stage-lambda.cjs — put each built app beside its function's bundle, ready to zip.
 *
 *   dist/pkg-student/bundle.js  + public/student   the student function (handler: bundle.handler)
 *   dist/pkg-admin/bundle.js    + public/admin     the admin function   (handler: bundle.handler)
 *
 * Run after `npm run build` (npm run package:lambda does both). Each folder holds ONLY its own
 * app: the student zip has no admin code or admin pages, and the admin zip has no launch or
 * student code. Then zip the CONTENTS of each folder (see infra/aws-setup.md).
 */
const fs = require('fs');
const path = require('path');

const backend = path.join(__dirname, '..');
const packages = path.join(backend, '..');

const targets = [
  { name: 'student', bundle: 'dist/pkg-student/bundle.js', spa: path.join(packages, 'frontend-student', 'dist'), into: 'dist/pkg-student/public/student' },
  { name: 'admin',   bundle: 'dist/pkg-admin/bundle.js',   spa: path.join(packages, 'frontend-admin',   'dist'), into: 'dist/pkg-admin/public/admin' },
];

for (const t of targets) {
  const bundle = path.join(backend, t.bundle);
  if (!fs.existsSync(bundle)) throw new Error(`${t.bundle} is missing. Run npm run build first.`);
  if (!fs.existsSync(path.join(t.spa, 'index.html'))) throw new Error(`The ${t.name} app is not built (${t.spa}). Run npm run build first.`);
  const dest = path.join(backend, t.into);
  fs.rmSync(path.join(backend, 'dist', 'pkg-' + t.name, 'public'), { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(t.spa, dest, { recursive: true });
  console.log(`staged ${t.name}: ${path.relative(backend, path.dirname(bundle))}`);
}
