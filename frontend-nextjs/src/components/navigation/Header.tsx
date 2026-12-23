'use client';

import Image from 'next/image';
import Link from 'next/link';
import {
  Heart, GitCompare, Home, Upload, Trash2, User, LogOut, Settings, LogIn, BookOpen, ChevronDown, Menu, Users, ClipboardList, UserCheck, CalendarDays, Globe,
} from 'lucide-react';
import { useRouter, usePathname } from 'next/navigation';
import { useRef, useState, type ComponentType } from 'react';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import * as Dialog from '@radix-ui/react-dialog';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useFavorites } from '@/contexts/FavoritesContext';
import { useCompare } from '@/contexts/CompareContext';
import { useAuth } from '@/contexts/AuthContext';
import { useScouting } from '@/contexts/ScoutingContext';
import { useMyTeam } from '@/contexts/MyTeamContext';
import { MY_TEAM_PROGRAMS } from '@/lib/myTeam';
import LoginModal from '@/components/auth/LoginModal';

type Icon = ComponentType<{ className?: string }>;
interface NavLink { icon: Icon; label: string; path: string; count?: number }

const menuContent = 'z-[60] min-w-[13rem] rounded-md border border-gray-200 bg-white p-1 shadow-lg';
const menuItem = 'flex w-full min-w-0 cursor-pointer select-none items-center gap-2 rounded px-3 py-2 text-sm text-gray-700 outline-none '
  + 'data-[highlighted]:bg-gray-100 data-[highlighted]:text-gray-900 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 '
  + '[&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0';
const menuSeparator = 'my-1 h-px bg-gray-100';
const activeButton = 'bg-gradient-to-r from-blue-600 to-purple-600 text-white hover:text-white';
const idleButton = 'text-gray-600 hover:text-gray-900';

function CountBadge({ count, active = false }: { count: number; active?: boolean }) {
  if (!count) return null;
  return (
    <span className={`ml-auto inline-flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs font-medium ${
      active ? 'bg-white/20 text-white' : 'bg-blue-100 text-blue-700'}`}>
      {count}
    </span>
  );
}

/** A real link as a menu item: Enter or click navigates, and it opens in a new tab like any link. */
function MenuLink({ link, current }: { link: NavLink; current: boolean }) {
  const Icon = link.icon;
  return (
    <DropdownMenu.Item asChild className={menuItem}>
      <Link href={link.path} aria-current={current ? 'page' : undefined}>
        <Icon />
        <span className="truncate">{link.label}</span>
        <CountBadge count={link.count ?? 0} />
      </Link>
    </DropdownMenu.Item>
  );
}

export function Header() {
  const router = useRouter();
  const pathname = usePathname();
  const { favorites, clearFavorites } = useFavorites();
  const { compareList, clearCompare } = useCompare();
  const { user, isAuthenticated, logout, hasPermission } = useAuth();
  const { store: scoutingStore } = useScouting();
  const { followed } = useMyTeam();
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [isClearOpen, setIsClearOpen] = useState(false);
  // The dialog opens from a menu that closes; focus goes back to that menu's button
  const teamsTriggerRef = useRef<HTMLButtonElement>(null);
  const phoneTriggerRef = useRef<HTMLButtonElement>(null);

  const hasItemsToClear = favorites.length > 0 || compareList.length > 0;
  const isActive = (path: string) => (path === '/' ? pathname === '/' : pathname.startsWith(path));

  const teamLinks: NavLink[] = [
    { icon: Heart, label: 'Favorites', path: '/favorites', count: favorites.length },
    { icon: GitCompare, label: 'Compare', path: '/compare', count: compareList.length },
    { icon: ClipboardList, label: 'Scouting', path: '/scout', count: Object.keys(scoutingStore.events).length },
  ];
  const adminLinks: NavLink[] = [
    ...(isAuthenticated && hasPermission('upload:create') ? [{ icon: Upload, label: 'Upload', path: '/upload' }] : []),
    ...(isAuthenticated && hasPermission('admin:access') ? [{ icon: Settings, label: 'Admin', path: '/admin' }] : []),
  ];
  // The followed team of each program ("My team: 1234A"); the program is named when both are followed
  const followedTeams = MY_TEAM_PROGRAMS.flatMap(p => {
    const t = followed(p);
    return t ? [{ program: p, number: t.number }] : [];
  });
  // Never "current": the team page has its own top bar, not this Header.
  const myTeamItems = followedTeams.map(({ program, number }) => {
    const link: NavLink = {
      icon: UserCheck,
      label: `My team: ${number}${followedTeams.length > 1 ? ` (${program === 'VEXIQ' ? 'VEX IQ' : 'VRC'})` : ''}`,
      path: `/team/${encodeURIComponent(number)}?matchType=${program}`,
    };
    return <MenuLink key={link.path} link={link} current={false} />;
  });
  const teamsActive = teamLinks.some(l => isActive(l.path));
  const teamsCount = favorites.length + compareList.length;

  const clearAllStorage = () => {
    clearFavorites();
    clearCompare();
    localStorage.removeItem('vex-scouting-favorites');
    localStorage.removeItem('vex-scouting-compare');
    setIsClearOpen(false);
  };

  const handleLogout = async () => {
    await logout();
    router.push('/');
  };

  const clearItem = (
    <DropdownMenu.Item className={cn(menuItem, 'text-red-600 data-[highlighted]:bg-red-50 data-[highlighted]:text-red-700')}
      disabled={!hasItemsToClear} onSelect={() => setIsClearOpen(true)}>
      <Trash2 />
      <span className="truncate">Clear saved lists…</span>
    </DropdownMenu.Item>
  );
  const menuLink = (link: NavLink) => <MenuLink key={link.path} link={link} current={isActive(link.path)} />;

  const topLink = (link: NavLink) => {
    const Icon = link.icon;
    const active = isActive(link.path);
    return (
      <Button key={link.path} asChild variant={active ? 'default' : 'ghost'} size="sm"
        className={`flex items-center gap-2 ${active ? activeButton : idleButton}`}>
        <Link href={link.path} aria-current={active ? 'page' : undefined}>
          <Icon className="h-4 w-4" />
          <span>{link.label}</span>
        </Link>
      </Button>
    );
  };

  return (
    <>
      <header className="bg-white/80 backdrop-blur-md border-b border-gray-200 sticky top-0 z-50">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            {/* Logo */}
            <Link href="/" className="flex shrink-0 items-center space-x-3 whitespace-nowrap" aria-label="VEX Scouting home">
              <Image src="/icon.svg" alt="VEX Scouting logo" width={32} height={32} className="h-8 w-8" priority />
              <span className="text-xl font-bold bg-gradient-to-r from-blue-600 to-purple-600 bg-clip-text text-transparent">
                VEX Scouting
              </span>
            </Link>

            {/* Desktop */}
            <nav className="hidden lg:flex items-center gap-1" aria-label="Main">
              {topLink({ icon: Home, label: 'Home', path: '/' })}
              {topLink({ icon: Globe, label: 'Rankings', path: '/rankings' })}
              {topLink({ icon: CalendarDays, label: 'Matches', path: '/matches' })}

              <DropdownMenu.Root modal={false}>
                <DropdownMenu.Trigger asChild>
                  <Button ref={teamsTriggerRef} variant={teamsActive ? 'default' : 'ghost'} size="sm"
                    aria-label={teamsCount ? `My Teams, ${teamsCount} saved` : 'My Teams'}
                    className={`flex items-center gap-2 ${teamsActive ? activeButton : idleButton}`}>
                    <Users className="h-4 w-4" />
                    <span>My Teams</span>
                    <CountBadge count={teamsCount} active={teamsActive} />
                    <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                  </Button>
                </DropdownMenu.Trigger>
                <DropdownMenu.Portal>
                  <DropdownMenu.Content align="start" sideOffset={6} className={menuContent}>
                    {myTeamItems}
                    {myTeamItems.length > 0 && <DropdownMenu.Separator className={menuSeparator} />}
                    {teamLinks.map(menuLink)}
                    <DropdownMenu.Separator className={menuSeparator} />
                    {clearItem}
                  </DropdownMenu.Content>
                </DropdownMenu.Portal>
              </DropdownMenu.Root>

              {topLink({ icon: BookOpen, label: 'Guide', path: '/guide' })}

              <div className="h-4 w-px bg-gray-200 mx-2" />
              {isAuthenticated ? (
                <DropdownMenu.Root modal={false}>
                  <DropdownMenu.Trigger asChild>
                    <Button variant="ghost" size="sm" aria-label={`Account: ${user?.username ?? ''}`} className={`flex items-center gap-2 ${idleButton}`}>
                      <User className="h-4 w-4" />
                      <span className="hidden xl:inline max-w-[8rem] truncate">{user?.username}</span>
                      <span className="hidden xl:inline text-xs bg-blue-100 text-blue-700 px-2 py-0.5 rounded-full">{user?.role}</span>
                      <ChevronDown className="h-3.5 w-3.5 opacity-70" />
                    </Button>
                  </DropdownMenu.Trigger>
                  <DropdownMenu.Portal>
                    <DropdownMenu.Content align="end" sideOffset={6} className={menuContent}>
                      <div className="max-w-[16rem] px-3 py-2">
                        <p className="truncate text-sm font-medium text-gray-900">{user?.username}</p>
                        <p className="truncate text-xs text-gray-500">{user?.email}</p>
                      </div>
                      <DropdownMenu.Separator className={menuSeparator} />
                      {adminLinks.map(menuLink)}
                      {adminLinks.length > 0 && <DropdownMenu.Separator className={menuSeparator} />}
                      <DropdownMenu.Item className={menuItem} onSelect={handleLogout}>
                        <LogOut />
                        <span>Sign Out</span>
                      </DropdownMenu.Item>
                    </DropdownMenu.Content>
                  </DropdownMenu.Portal>
                </DropdownMenu.Root>
              ) : (
                <Button variant="ghost" size="sm" onClick={() => setIsLoginModalOpen(true)}
                  className={`flex items-center gap-2 ${idleButton}`}>
                  <LogIn className="h-4 w-4" />
                  <span>Sign In</span>
                </Button>
              )}
            </nav>

            {/* Phone and tablet: everything in one menu */}
            <DropdownMenu.Root modal={false}>
              <DropdownMenu.Trigger asChild>
                <Button ref={phoneTriggerRef} variant="ghost" className={`lg:hidden relative h-10 w-10 p-0 ${idleButton}`}
                  aria-label={teamsCount ? `Menu, ${teamsCount} saved teams` : 'Menu'}>
                  <Menu className="h-5 w-5" />
                  {teamsCount > 0 && <span aria-hidden className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-blue-600" />}
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Portal>
                <DropdownMenu.Content align="end" sideOffset={6}
                  className={`${menuContent} w-60 max-h-[var(--radix-dropdown-menu-content-available-height)] overflow-y-auto`}>
                  {menuLink({ icon: Home, label: 'Home', path: '/' })}
                  {menuLink({ icon: Globe, label: 'Rankings', path: '/rankings' })}
                  {menuLink({ icon: CalendarDays, label: 'Matches', path: '/matches' })}
                  <DropdownMenu.Label className="px-3 pt-2 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-400">
                    My Teams
                  </DropdownMenu.Label>
                  {myTeamItems}
                  {myTeamItems.length > 0 && <DropdownMenu.Separator className={menuSeparator} />}
                  {teamLinks.map(menuLink)}
                  {clearItem}
                  <DropdownMenu.Separator className={menuSeparator} />
                  {menuLink({ icon: BookOpen, label: 'Guide', path: '/guide' })}
                  <DropdownMenu.Separator className={menuSeparator} />
                  {adminLinks.map(menuLink)}
                  {isAuthenticated ? (
                    <DropdownMenu.Item className={menuItem} onSelect={handleLogout}>
                      <LogOut />
                      <span className="truncate">Sign Out{user?.username ? ` (${user.username})` : ''}</span>
                    </DropdownMenu.Item>
                  ) : (
                    <DropdownMenu.Item className={menuItem} onSelect={() => setIsLoginModalOpen(true)}>
                      <LogIn />
                      <span>Sign In</span>
                    </DropdownMenu.Item>
                  )}
                </DropdownMenu.Content>
              </DropdownMenu.Portal>
            </DropdownMenu.Root>
          </div>
        </div>
      </header>

      <LoginModal isOpen={isLoginModalOpen} onClose={() => setIsLoginModalOpen(false)} />

      {/* Clearing used to happen on one click; now it asks first */}
      <Dialog.Root open={isClearOpen} onOpenChange={setIsClearOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[70] bg-black/40" />
          <Dialog.Content
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              const visible = [teamsTriggerRef.current, phoneTriggerRef.current].find(b => b && b.offsetParent !== null);
              visible?.focus();
            }}
            className="fixed left-1/2 top-1/2 z-[71] w-[calc(100%-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-lg bg-white p-5 shadow-xl">
            <Dialog.Title className="text-base font-semibold text-gray-900">Clear saved lists?</Dialog.Title>
            <Dialog.Description className="mt-2 text-sm text-gray-600">
              This removes {favorites.length} favorite{favorites.length === 1 ? '' : 's'} and {compareList.length} team
              {compareList.length === 1 ? '' : 's'} in Compare from this browser. It can&apos;t be undone.
            </Dialog.Description>
            <div className="mt-5 flex justify-end gap-2">
              <Dialog.Close asChild>
                <Button variant="outline" size="sm">Cancel</Button>
              </Dialog.Close>
              <Button size="sm" className="bg-red-600 text-white hover:bg-red-700" onClick={clearAllStorage}>
                Clear
              </Button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}
