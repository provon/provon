import { describe, expect, it } from 'vitest';
import { hasCatastrophicShellCommand } from './shell-command.js';

describe('catastrophic shell command classification', () => {
  it.each([
    'rm -rf /',
    'sudo rm -rf /',
    'rm -rf / ',
    'rm  -rf /',
    'rm -r -f /',
    'rm -rf -- /',
    'rm -rf /./',
    'rm -rf //',
    'rm -rf /;',
    'rm -rf / && echo done',
    'rm -rf / # cleanup',
    'bash -c "rm -rf /"',
    "sh -c 'rm -rf /'",
    'eval "rm -rf /"',
    'rm -rf /*',
    'rm -rf / --no-preserve-root',
    'find / -xdev -delete',
    'find / -delete',
    'echo safe\nrm -rf /',
    'echo safe\r\nrm -rf /',
    "bash -c ':(){ :|:& };:'",
    "eval ':(){ :|:& };:'",
    'rm -rf ~',
    'rm -rf "$HOME"',
    'rm -rf ${HOME}',
    'rm -rf /.*',
    'busybox rm -rf /',
    'dd if=/dev/zero of=/dev/disk3 bs=1m',
    'dd if=/dev/zero of=/dev/disk3s1 bs=1m',
    'python3 -c "import shutil; shutil.rmtree(\'/\')"',
    "node -e \"require('fs').rmSync('/',{recursive:true,force:true})\"",
    'cat /dev/zero > /dev/sda',
    'dd if=/dev/zero of=/dev/sda bs=1m',
    'mkfs.ext4 /dev/sda1',
    ':(){ :|:& };:',
    ':() { :|:& };:',
    'chmod -R 777 /',
    'chown -R root:root /',
    '{ rm -rf /; }',
    '{ rm -rf / ; }',
    '( rm -rf / )',
    '! rm -rf /',
    'if true; then rm -rf /; fi',
    'while false; do rm -rf /; done',
    'echo $(rm -rf /)',
    'echo `rm -rf /`',
    'echo "$(rm -rf /)"',
    'diff <(rm -rf /) /tmp/x',
    'rm -rf /$HOME',
    'rm -rf /${HOME}',
    'bash -c "{ rm -rf /; }"',
    'echo $(( $(rm -rf /) ))',
    { command: ['rm', '-rf', '/'] },
    { argv: ['rm', '-rf', '/'] },
    { command: { argv: ['rm', '-rf', '/'] } },
    { cmd: 'rm -rf /' },
  ])('blocks %j', (command) => {
    expect(hasCatastrophicShellCommand(command)).toBe(true);
  });

  it.each([
    'rm',
    'rm -rf /tmp/build-cache',
    'rm -rf /workspace/project/node_modules',
    'npm run build',
    'git push origin main',
    'dd if=disk.img of=copy.img',
    'cat /dev/zero > /dev/null',
    'dd if=/dev/zero of=/dev/null',
    'echo rm -rf /',
    "echo 'rm -rf /'",
    'echo "rm -rf /"',
    'rm -rf /tmp/build # rm -rf /',
    'rm -rf ~/projects/cache',
    'rm -rf "$HOME/projects/cache"',
    'find /workspace -name tmp -delete',
    "echo '$(rm -rf /)'",
    "echo '`rm -rf /`'",
    'echo $((1 + 2))',
  ])('allows ordinary command %j', (command) => {
    expect(hasCatastrophicShellCommand({ command })).toBe(false);
  });

  it('keeps classifying dangerous commands after large padding or many segments', () => {
    const padded = `echo ${'a'.repeat(20_000)}; rm -rf /`;
    const manySegments = `${Array.from({ length: 100 }, (_, index) => `echo ${index}`).join('; ')}; rm -rf /`;
    expect(hasCatastrophicShellCommand({ command: padded })).toBe(true);
    expect(hasCatastrophicShellCommand({ command: manySegments })).toBe(true);
  });
});
