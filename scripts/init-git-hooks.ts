import { execFileSync } from 'node:child_process';

const hooksPath = 'scripts/git-hooks';

execFileSync('git', ['config', '--local', 'core.hooksPath', hooksPath], {
  stdio: 'inherit',
});

const configured = execFileSync(
  'git',
  ['config', '--local', 'core.hooksPath'],
  {
    encoding: 'utf-8',
  }
).trim();
console.log(`core.hooksPath = ${configured}`);
