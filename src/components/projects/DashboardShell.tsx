import React, { useEffect, useState } from 'react';
import {
  BookOpen,
  FolderKanban,
  Folders,
  HardDrive,
  LayoutDashboard,
  LayoutTemplate,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  X,
} from 'lucide-react';
import LadeStackLogo from '../LadeStackLogo';
import ThemeToggleButton from '../ui/ThemeToggleButton';
import UserAccountMenu from '../auth/UserAccountMenu';
import { VscBadge, VscButton } from '../ui/vscPrimitives';
import type { DashboardSection } from '../../utils/appRoutes';
import { useAuth } from '../../features/auth/useAuth';

const SIDEBAR_COLLAPSED_KEY = 'gbcoder_sidebar_collapsed';

interface NavItem {
  id: DashboardSection;
  label: string;
  icon: React.ReactNode;
  badge?: string;
}

export interface DashboardShellProps {
  activeSection: DashboardSection;
  onNavigateSection: (section: DashboardSection) => void;
  onCreateNew: () => void;
  projectSearch: string;
  onProjectSearchChange: (query: string) => void;
  localProjectCount: number;
  collectionCount?: number;
  children: React.ReactNode;
}

export const DashboardShell: React.FC<DashboardShellProps> = ({
  activeSection,
  onNavigateSection,
  onCreateNew,
  projectSearch,
  onProjectSearchChange,
  localProjectCount,
  collectionCount = 0,
  children,
}) => {
  const { user: authUser } = useAuth();
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const toggleCollapsed = () => {
    setIsCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        // Ignore restricted storage
      }
      return next;
    });
  };

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMobileMenuOpen(false);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [mobileMenuOpen]);

  const navItems: NavItem[] = [
    {
      id: 'home',
      label: 'Dashboard',
      icon: <LayoutDashboard className="h-4 w-4 shrink-0" aria-hidden />,
    },
    {
      id: 'projects',
      label: 'Projects',
      icon: <FolderKanban className="h-4 w-4 shrink-0" aria-hidden />,
      badge: localProjectCount > 0 ? String(localProjectCount) : undefined,
    },
    {
      id: 'collections',
      label: 'Collections',
      icon: <Folders className="h-4 w-4 shrink-0" aria-hidden />,
      badge: collectionCount > 0 ? String(collectionCount) : undefined,
    },
    {
      id: 'templates',
      label: 'Templates',
      icon: <LayoutTemplate className="h-4 w-4 shrink-0" aria-hidden />,
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: <Settings className="h-4 w-4 shrink-0" aria-hidden />,
    },
  ];

  const handleSelectNav = (section: DashboardSection) => {
    setMobileMenuOpen(false);
    onNavigateSection(section);
  };

  const handleTopSearchChange = (value: string) => {
    onProjectSearchChange(value);
    if (value.trim() && activeSection !== 'projects') {
      onNavigateSection('projects');
    }
  };

  const handleTopSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (activeSection !== 'projects') {
      onNavigateSection('projects');
    }
  };

  return (
    <div
      className="flex min-h-screen flex-col bg-surface-canvas text-content-primary overflow-x-hidden"
      data-testid="project-dashboard"
    >
      {/* Persistent Top Navigation Bar */}
      <header
        className="sticky top-0 z-30 flex h-12 shrink-0 items-center justify-between gap-1.5 sm:gap-2 border-b border-stroke-subtle bg-surface-base px-2 sm:px-4"
        data-testid="dashboard-topbar"
      >
        {/* Left: Sidebar toggles & Branding */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2 md:flex-initial">
          <button
            type="button"
            onClick={() => setMobileMenuOpen((open) => !open)}
            aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            aria-expanded={mobileMenuOpen}
            data-testid="mobile-sidebar-toggle"
            className="inline-flex h-8 w-8 items-center justify-center rounded-[4px] text-content-secondary transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent md:hidden"
          >
            {mobileMenuOpen ? <X className="h-4 w-4" aria-hidden /> : <Menu className="h-4 w-4" aria-hidden />}
          </button>

          <button
            type="button"
            onClick={toggleCollapsed}
            aria-label={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!isCollapsed}
            data-testid="desktop-sidebar-toggle"
            title={isCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="hidden h-8 w-8 items-center justify-center rounded-[4px] text-content-secondary transition-colors hover:bg-surface-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent md:inline-flex"
          >
            {isCollapsed ? (
              <PanelLeftOpen className="h-4 w-4" aria-hidden />
            ) : (
              <PanelLeftClose className="h-4 w-4" aria-hidden />
            )}
          </button>

          <button
            type="button"
            onClick={() => handleSelectNav('home')}
            className="flex min-w-0 items-center rounded-[4px] py-1 pr-1.5 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
            aria-label="GB Coder Dashboard Home"
          >
            <LadeStackLogo size={24} subtitle="GB Coder" compactOnMobile />
          </button>
        </div>

        {/* Center: Global Project Search */}
        <form
          onSubmit={handleTopSearchSubmit}
          className="hidden flex-1 max-w-md md:block"
          role="search"
          aria-label="Search workspace projects"
        >
          <div className="relative flex items-center">
            <Search
              className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-content-muted"
              aria-hidden
            />
            <input
              type="text"
              value={projectSearch}
              onChange={(e) => handleTopSearchChange(e.target.value)}
              placeholder="Search projects..."
              aria-label="Global project search"
              data-testid="topbar-search-input"
              className="h-8 w-full rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] pl-8 pr-7 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] transition-colors focus:border-accent focus:outline-none"
            />
            {projectSearch && (
              <button
                type="button"
                onClick={() => onProjectSearchChange('')}
                aria-label="Clear project search"
                className="absolute right-2 text-content-muted hover:text-content-primary"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            )}
          </div>
        </form>

        {/* Right: Actions, Docs, Theme, Account */}
        <div className="flex shrink-0 items-center gap-1 sm:gap-2">
          <VscButton
            variant="primary"
            size="sm"
            onClick={onCreateNew}
            data-testid="shell-new-project"
            icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
          >
            <span className="hidden sm:inline">New Project</span>
            <span className="sm:hidden">New</span>
          </VscButton>

          <VscButton
            variant={activeSection === 'docs' ? 'secondary' : 'ghost'}
            size="sm"
            onClick={() => handleSelectNav('docs')}
            data-testid="topbar-docs-btn"
            title="Documentation"
            icon={<BookOpen className="h-3.5 w-3.5" aria-hidden />}
          >
            <span className="hidden lg:inline">Docs</span>
          </VscButton>

          <ThemeToggleButton showLabel={false} className="sm:px-2" />

          <UserAccountMenu compact returnPath="/app" />
        </div>
      </header>

      {/* Shell Body: Collapsible Sidebar + Main Content */}
      <div className="flex min-h-0 flex-1">
        {/* Mobile Sidebar Drawer Backdrop */}
        {mobileMenuOpen && (
          <div
            className="fixed inset-0 z-40 bg-black/50 md:hidden"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden
          />
        )}

        {/* Sidebar Navigation */}
        <aside
          aria-label="Dashboard navigation"
          data-testid="dashboard-sidebar"
          data-collapsed={isCollapsed}
          className={`fixed inset-y-0 left-0 z-40 flex flex-col border-r border-stroke-subtle bg-surface-base pt-12 transition-all duration-150 md:static md:z-auto md:pt-0 ${
            mobileMenuOpen ? 'translate-x-0 w-60' : '-translate-x-full md:translate-x-0'
          } ${isCollapsed ? 'md:w-14' : 'md:w-56'}`}
        >
          <nav className="flex-1 space-y-1 p-2">
            {navItems.map((item) => {
              const isActive = activeSection === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleSelectNav(item.id)}
                  aria-current={isActive ? 'page' : undefined}
                  aria-label={item.label}
                  title={isCollapsed ? item.label : undefined}
                  data-testid={`sidebar-nav-${item.id}`}
                  className={`flex w-full items-center gap-2.5 rounded-[4px] px-2.5 py-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                    isActive
                      ? 'bg-[var(--vscode-list-activeSelectionBackground)] text-[var(--vscode-list-activeSelectionForeground)]'
                      : 'text-content-secondary hover:bg-surface-hover hover:text-content-primary'
                  } ${isCollapsed ? 'md:justify-center md:px-0' : 'justify-between'}`}
                >
                  <span className="flex min-w-0 items-center gap-2.5">
                    {item.icon}
                    <span className={`truncate ${isCollapsed ? 'md:hidden' : ''}`}>
                      {item.label}
                    </span>
                  </span>
                  {item.badge && (
                    <span className={`${isCollapsed ? 'md:hidden' : ''}`}>
                      <VscBadge tone={isActive ? 'accent' : 'neutral'}>{item.badge}</VscBadge>
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Local-first & Account Status Footer */}
          <div
            className={`border-t border-stroke-subtle p-3 text-[11px] text-content-muted ${
              isCollapsed ? 'md:hidden' : ''
            }`}
          >
            <div className="flex items-center gap-1.5 font-medium text-content-secondary">
              <HardDrive className="h-3.5 w-3.5 text-accent shrink-0" aria-hidden />
              <span className="truncate">Local-First Workspace</span>
            </div>
            <p className="mt-1 text-[10px] leading-snug text-content-muted">
              {authUser
                ? 'Signed in. Local IndexedDB and private cloud sync ready.'
                : 'Guest mode. Projects save locally without sign-in.'}
            </p>
          </div>
        </aside>

        {/* Main Workspace Surface */}
        <main className="min-w-0 flex-1 overflow-y-auto bg-surface-canvas">
          {children}
        </main>
      </div>
    </div>
  );
};

export default DashboardShell;
