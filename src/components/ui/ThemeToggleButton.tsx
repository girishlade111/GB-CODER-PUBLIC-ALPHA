import React from 'react';
import { Moon, Sun } from 'lucide-react';
import { useTheme } from '../../hooks/useTheme';

interface ThemeToggleButtonProps {
  compact?: boolean;
  showLabel?: boolean;
  className?: string;
  testId?: string;
}

/**
 * Accessible VS Code Dark Modern / Light Modern theme switcher.
 */
export const ThemeToggleButton: React.FC<ThemeToggleButtonProps> = ({
  compact = false,
  showLabel = true,
  className = '',
  testId = 'theme-toggle-btn',
}) => {
  const { theme, toggleTheme, isDark } = useTheme();
  const nextLabel = isDark ? 'Switch to Light theme' : 'Switch to Dark theme';

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={nextLabel}
      aria-pressed={!isDark}
      title={nextLabel}
      data-testid={testId}
      data-current-theme={theme}
      className={
        compact
          ? `inline-flex h-6 items-center gap-1 rounded-[2px] px-1.5 text-[11px] font-medium text-[var(--vscode-titleBar-activeForeground)] transition-colors hover:bg-[var(--vscode-list-hoverBackground)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${className}`
          : `inline-flex h-8 items-center gap-1.5 rounded-[4px] border border-stroke-subtle bg-surface-raised px-2.5 text-xs font-medium text-content-secondary transition-colors hover:border-stroke-strong hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${className}`
      }
    >
      {isDark ? (
        <Sun className="h-3.5 w-3.5 shrink-0" aria-hidden />
      ) : (
        <Moon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      )}
      {showLabel && <span>{isDark ? 'Dark' : 'Light'}</span>}
    </button>
  );
};

export default ThemeToggleButton;
