/**
 * Authoritative Command Registry for GB Coder IDE Workbench.
 *
 * Single execution layer shared by:
 * - WorkbenchTitleBar (8 desktop menus + compact mobile menu)
 * - CommandPalette (Ctrl+Shift+P / F1 / Ctrl+P / : / @ / #)
 * - Keyboard shortcut handlers
 */

import { formatShortcutKeys } from '../../constants/keyboardShortcuts';

export type MenuKey =
  | 'File'
  | 'Edit'
  | 'Selection'
  | 'View'
  | 'Go'
  | 'Run'
  | 'Terminal'
  | 'Help';

export const MENU_KEYS: readonly MenuKey[] = [
  'File',
  'Edit',
  'Selection',
  'View',
  'Go',
  'Run',
  'Terminal',
  'Help',
];

export interface CommandMenuPlacement {
  menu: MenuKey;
  group: string;
  order: number;
  /** Optional shorter label shown inside header menus. */
  label?: string;
}

export interface CommandDefinition {
  id: string;
  /** Full title shown in Command Palette (e.g. "View: Toggle Primary Sidebar"). */
  title: string;
  /** Short label shown in header menus. Defaults to title without leading category prefix. */
  label?: string;
  category: string;
  aliases?: string[];
  keywords?: string[];
  /** Canonical shortcut string using "Ctrl/Cmd+..." or key name (e.g. "F11", "Ctrl/Cmd+S"). */
  shortcut?: string;
  iconName?: string;
  /** Optional toggle state reflected as checkmark in menus & palette. */
  checked?: boolean;
  /** Hidden commands are excluded from menus and palette. Defaults to true. */
  visible?: boolean;
  /** Disabled commands remain visible in menus/palette with disabledReason. Defaults to true. */
  enabled?: boolean;
  disabledReason?: string;
  menus?: CommandMenuPlacement[];
  /** Allow overlapping async executions. Defaults to false (duplicate-action guard). */
  allowConcurrent?: boolean;
  perform: () => void | Promise<void>;
}

export interface CommandExecutionResult {
  ok: boolean;
  commandId: string;
  skipped?: boolean;
  disabledReason?: string;
  error?: string;
}

export interface MenuGroupItem {
  command: CommandDefinition;
  label: string;
  shortcutDisplay?: string;
}

export interface MenuGroup {
  id: string;
  items: MenuGroupItem[];
}

export interface FuzzyMatchResult {
  matched: boolean;
  score: number;
  /** Character indices in `target` that matched the query (for highlighting). */
  indices: number[];
}

export interface CommandUsageStats {
  recent: string[];
  counts: Record<string, number>;
}

const COMMAND_STATS_KEY = 'gbcoder_command_stats_v1';
const LEGACY_RECENT_KEY = 'gbcoder_recent_commands';
const MAX_RECENT_COMMANDS = 12;
const MAX_TRACKED_COUNTS = 50;

export function stripCategoryPrefix(title: string): string {
  const idx = title.indexOf(': ');
  return idx > 0 && idx < 28 ? title.slice(idx + 2) : title;
}

export function normalizeShortcutDisplay(shortcut: string | undefined, isMac: boolean): string | undefined {
  if (!shortcut) return undefined;
  return formatShortcutKeys(shortcut, isMac);
}

/**
 * Scores a query against a single target string with match indices for highlighting.
 * Priority: exact > prefix > word-boundary > substring > subsequence.
 */
export function fuzzyMatchText(rawQuery: string, target: string): FuzzyMatchResult {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return { matched: true, score: 0, indices: [] };
  const lower = target.toLowerCase();

  if (lower === query) {
    return {
      matched: true,
      score: 1000,
      indices: Array.from({ length: target.length }, (_, i) => i),
    };
  }

  if (lower.startsWith(query)) {
    return {
      matched: true,
      score: 800 - Math.min(target.length - query.length, 100),
      indices: Array.from({ length: query.length }, (_, i) => i),
    };
  }

  const substrIdx = lower.indexOf(query);
  if (substrIdx >= 0) {
    const prevChar = substrIdx > 0 ? lower[substrIdx - 1] : ' ';
    const isWordBoundary = /[\s:\-_/().]/.test(prevChar);
    return {
      matched: true,
      score: (isWordBoundary ? 650 : 500) - Math.min(substrIdx, 120) - Math.min(target.length, 80) * 0.1,
      indices: Array.from({ length: query.length }, (_, i) => substrIdx + i),
    };
  }

  // Subsequence match
  const indices: number[] = [];
  let qi = 0;
  let consecutive = 0;
  let bonus = 0;
  for (let ti = 0; ti < lower.length && qi < query.length; ti++) {
    if (lower[ti] === query[qi]) {
      indices.push(ti);
      if (qi > 0 && indices[qi - 1] === ti - 1) {
        consecutive += 1;
        bonus += 15 * consecutive;
      } else {
        consecutive = 0;
        const prev = ti > 0 ? lower[ti - 1] : ' ';
        if (/[\s:\-_/().]/.test(prev)) bonus += 20;
      }
      qi += 1;
    }
  }

  if (qi < query.length) {
    return { matched: false, score: 0, indices: [] };
  }

  const spreadPenalty = (indices[indices.length - 1] - indices[0] + 1) - query.length;
  return {
    matched: true,
    score: Math.max(50, 250 + bonus - spreadPenalty * 2),
    indices,
  };
}

export interface ScoredCommand {
  command: CommandDefinition;
  score: number;
  titleIndices: number[];
}

export function matchAndRankCommands(
  commands: readonly CommandDefinition[],
  rawQuery: string,
  stats?: CommandUsageStats,
): ScoredCommand[] {
  const query = rawQuery.trim();
  const visible = commands.filter((c) => c.visible !== false);

  if (!query) {
    const recentOrder = new Map<string, number>();
    stats?.recent.forEach((id, i) => recentOrder.set(id, i));
    return visible
      .map((command) => {
        const recentIdx = recentOrder.get(command.id);
        const freq = stats?.counts[command.id] ?? 0;
        let score = 0;
        if (recentIdx !== undefined) {
          score += 500 - recentIdx * 10 + Math.min(freq, 20);
        }
        return { command, score, titleIndices: [] };
      })
      .sort((a, b) => b.score - a.score);
  }

  const terms = query.split(/\s+/).filter(Boolean);
  const results: ScoredCommand[] = [];

  for (const command of visible) {
    const titleMatch = fuzzyMatchText(query, command.title);
    const labelText = command.label || stripCategoryPrefix(command.title);
    const labelMatch = fuzzyMatchText(query, labelText);

    // Check multi-term match across title + category + aliases + keywords
    const searchable = [
      command.title,
      command.label ?? '',
      command.category,
      ...(command.aliases ?? []),
      ...(command.keywords ?? []),
    ]
      .join(' ')
      .toLowerCase();

    const allTermsPresent = terms.every((t) => searchable.includes(t.toLowerCase()));

    let bestAliasScore = 0;
    for (const alias of command.aliases ?? []) {
      const m = fuzzyMatchText(query, alias);
      if (m.matched && m.score > bestAliasScore) {
        bestAliasScore = m.score * 0.9;
      }
    }

    let bestKeywordScore = 0;
    for (const kw of command.keywords ?? []) {
      const m = fuzzyMatchText(query, kw);
      if (m.matched && m.score > bestKeywordScore) {
        bestKeywordScore = m.score * 0.7;
      }
    }

    const catMatch = fuzzyMatchText(query, command.category);
    const bestScore = Math.max(
      titleMatch.matched ? titleMatch.score : 0,
      labelMatch.matched ? labelMatch.score * 0.98 : 0,
      bestAliasScore,
      bestKeywordScore,
      catMatch.matched ? catMatch.score * 0.5 : 0,
      allTermsPresent ? 320 : 0,
    );

    if (bestScore <= 0) continue;

    // Slight boost for frequently/recently used commands and enabled commands
    const freqBoost = Math.min(stats?.counts[command.id] ?? 0, 10) * 3;
    const enabledBoost = command.enabled === false ? -40 : 0;

    results.push({
      command,
      score: bestScore + freqBoost + enabledBoost,
      titleIndices: titleMatch.matched ? titleMatch.indices : [],
    });
  }

  return results.sort((a, b) => b.score - a.score || a.command.title.localeCompare(b.command.title));
}

export function buildMenuGroups(
  commands: readonly CommandDefinition[],
  menu: MenuKey,
  isMac = false,
): MenuGroup[] {
  const entries: Array<{ placement: CommandMenuPlacement; command: CommandDefinition }> = [];

  for (const command of commands) {
    if (command.visible === false || !command.menus) continue;
    for (const placement of command.menus) {
      if (placement.menu === menu) {
        entries.push({ placement, command });
      }
    }
  }

  const groupOrder = new Map<string, number>();
  const groupsMap = new Map<string, Array<{ order: number; item: MenuGroupItem }>>();

  for (const { placement, command } of entries) {
    const existingMin = groupOrder.get(placement.group);
    if (existingMin === undefined || placement.order < existingMin) {
      groupOrder.set(placement.group, placement.order);
    }

    let list = groupsMap.get(placement.group);
    if (!list) {
      list = [];
      groupsMap.set(placement.group, list);
    }
    list.push({
      order: placement.order,
      item: {
        command,
        label: placement.label ?? command.label ?? stripCategoryPrefix(command.title),
        shortcutDisplay: normalizeShortcutDisplay(command.shortcut, isMac),
      },
    });
  }

  return Array.from(groupsMap.entries())
    .sort(([a], [b]) => (groupOrder.get(a) ?? 0) - (groupOrder.get(b) ?? 0))
    .map(([id, items]) => ({
      id,
      items: items.sort((a, b) => a.order - b.order).map((x) => x.item),
    }));
}

export class CommandRegistry {
  private commands = new Map<string, CommandDefinition>();
  private inFlight = new Set<string>();

  public register(command: CommandDefinition): void {
    this.commands.set(command.id, command);
  }

  public registerMany(commands: readonly CommandDefinition[]): void {
    for (const cmd of commands) {
      this.commands.set(cmd.id, cmd);
    }
  }

  public get(id: string): CommandDefinition | undefined {
    return this.commands.get(id);
  }

  public getAll(): CommandDefinition[] {
    return Array.from(this.commands.values());
  }

  public getVisible(): CommandDefinition[] {
    return this.getAll().filter((c) => c.visible !== false);
  }

  public getMenuGroups(menu: MenuKey, isMac = false): MenuGroup[] {
    return buildMenuGroups(this.getAll(), menu, isMac);
  }

  public isRunning(id: string): boolean {
    return this.inFlight.has(id);
  }

  public async execute(id: string): Promise<CommandExecutionResult> {
    const command = this.commands.get(id);
    if (!command) {
      return { ok: false, commandId: id, error: `Command "${id}" is not registered.` };
    }
    if (command.enabled === false) {
      return {
        ok: false,
        commandId: id,
        disabledReason: command.disabledReason || 'Command is currently unavailable.',
      };
    }
    if (!command.allowConcurrent && this.inFlight.has(id)) {
      return { ok: false, commandId: id, skipped: true };
    }

    this.inFlight.add(id);
    try {
      const result = command.perform();
      if (result instanceof Promise) {
        await result;
      }
      return { ok: true, commandId: id };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, commandId: id, error: message };
    } finally {
      this.inFlight.delete(id);
    }
  }
}

export function createCommandRegistry(commands: readonly CommandDefinition[]): CommandRegistry {
  const registry = new CommandRegistry();
  registry.registerMany(commands);
  return registry;
}

export function loadCommandUsageStats(isGuestSession: boolean): CommandUsageStats {
  if (isGuestSession || typeof window === 'undefined') {
    return { recent: [], counts: {} };
  }
  try {
    const raw = localStorage.getItem(COMMAND_STATS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CommandUsageStats>;
      return {
        recent: Array.isArray(parsed.recent) ? parsed.recent.slice(0, MAX_RECENT_COMMANDS) : [],
        counts: parsed.counts && typeof parsed.counts === 'object' ? parsed.counts : {},
      };
    }
    // Fallback migration from legacy key
    const legacy = localStorage.getItem(LEGACY_RECENT_KEY);
    if (legacy) {
      const parsed = JSON.parse(legacy);
      if (Array.isArray(parsed)) {
        return { recent: parsed.slice(0, MAX_RECENT_COMMANDS), counts: {} };
      }
    }
  } catch {
    // Ignore storage errors
  }
  return { recent: [], counts: {} };
}

export function recordCommandUsage(
  commandId: string,
  prev: CommandUsageStats,
  isGuestSession: boolean,
): CommandUsageStats {
  const nextRecent = [commandId, ...prev.recent.filter((id) => id !== commandId)].slice(
    0,
    MAX_RECENT_COMMANDS,
  );
  const nextCounts: Record<string, number> = {
    ...prev.counts,
    [commandId]: (prev.counts[commandId] ?? 0) + 1,
  };

  // Bound counts map
  const keys = Object.keys(nextCounts);
  if (keys.length > MAX_TRACKED_COUNTS) {
    keys
      .sort((a, b) => (nextCounts[a] ?? 0) - (nextCounts[b] ?? 0))
      .slice(0, keys.length - MAX_TRACKED_COUNTS)
      .forEach((k) => delete nextCounts[k]);
  }

  const next: CommandUsageStats = { recent: nextRecent, counts: nextCounts };
  if (!isGuestSession && typeof window !== 'undefined') {
    try {
      localStorage.setItem(COMMAND_STATS_KEY, JSON.stringify(next));
      localStorage.setItem(LEGACY_RECENT_KEY, JSON.stringify(nextRecent));
    } catch {
      // Ignore storage quota errors
    }
  }
  return next;
}
