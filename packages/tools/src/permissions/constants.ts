export const PURE_READONLY_COMMANDS: ReadonlySet<string> = new Set([
  'cd',
  'ls',
  'pwd',
  'cat',
  'head',
  'tail',
  'wc',
  'tree',
  'rg',
  'grep',
  'egrep',
  'fgrep',
  'stat',
  'file',
  'which',
  'echo',
  'printf',
  'uname',
  'whoami',
  'dirname',
  'basename',
  'realpath',
  'readlink',
  'date',
  'id',
  'hostname',
  'tr',
  'cut',
  'uniq',
  'diff',
  'comm',
  'nl',
  'fold',
  'column',
  'jq',
  'true',
  'false',
  'du',
  'df',
  'printenv',
  'ps',
  'shasum',
  'sha256sum',
  'md5',
  'base64',
  'xxd',
  'hexdump',
  'strings',
  'test',
  '[',
  '[['
]);

export const VERSION_CHECK_COMMANDS: ReadonlySet<string> = new Set([
  'node',
  'python',
  'python3',
  'pnpm',
  'npm',
  'yarn',
  'cargo',
  'rustc',
  'go',
  'tsc',
  'uv',
  'bun',
  'deno',
  'java',
  'javac',
  'ruby',
  'php',
  'swift',
  'clang',
  'gcc',
  'cmake',
  'docker',
  'kubectl'
]);

export const WORKSPACE_AUTO_FILE_CREATION_BINARIES: ReadonlySet<string> = new Set([
  'mkdir',
  'touch',
  'cp',
  'mv'
]);

export const PACKAGE_MANAGER_BINARIES: ReadonlySet<string> = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'cargo',
  'uv'
]);

export const PACKAGE_MANAGER_BLOCKED_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'publish',
  'unpublish',
  'deprecate',
  'login',
  'logout',
  'adduser',
  'owner',
  'access',
  'token',
  'yank'
]);

export const GIT_READONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'status',
  'log',
  'diff',
  'show',
  'rev-parse',
  'ls-files',
  'ls-tree',
  'cat-file',
  'describe',
  'shortlog',
  'blame',
  'reflog',
  'merge-base',
  'diff-tree',
  'rev-list'
]);

export const GIT_LOCAL_WORKSPACE_AUTO_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'add',
  'commit',
  'branch',
  'checkout',
  'switch',
  'stash',
  'merge',
  'rebase',
  'fetch',
  'pull',
  'tag',
  'cherry-pick',
  'revert',
  'am',
  'apply',
  'restore',
  'init'
]);

export const HOST_PRIVILEGE_OR_OS_CONTROL_BINARIES: ReadonlySet<string> = new Set([
  'sudo',
  'su',
  'doas',
  'shutdown',
  'reboot',
  'halt',
  'poweroff',
  'launchctl',
  'systemctl',
  'chown',
  'chgrp',
  'diskutil',
  'csrutil',
  'spctl',
  'security',
  'mkfs',
  'dd'
]);

export const LOCAL_HOST_PACKAGE_MANAGER_BINARIES: ReadonlySet<string> = new Set([
  'apt',
  'apt-get',
  'yum',
  'dnf',
  'pacman'
]);

export const BREW_READONLY_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'list',
  'ls',
  'info',
  'search',
  'deps',
  'uses',
  'leaves',
  'outdated',
  'config',
  'doctor',
  '--version',
  '-v',
  '--prefix',
  '--cellar',
  '--repository'
]);

export const SHELL_INTERPRETER_BINARIES: ReadonlySet<string> = new Set([
  'sh',
  'bash',
  'zsh',
  'dash',
  'ksh',
  'fish'
]);

export const SUBCOMMAND_PREFIX_BINARIES: ReadonlySet<string> = new Set([
  'git',
  'pnpm',
  'npm',
  'yarn',
  'cargo',
  'docker',
  'kubectl',
  'uv',
  'bun',
  'go',
  'gh',
  'brew'
]);

export const FIND_MUTATING_FLAGS: ReadonlySet<string> = new Set([
  '-exec',
  '-execdir',
  '-ok',
  '-okdir',
  '-delete',
  '-fprint',
  '-fprint0',
  '-fprintf',
  '-fls'
]);

export const COMPOUND_LEADING_KEYWORDS: ReadonlySet<string> = new Set([
  'do',
  'then',
  'else',
  'elif',
  'if',
  'while',
  'until'
]);

export const BARE_CONTROL_FLOW_KEYWORDS: ReadonlySet<string> = new Set([
  'do',
  'then',
  'else',
  'done',
  'fi'
]);

/**
 * High-risk or destructive binaries that MUST NEVER be auto-allowed via directory-scoped session grants.
 */
export const DIRECTORY_GRANT_BLOCKED_BINARIES: ReadonlySet<string> = new Set([
  ...HOST_PRIVILEGE_OR_OS_CONTROL_BINARIES,
  ...LOCAL_HOST_PACKAGE_MANAGER_BINARIES,
  'rm',
  'rmdir',
  'unlink',
  'shred',
  'truncate',
  'chmod',
  'eval',
  'exec',
  'mount',
  'umount',
  'fdisk',
  'parted',
  'kill',
  'killall',
  'pkill',
  'ssh',
  'scp',
  'rsync',
  'nc',
  'ncat'
]);

export const CATASTROPHIC_COMMAND_REGEX =
  /\brm\s+-[^\n;|&]*r[^\n;|&]*f[^\n;|&]*\s+(?:\/(?:\s|$|\*|[;|&])|~(?:\/|\s|$|[;|&]))|\brm\s+-[^\n;|&]*f[^\n;|&]*r[^\n;|&]*\s+(?:\/(?:\s|$|\*|[;|&])|~(?:\/|\s|$|[;|&]))|\bmkfs(?:\.[a-z0-9]+)?\b|\bdd\s+if=|:\(\)\s*\{.*:\|:&\s*\}\s*;:/i;
