/**
 * Workspace Operations command set for the Terminal tab (Local mode).
 *
 * Deliberately not a real shell and does not fake package installation or
 * shell execution. It provides read-only workspace inspection and honest
 * package.json manifest edits using data the app already holds, and `help`
 * states plainly that real shell execution requires WebContainer mode.
 *
 * Pure and synchronous so it can be unit tested without a terminal attached.
 */
import { MultiFileProject, PROJECT_TYPE_LABEL, sortedFiles } from '../types/files';
import { addDependencyToPackageJson, parsePackageJson } from './npm/npmRegistryService';
import { sanitizeForTerminal, sanitizeLines } from '../utils/terminalSafety';

/** ANSI escapes, matching xterm's 16-colour palette. */
export const ANSI = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  magenta: '\x1b[35m',
  cyan: '\x1b[36m',
  white: '\x1b[37m',
  gray: '\x1b[90m',
  brightRed: '\x1b[91m',
  brightGreen: '\x1b[92m',
  brightYellow: '\x1b[93m',
  brightCyan: '\x1b[96m',
} as const;

const bold = (text: string) => `${ANSI.bold}${text}${ANSI.reset}`;
const dim = (text: string) => `${ANSI.dim}${text}${ANSI.reset}`;
const cyan = (text: string) => `${ANSI.brightCyan}${text}${ANSI.reset}`;
const green = (text: string) => `${ANSI.brightGreen}${text}${ANSI.reset}`;
const yellow = (text: string) => `${ANSI.brightYellow}${text}${ANSI.reset}`;
const red = (text: string) => `${ANSI.brightRed}${text}${ANSI.reset}`;
const gray = (text: string) => `${ANSI.gray}${text}${ANSI.reset}`;

/**
 * npm's package-name grammar, narrowed.
 *
 * Deliberately stricter than npm's own rule about a bare `..`, since this value
 * becomes a `package.json` key and a filesystem path segment rather than only a
 * registry lookup.
 */
const PACKAGE_NAME = /^(?:@[a-z0-9-*~][a-z0-9-*._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;

/** True when `name` is safe to write into a dependency manifest. */
export const isValidPackageName = (name: string): boolean => {
  if (!name || name.length > 214) return false;
  if (name === '.' || name === '..') return false;
  if (name.includes('..')) return false;
  if (name.startsWith('.') || name.startsWith('/') || name.startsWith('-')) return false;
  if (name.includes('/') && !name.startsWith('@')) return false;
  if (name.endsWith('/') || name.includes('//')) return false;
  return PACKAGE_NAME.test(name);
};

/**
 * True when `version` is a plausible semver range.
 *
 * Allows the tags npm accepts plus a semver range, and rejects anything carrying
 * separators or whitespace that could break JSON or smuggle a second field into
 * a manifest.
 */
export const isValidVersionSpecifier = (version: string): boolean => {
  const trimmed = version.trim();
  if (!trimmed || trimmed.length > 64) return false;
  if (!/^[a-zA-Z0-9*.\-+~^<>=|\s]+$/.test(trimmed)) return false;
  return /^(?:latest|next|beta|canary|nightly|[~^<>=]*v?\d)/.test(trimmed);
};

/** A resolved CDN package, as produced by the dependency resolver. */
export interface ShellPackage {
  name: string;
  version: string;
  resolvedVersion?: string | null;
  url?: string;
}

/** A package the CDN could not provide, as reported by the resolver. */
export interface ShellPackageError {
  name: string;
  message: string;
  /** Node builtins can never be served by a CDN. */
  requiresSandbox: boolean;
}

export interface LocalShellContext {
  project: MultiFileProject;
  resolvedPackages: ShellPackage[];
  unresolvedPackages: ShellPackageError[];
  isResolvingPackages: boolean;
  /** Previously entered commands, newest last. */
  history: string[];
}

export interface LocalCommandResult {
  /** Lines to print. Already ANSI-formatted. */
  output: string[];
  /** Exit status: 0 success, 1 usage or validation error, 127 command not found. */
  exitCode?: number;
  /** Wipes the scrollback instead of printing. */
  clear?: boolean;
  /** Set when the verb is not part of the local command set. */
  notFound?: boolean;
}

interface CommandDefinition {
  name: string;
  aliases?: string[];
  summary: string;
  usage?: string;
  run: (args: string[], context: LocalShellContext) => LocalCommandResult;
}

const table = (rows: [string, string][], gutter = 4): string[] => {
  const width = rows.reduce((max, [left]) => Math.max(max, left.length), 0);
  return rows.map(([left, right]) => `  ${cyan(left.padEnd(width))}${' '.repeat(gutter)}${right}`);
};

const COMMANDS: CommandDefinition[] = [
  {
    name: 'help',
    aliases: ['?', 'commands'],
    summary: 'List available workspace operation commands',
    run: () => ({
      exitCode: 0,
      output: [
        '',
        bold(`${ANSI.brightGreen}GB Coder Workspace Operations (No Runtime Booted)${ANSI.reset}`),
        '',
        bold('Workspace Read Commands:'),
        `  ${cyan('files')} (or ${cyan('ls')}, ${cyan('dir')})          List files in the current workspace`,
        `  ${cyan('cat <file>')}                   Print numbered contents of a workspace file`,
        `  ${cyan('project')} (or ${cyan('info')})          Show workspace metadata summary`,
        `  ${cyan('deps')}                         List CDN-resolved and unresolved packages`,
        `  ${cyan('history')}                      Show previously entered commands`,
        `  ${cyan('echo <text>')}                  Print text back`,
        `  ${cyan('clear')} (or ${cyan('cls')})             Clear terminal scrollback`,
        '',
        bold('Manifest-Only Dependency Commands:'),
        `  ${cyan('npm install <pkg>[@ver]')}      Update package.json only (no install or audit)`,
        `  ${cyan('npm list')} (or ${cyan('npm ls')})       List manifest and detected dependencies`,
        '',
        bold('Shortcuts:'),
        `  ${yellow('Up / Down')}                    Recall command history`,
        `  ${yellow('Ctrl + C')}                     Cancel current input line`,
        `  ${yellow('Ctrl + L')}                     Clear terminal screen`,
        '',
        dim('Real shell commands, npm installs, and dev servers require WebContainer mode.'),
        dim('Language REPLs and line-oriented runtimes appear as tabs when started.'),
        '',
      ],
    }),
  },
  {
    name: 'clear',
    aliases: ['cls'],
    summary: 'Clear the terminal',
    run: () => ({ output: [], clear: true, exitCode: 0 }),
  },
  {
    name: 'deps',
    aliases: ['dependencies'],
    summary: 'List CDN-resolved packages for this project',
    run: (_args, context) => {
      const { project, resolvedPackages, unresolvedPackages, isResolvingPackages } = context;

      if (project.projectType === 'plain') {
        return {
          exitCode: 0,
          output: [
            yellow('Single-file project: no npm dependencies.'),
            gray('Plain HTML/CSS/JS projects load libraries from a <script> tag instead.'),
            gray('Start a React or Vue project to use npm packages from the CDN.'),
          ],
        };
      }

      const output: string[] = [];
      if (isResolvingPackages) output.push(dim('Resolving packages...'), '');

      if (resolvedPackages.length === 0 && unresolvedPackages.length === 0) {
        output.push(gray('No dependencies detected. Imports are picked up automatically.'));
        return { output, exitCode: 0 };
      }

      if (resolvedPackages.length > 0) {
        output.push(bold(`Resolved (${resolvedPackages.length})`));
        output.push(
          ...table(
            resolvedPackages.map((pkg) => [
              sanitizeForTerminal(pkg.name),
              `${green(pkg.resolvedVersion ?? pkg.version)}${pkg.url ? gray(`  ${sanitizeForTerminal(pkg.url)}`) : ''}`,
            ]),
          ),
        );
      }

      if (unresolvedPackages.length > 0) {
        output.push('', bold(`Unresolved (${unresolvedPackages.length})`));
        output.push(
          ...unresolvedPackages.map(
            (pkg) =>
              `  ${red(sanitizeForTerminal(pkg.name))}${gray(`: ${sanitizeForTerminal(pkg.message)}`)}${
                pkg.requiresSandbox ? yellow('  [needs WebContainer]') : ''
              }`,
          ),
        );
      }

      return { output, exitCode: 0 };
    },
  },
  {
    name: 'files',
    aliases: ['ls', 'dir'],
    summary: 'List the files in this project',
    run: (_args, context) => {
      const files = sortedFiles(context.project);
      if (files.length === 0) return { output: [gray('No files.')], exitCode: 0 };

      return {
        exitCode: 0,
        output: [
          ...table(
            files.map((file) => [
              sanitizeForTerminal(file.path),
              `${gray(file.language)}  ${dim(`${file.content.split('\n').length} lines`)}`,
            ]),
          ),
          '',
          dim(`${files.length} file${files.length === 1 ? '' : 's'}`),
        ],
      };
    },
  },
  {
    name: 'cat',
    usage: 'cat <file>',
    summary: 'Print the contents of a project file',
    run: (args, context) => {
      const target = args[0];
      if (!target) return { output: [red('usage: cat <file>')], exitCode: 1 };

      const file = context.project.files.find(
        (candidate) => candidate.path === target || candidate.path.endsWith(`/${target}`),
      );
      if (!file) {
        return {
          exitCode: 1,
          output: [
            red(`cat: ${sanitizeForTerminal(target)}: no such file`),
            gray(`Run ${cyan('files')}${ANSI.gray} to see what is available.${ANSI.reset}`),
          ],
        };
      }

      const lines = sanitizeLines(file.content.split('\n'));
      const width = String(lines.length).length;
      return {
        exitCode: 0,
        output: lines.map((line, index) => `${gray(String(index + 1).padStart(width))}  ${line}`),
      };
    },
  },
  {
    name: 'project',
    aliases: ['info'],
    summary: 'Show a summary of the current project',
    run: (_args, context) => {
      const { project } = context;
      const files = sortedFiles(project);
      const totalLines = files.reduce((sum, file) => sum + file.content.split('\n').length, 0);
      const dependencyCount = Object.keys(project.dependencies ?? {}).length;

      return {
        exitCode: 0,
        output: table([
          ['type', green(PROJECT_TYPE_LABEL[project.projectType])],
          ['files', String(files.length)],
          ['lines', String(totalLines)],
          ['entry', project.entry ?? gray('(none)')],
          ['pinned deps', dependencyCount ? String(dependencyCount) : gray('none')],
        ]),
      };
    },
  },
  {
    name: 'echo',
    usage: 'echo <text>',
    summary: 'Print text back',
    run: (args) => ({ output: [sanitizeForTerminal(args.join(' '))], exitCode: 0 }),
  },
  {
    name: 'history',
    summary: 'Show previously entered commands',
    run: (_args, context) =>
      context.history.length === 0
        ? { output: [gray('No history yet.')], exitCode: 0 }
        : {
            exitCode: 0,
            output: context.history.map(
              (entry, index) => `${gray(String(index + 1).padStart(3))}  ${sanitizeForTerminal(entry)}`,
            ),
          },
  },
  {
    name: 'npm',
    usage: 'npm <install|i|ls|list> [package]',
    summary: 'Update or inspect package.json manifest entries (no real install in Workspace Operations)',
    run: (args, context) => {
      const verb = (args[0] ?? '').toLowerCase();

      if (!verb || verb === 'help') {
        return {
          exitCode: 0,
          output: [
            bold('npm (Workspace Manifest Operations)'),
            `  ${cyan('npm install <pkg>[@ver]')}  Add dependency entry to package.json only`,
            `  ${cyan('npm install')}              Read package.json and show declared entries`,
            `  ${cyan('npm list')}                 List manifest and CDN-detected dependencies`,
            '',
            gray('Note: Workspace Operations does not download packages or run audits.'),
            gray('Switch to WebContainer mode for real npm install, scripts, and dev servers.'),
          ],
        };
      }

      if (verb === 'install' || verb === 'i' || verb === 'add') {
        const pkgArg = args.slice(1).find((a) => !a.startsWith('-'));
        if (pkgArg) {
          const atIndex = pkgArg.lastIndexOf('@');
          let pkgName = pkgArg;
          let pkgVer = 'latest';
          if (atIndex > 0) {
            pkgName = pkgArg.slice(0, atIndex);
            pkgVer = pkgArg.slice(atIndex + 1);
          }

          if (!isValidPackageName(pkgName)) {
            return {
              exitCode: 1,
              output: [
                red(`npm: '${sanitizeForTerminal(pkgArg)}' is not a valid package name.`),
                gray('Names may contain letters, digits and -._ only, optionally scoped as @scope/name.'),
              ],
            };
          }

          if (!isValidVersionSpecifier(pkgVer)) {
            return {
              exitCode: 1,
              output: [
                red(`npm: '${sanitizeForTerminal(pkgVer)}' is not a valid version.`),
                gray('Use a semver range such as 1.7.0, ^1.7.0 or latest.'),
              ],
            };
          }

          if (!context.project.dependencies) {
            context.project.dependencies = {};
          }
          context.project.dependencies[pkgName] = pkgVer;

          const pkgFile = context.project.files.find((f) => /(^|\/)package\.json$/i.test(f.path));
          let manifestUpdated = false;
          if (pkgFile) {
            pkgFile.content = addDependencyToPackageJson(pkgFile.content, pkgName, pkgVer, false);
            manifestUpdated = true;
          }

          return {
            exitCode: 0,
            output: [
              `${green('+')} ${pkgName}@${pkgVer} (manifest entry only)`,
              manifestUpdated
                ? gray('Updated package.json in workspace. No packages downloaded or audited.')
                : gray('Added to project.dependencies only (no package.json present). No packages downloaded or audited.'),
              dim('Switch to WebContainer mode and run npm install to install node_modules.'),
            ],
          };
        }

        // npm install with no package: read existing manifest entries only (do not fake install/audit)
        const declared = { ...(context.project.dependencies ?? {}) };
        const pkgFile = context.project.files.find((f) => /(^|\/)package\.json$/i.test(f.path));
        if (pkgFile) {
          const parsed = parsePackageJson(pkgFile.content);
          Object.assign(declared, parsed.dependencies, parsed.devDependencies);
        }
        const names = Object.keys(declared);

        if (names.length === 0) {
          return {
            exitCode: 0,
            output: [
              gray('No dependencies declared in package.json.'),
              gray(`Add an entry with ${cyan('npm i <pkg>')} or switch to WebContainer mode for real installs.`),
            ],
          };
        }

        return {
          exitCode: 0,
          output: [
            yellow(`Manifest lists ${names.length} declared package(s); nothing installed in Workspace Operations mode.`),
            gray('No download, postinstall scripts, or security audit executed.'),
            dim('Switch to WebContainer mode and run npm install to perform a real installation.'),
          ],
        };
      }

      if (verb === 'list' || verb === 'ls') {
        const deps = Object.entries(context.project.dependencies ?? {});
        if (deps.length === 0 && context.resolvedPackages.length === 0) {
          return { output: [gray('(empty)')], exitCode: 0 };
        }
        const lines = [bold(`${context.project.projectType}-project@0.0.0`)];
        for (const [name, ver] of deps) {
          lines.push(`|-- ${sanitizeForTerminal(name)}@${sanitizeForTerminal(ver)}`);
        }
        for (const pkg of context.resolvedPackages) {
          if (!context.project.dependencies?.[pkg.name]) {
            lines.push(
              `|-- ${sanitizeForTerminal(pkg.name)}@${sanitizeForTerminal(pkg.resolvedVersion ?? pkg.version)} ${gray('(detected)')}`,
            );
          }
        }
        return { output: lines, exitCode: 0 };
      }

      return {
        exitCode: 1,
        output: [
          red(`npm: unknown command "${sanitizeForTerminal(verb)}"`),
          gray(`Run ${cyan('npm help')} for usage.`),
        ],
      };
    },
  },
];

/** Verbs the local shell knows, for `help` and completion. */
export const LOCAL_COMMAND_NAMES: string[] = COMMANDS.flatMap((command) => [
  command.name,
  ...(command.aliases ?? []),
]);

/** Splits a command line, honouring quoted arguments. */
export const tokenize = (input: string): string[] => {
  const tokens: string[] = [];
  const pattern = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(input)) !== null) {
    tokens.push(match[1] ?? match[2] ?? match[3]);
  }
  return tokens;
};

/**
 * Executes one line. Unknown verbs report `notFound` and exit code 127 so the
 * caller can direct users to WebContainer mode for real shell execution.
 */
export const runLocalCommand = (
  input: string,
  context: LocalShellContext,
): LocalCommandResult => {
  const tokens = tokenize(input.trim());
  if (tokens.length === 0) return { output: [], exitCode: 0 };

  const [verb, ...args] = tokens;
  const command = COMMANDS.find(
    (candidate) => candidate.name === verb || candidate.aliases?.includes(verb),
  );

  if (!command) {
    return {
      notFound: true,
      exitCode: 127,
      output: [
        red(`${sanitizeForTerminal(verb)}: command not found`),
        gray('Workspace Operations only supports read and manifest inspection commands.'),
        gray(`Run ${ANSI.brightCyan}help${ANSI.reset}${ANSI.gray} for the list, or use WebContainer mode for a real shell.${ANSI.reset}`),
      ],
    };
  }

  return command.run(args, context);
};
