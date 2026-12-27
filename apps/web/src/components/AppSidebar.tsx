/**
 * App Sidebar — the site's global navigation (replaces the old top header).
 *
 * Desktop/tablet (md+): a sticky left column that collapses to an icon rail;
 * the choice is remembered per browser. Phones don't render it: the bottom tab
 * bar's "Menu" tab opens `SidebarMenu` in a sheet instead.
 *
 * All link data comes from `@/lib/navLinks`.
 */
import { useLayoutEffect, useState } from 'react';
import { Link, useMatchRoute, useRouterState } from '@tanstack/react-router';
import {
  Activity,
  BookOpen,
  Bot,
  Circle,
  Clapperboard,
  Compass,
  Cpu,
  Gift,
  Globe,
  Home,
  Landmark,
  LogIn,
  MapPin,
  Orbit,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Rocket,
  Store,
  Tag,
  Trophy,
  UserSquare2,
  type LucideIcon,
} from 'lucide-react';
import { LoarBalance } from '@/components/LoarBalance';
import { LoarLogo } from '@/components/LoarLogo';
import { NotificationBell } from '@/components/social/NotificationBell';
import { WalletConnectButton } from '@/components/wallet-connect-button';
import { cn } from '@/lib/utils';
import { useWalletAuth } from '@/lib/wallet-auth';
import {
  AUTH_ROUTES,
  needsExactMatch,
  primaryLinks,
  visibleAccountGroups,
  visibleExploreLinks,
  type NavLink,
} from '@/lib/navLinks';

const ICONS: Record<string, LucideIcon> = {
  '/discover': Compass,
  '/create': Plus,
  '/studio': Clapperboard,
  '/tokens': Rocket,
  '/wiki': BookOpen,
  '/pricing': Tag,
  '/world': Globe,
  '/market': Store,
  '/marketplace/likeness': UserSquare2,
  '/governance': Landmark,
  '/bounties': Gift,
  '/points-leaderboard': Trophy,
  '/activity': Activity,
  '/agents/discover': Bot,
  '/compute': Cpu,
  '/residency': MapPin,
};

const STORAGE_KEY = 'loar-sidebar-collapsed';

/** Saved choice, else collapsed on tablets where a full column costs too much. */
function initialCollapsed(): boolean {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved !== null) return saved === '1';
  } catch {
    // Storage blocked: fall through to the width default.
  }
  return window.innerWidth < 1024;
}

const itemClass = (active: boolean, collapsed: boolean) =>
  cn(
    'flex h-9 items-center gap-3 rounded-lg text-sm font-medium transition-colors',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
    collapsed ? 'w-9 justify-center' : 'px-2.5',
    active
      ? 'bg-primary/15 text-primary'
      : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
  );

/** Home and Universes share the `/` route and differ only by `?tab=`. */
function HomeLinks({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const current = useRouterState({
    select: (s) => {
      if (s.location.pathname !== '/') return null;
      return (s.location.search as { tab?: string }).tab === 'universes' ? 'universes' : 'home';
    },
  });
  return (
    <>
      {(
        [
          { id: 'home', label: 'Home', icon: Home, search: {} },
          {
            id: 'universes',
            label: 'Universes',
            icon: Orbit,
            search: { tab: 'universes' as const },
          },
        ] as const
      ).map(({ id, label, icon: Icon, search }) => (
        <Link
          key={id}
          to="/"
          search={search}
          onClick={onNavigate}
          aria-label={collapsed ? label : undefined}
          aria-current={current === id ? 'page' : undefined}
          title={collapsed ? label : undefined}
          className={itemClass(current === id, collapsed)}
        >
          <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />
          {!collapsed && <span className="truncate">{label}</span>}
        </Link>
      ))}
    </>
  );
}

function NavItems({
  links,
  collapsed,
  onNavigate,
  withIcons = true,
}: {
  links: NavLink[];
  collapsed: boolean;
  onNavigate?: () => void;
  withIcons?: boolean;
}) {
  const matchRoute = useMatchRoute();
  return (
    <>
      {links.map(({ to, label }) => {
        const Icon = ICONS[to] ?? Circle;
        const active = !!matchRoute({ to: to as any, fuzzy: !needsExactMatch(to, links) });
        return (
          <Link
            key={to}
            to={to as any}
            onClick={onNavigate}
            aria-label={collapsed ? label : undefined}
            aria-current={active ? 'page' : undefined}
            title={collapsed ? label : undefined}
            className={itemClass(active, collapsed)}
          >
            {withIcons && <Icon className="h-[18px] w-[18px] shrink-0" aria-hidden />}
            {!collapsed && <span className="truncate">{label}</span>}
          </Link>
        );
      })}
    </>
  );
}

function GroupLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-2.5 pb-1 pt-4 text-xs font-medium text-muted-foreground/70">{children}</p>
  );
}

/** Full link list for the phone menu sheet, account rooms included. */
export function SidebarMenu({ onNavigate }: { onNavigate: () => void }) {
  const { address } = useWalletAuth();
  const signedIn = !!address;
  const explore = visibleExploreLinks(signedIn);
  return (
    <div className="flex flex-col gap-0.5 pb-6">
      <div className="mb-3 flex flex-wrap items-center gap-2 pr-8">
        {signedIn && <LoarBalance />}
        <WalletConnectButton size="sm" />
      </div>
      <nav aria-label="Menu" className="flex flex-col gap-0.5">
        <HomeLinks collapsed={false} onNavigate={onNavigate} />
        <NavItems links={primaryLinks(signedIn)} collapsed={false} onNavigate={onNavigate} />
        {explore.length > 0 && <GroupLabel>Explore</GroupLabel>}
        <NavItems links={explore} collapsed={false} onNavigate={onNavigate} />
        {signedIn &&
          visibleAccountGroups().map((g) => (
            <div key={g.label}>
              <GroupLabel>{g.label}</GroupLabel>
              <NavItems
                links={g.links}
                collapsed={false}
                onNavigate={onNavigate}
                withIcons={false}
              />
            </div>
          ))}
      </nav>
    </div>
  );
}

export default function AppSidebar() {
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const { address } = useWalletAuth();
  // `address` hydrates from localStorage synchronously, so keying on it (not
  // `isAuthenticated`, which waits for /auth/me) avoids flashing signed-out nav.
  const signedIn = !!address;
  const onAuthPage = useRouterState({ select: (s) => AUTH_ROUTES.has(s.location.pathname) });

  // Viewport-fixed bars (cookie banner) read this to start beside the sidebar.
  const width = onAuthPage ? undefined : collapsed ? '4rem' : '15rem';
  useLayoutEffect(() => {
    const root = document.documentElement;
    if (width) root.style.setProperty('--sidebar-open-w', width);
    else root.style.removeProperty('--sidebar-open-w');
    return () => {
      root.style.removeProperty('--sidebar-open-w');
    };
  }, [width]);

  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Not persisted; the toggle still works for this visit.
    }
  };

  // Auth pages carry their own large logo and no app nav, just a way out.
  if (onAuthPage) {
    return (
      <header className="absolute right-4 top-4 z-50">
        <Link to="/" className="text-[13px] text-muted-foreground hover:text-foreground">
          Back to home
        </Link>
      </header>
    );
  }

  const explore = visibleExploreLinks(signedIn);
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;

  return (
    // <header>: still the page's banner landmark (logo, nav, account), laid out
    // as a column. Keep it free of transform/filter: the notification panel
    // inside is position: fixed and must resolve against the viewport.
    <header
      data-collapsed={collapsed}
      className={cn(
        'sticky top-0 z-50 hidden h-svh shrink-0 flex-col border-r border-border/60 bg-background md:flex',
        collapsed ? 'w-16' : 'w-60'
      )}
    >
      <div
        className={cn(
          'flex shrink-0 items-center gap-2 py-3',
          collapsed ? 'flex-col px-2' : 'justify-between pl-4 pr-3'
        )}
      >
        <Link to="/" aria-label="LOAR home" className="shrink-0 overflow-hidden">
          <LoarLogo markOnly={collapsed} />
        </Link>
        <button
          type="button"
          onClick={toggle}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          aria-controls="app-sidebar-nav"
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ToggleIcon className="h-[18px] w-[18px]" aria-hidden />
        </button>
      </div>

      <nav
        id="app-sidebar-nav"
        aria-label="Primary"
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-3 pb-3 scrollbar-none',
          collapsed && 'items-center'
        )}
      >
        <HomeLinks collapsed={collapsed} />
        <NavItems links={primaryLinks(signedIn)} collapsed={collapsed} />
        {explore.length > 0 &&
          (collapsed ? (
            <span aria-hidden className="my-2 h-px w-6 shrink-0 bg-border" />
          ) : (
            <GroupLabel>Explore</GroupLabel>
          ))}
        <NavItems links={explore} collapsed={collapsed} />
      </nav>

      <div
        className={cn(
          'flex shrink-0 gap-2 border-t border-border/60 p-3',
          collapsed ? 'flex-col items-center' : 'flex-wrap items-center justify-between'
        )}
      >
        {signedIn ? (
          <>
            <LoarBalance compact={collapsed} />
            <NotificationBell />
            <WalletConnectButton size="sm" iconOnly={collapsed} />
          </>
        ) : collapsed ? (
          <Link to="/login" aria-label="Sign in" title="Sign in" className={itemClass(false, true)}>
            <LogIn className="h-[18px] w-[18px]" aria-hidden />
          </Link>
        ) : (
          <>
            <WalletConnectButton size="sm" />
            <Link
              to="/create"
              className="inline-flex h-8 items-center rounded-full bg-primary px-4 text-[13px] font-semibold text-primary-foreground transition-colors hover:bg-primary/90"
            >
              Start creating
            </Link>
          </>
        )}
      </div>
    </header>
  );
}
