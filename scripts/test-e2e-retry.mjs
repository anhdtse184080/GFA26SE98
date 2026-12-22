// Chạy e2e từng file một. Trên Windows, tiến trình con của Vitest đôi khi chết với mã 0xC0000409
// ("Worker exited unexpectedly") dù không test nào sai. Chỉ khi đó file mới được chạy lại (tối đa MAX_TRIES lần).
// Test fail thật (có test bị đánh dấu ×) thì báo lỗi ngay, không chạy lại.
//   npm run test:e2e:retry                       (tất cả file)
//   npm run test:e2e:retry -- test/e2e/auth      (một thư mục hoặc file)
import { spawnSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const MAX_TRIES = 5;
const CRASH = /Worker exited unexpectedly/;
const FAILED_TEST = /^\s+(×|✗|FAIL)\s/m;

function specFiles(path) {
  if (statSync(path).isFile()) return [path];
  return readdirSync(path, { withFileTypes: true })
    .flatMap((e) => specFiles(join(path, e.name)))
    .filter((f) => f.endsWith('.e2e-spec.ts'))
    .sort();
}

const roots = process.argv.slice(2);
const files = (roots.length ? roots : ['test/e2e'])
  .flatMap(specFiles)
  .map((f) => relative(process.cwd(), f).replaceAll('\\', '/'));

const summary = [];
for (const file of files) {
  let result = 'FAILED';
  for (let attempt = 1; attempt <= MAX_TRIES; attempt += 1) {
    const run = spawnSync(`npx vitest run --config ./vitest.config.e2e.ts "${file}"`, {
      encoding: 'utf8',
      shell: true,
      env: { ...process.env, NO_COLOR: '1' },
    });
    const output = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
    const tests = output.match(/^\s+Tests\s+(.*)$/m)?.[1]?.trim() ?? '';
    if (run.status === 0) {
      result = `PASS (${tests})${attempt > 1 ? `, lần ${attempt}` : ''}`;
      break;
    }
    if (CRASH.test(output) && !FAILED_TEST.test(output)) {
      console.log(`  ${file}: tiến trình Vitest bị văng (lần ${attempt}), chạy lại`);
      result = `VĂNG ${MAX_TRIES} lần (${tests})`;
      continue;
    }
    process.stdout.write(output);
    result = `FAIL (${tests})`;
    break;
  }
  console.log(`${result.startsWith('PASS') ? '✓' : '✗'} ${file}: ${result}`);
  summary.push({ file, ok: result.startsWith('PASS') });
}

const bad = summary.filter((s) => !s.ok);
console.log(`\n${summary.length - bad.length}/${summary.length} file đạt.`);
if (bad.length) {
  console.log(`Chưa đạt: ${bad.map((b) => b.file).join(', ')}`);
  process.exit(1);
}
