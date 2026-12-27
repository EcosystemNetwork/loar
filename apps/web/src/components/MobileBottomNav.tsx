/**
 * Mobile Bottom Nav
 *
 * Five-slot tab bar that sits fixed at the bottom of the viewport on
 * touch devices. Tabs come from `mobileTabs()` in `@/lib/navLinks` (Home plus
 * the first three desktop primary links); the last slot opens the full sidebar
 * menu in a sheet. Hides on `md` and up where the sidebar is visible.
 *
 * Pages that should stay clear of this bar add `pb-bottom-nav md:pb-0`
 * to their root container.
 */

import { Link, useMatchRoute } from '@tanstack/react-router';
import { useState } from 'react';
import {
  Home,
  Menu,
  Compass,
  Plus,
  BookOpen,
  Clapperboard,
  Rocket,
  Globe,
  Circle,
} from 'lucide-react';
import { useWalletAuth } from '@/lib/wallet-auth';
import { mobileTabs } from '@/lib/navLinks';
import { SidebarMenu } from '@/components/AppSidebar';
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet';
import type { ComponentType, SVGProps } from 'react';

type IconType = ComponentType<SVGProps<SVGSVGElement>>;

const ICONS: Record<string, IconType> = {
  '/': Home,
  '/discover': Compass,
  '/create': Plus,
  '/studio': Clapperboard,
  '/tokens': Rocket,
  '/wiki': BookOpen,
  '/world': Globe,
};

/**
 * Routes where the bottom nav should hide because the page is an
 * immersive surface that owns the bottom of the viewport (video
 * playback, fullscreen editors, modal-style flows).
 */
const HIDE_ON_ROUTES = [{ to: '/play/$universeId' as const }, { to: '/login' as const }] as const;

export default function MobileBottomNav() {
  const matchRoute = useMatchRoute();
  const [menuOpen, setMenuOpen] = useState(false);
  const { address } = useWalletAuth();
  const tabs = mobileTabs(!!address);

  // Hide on immersive routes (video player, fullscreen flows).
  if (HIDE_ON_ROUTES.some((r) => matchRoute(r))) {
    return null;
  }

  return (
    <nav
      aria-label="Primary"
      className="md:hidden fixed inset-x-0 bottom-0 z-40 border-t border-border/60 bg-background/95 backdrop-blur-xl pb-safe-nav"
    >
      <ul className="flex h-14 items-stretch">
        {tabs.map(({ to, label }) => {
          const Icon = ICONS[to] ?? Circle;
          const isActive = !!matchRoute(
            // Home only matches exactly; everything else matches its subtree.
            to === '/' ? { to } : { to, fuzzy: true }
          );
          return (
            <li key={to} className="flex-1">
              <Link
                to={to as any}
                aria-current={isActive ? 'page' : undefined}
                className={`flex h-full w-full flex-col items-center justify-center gap-0.5 text-[10px] font-medium tracking-wide transition-colors ${
                  isActive ? 'text-primary' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                <Icon
                  className={`h-5 w-5 transition-transform ${isActive ? 'scale-110' : ''}`}
                  aria-hidden="true"
                />
                <span>{label}</span>
              </Link>
            </li>
          );
        })}
        <li className="flex-1">
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={menuOpen}
            className="flex h-full w-full flex-col items-center justify-center gap-0.5 text-[10px] font-medium tracking-wide text-muted-foreground transition-colors hover:text-foreground"
          >
            <Menu className="h-5 w-5" aria-hidden="true" />
            <span>Menu</span>
          </button>
          <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
            <SheetContent side="left" aria-describedby={undefined}>
              <SheetTitle className="sr-only">Menu</SheetTitle>
              <SidebarMenu onNavigate={() => setMenuOpen(false)} />
            </SheetContent>
          </Sheet>
        </li>
      </ul>
    </nav>
  );
}
