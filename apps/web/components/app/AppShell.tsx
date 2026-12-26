'use client';

import Link from 'next/link';
import Image from 'next/image';
import { FaXTwitter } from 'react-icons/fa6';
import { BellWordmark } from '@/components/ui/Logo';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { ArrowLeftRight, BriefcaseBusiness, ChartNoAxesColumnIncreasing, Plus, Menu, ShieldCheck, X, BellRing } from 'lucide-react';
import { FundingProvider } from '@/components/wallet/Funding';
import { WalletButton } from '@/components/wallet/WalletButton';
import { PhaseBadge } from '@/components/ui/primitives';
import { MainnetStatusBanner } from '@/components/app/MainnetStatusBanner';
import { WalletProvider, useWallet } from '@/lib/wallet';
import { SmoothScroll } from '@/lib/motion';
import { cn } from '@/lib/format';
import { nowWeekMinuteET, phaseAtWeekMinute, formatWeekMinute } from '@/lib/policy';

const NAV_GROUPS = [
  { label: 'Markets', items: [
    { href: '/pools', label: 'Pools', detail: 'Browse pool policies', icon: ChartNoAxesColumnIncreasing },
    { href: '/auction', label: 'Auction', detail: 'Opening Bell batch', icon: BellRing },
    { href: '/swap', label: 'Swap', detail: 'Quote through BellRouter', icon: ArrowLeftRight },
  ] },
  { label: 'Liquidity', items: [
    { href: '/create', label: 'Create pool', detail: 'Preview pool settings', icon: Plus },
    { href: '/positions', label: 'Positions', detail: 'Manage wallet positions', icon: BriefcaseBusiness },
    { href: '/vault', label: 'Vault', detail: 'Post-quantum positions', icon: ShieldCheck },
  ] },
  { label: 'Reference', items: [
    { href: '/protocol', label: 'Protocol', detail: 'Rules and contracts', icon: ShieldCheck },
  ] },
] as const;

const PAGE_NAMES: Record<string, string> = {
  '/pools': 'Pools',
  '/auction': 'Auction',
  '/pool': 'Pool',
  '/swap': 'Swap',
  '/create': 'Create',
  '/positions': 'Positions',
  '/vault': 'Vault',
  '/protocol': 'Protocol',
  '/privacy': 'Privacy',
  '/terms': 'Terms',
  '/cookies': 'Cookies',
};

const ROUTE_ORDER = ['/pools', '/auction', '/pool', '/swap', '/create', '/positions', '/vault', '/protocol', '/privacy', '/terms', '/cookies'];
const routeRank = (value: string) => {
  const normalized = value.length > 1 && value.endsWith('/') ? value.slice(0, -1) : value;
  const index = ROUTE_ORDER.indexOf(normalized);
  return index === -1 ? 0 : index;
};

function MarketClock({ minute }: { minute: number | null }) {
  if (minute === null) return <span className="app-market-time" aria-hidden="true" />;
  const formatted = formatWeekMinute(minute);
  return (
    <span className="app-market-time" title="Scheduled market phase preview; onchain state is authoritative.">
      <span>{formatted.day} {formatted.time} ET</span>
      <PhaseBadge phase={phaseAtWeekMinute(minute)} />
    </span>
  );
}

function SidebarSession({ minute }: { minute: number | null }) {
  if (minute === null) return <div className="app-sidebar__session" aria-hidden="true" />;
  const formatted = formatWeekMinute(minute);
  const phase = phaseAtWeekMinute(minute);
  return (
    <section className="app-sidebar__session" aria-label="Scheduled market session preview">
      <div className="app-sidebar__session-heading">
        <span className="app-sidebar__section-label">Market session</span>
        <span className="app-sidebar__session-note">Schedule</span>
      </div>
      <div className="app-sidebar__session-state">
        <PhaseBadge phase={phase} />
        <span>{formatted.day} · {formatted.time} ET</span>
      </div>
      <p>Scheduled preview. Pool policy onchain controls swaps.</p>
    </section>
  );
}

function ChainGuard() {
  const wallet = useWallet();
  if (!wallet.wrongChain && !wallet.error) return null;
  return (
    <div role="alert" data-state={wallet.wrongChain ? 'warning' : 'error'} className="app-chain-guard">
      {wallet.wrongChain
        ? 'Wrong network. Switch to Robinhood Chain Mainnet (4663) before continuing.'
        : wallet.error}
    </div>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [minute, setMinute] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setMinute(nowWeekMinuteET());
    tick();
    const id = window.setInterval(tick, 15_000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => setMobileOpen(false), [path]);
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, []);

  const previousPath = useRef(path);
  const routeDirection = routeRank(path) >= routeRank(previousPath.current) ? 'forward' : 'back';
  useEffect(() => { previousPath.current = path; }, [path]);
  const pageName = PAGE_NAMES[path] ?? PAGE_NAMES[path.replace(/\/$/, '')] ?? 'Markets';
  const isActive = (href: string) =>
    path === href || path === `${href}/` ||
    (href === '/pools' && (path.startsWith('/pool') || path.startsWith('/pools'))) ||
    (href === '/protocol' && ['/privacy', '/terms', '/cookies'].some((legal) => path === legal || path === `${legal}/`));

  return (
    <WalletProvider><FundingProvider>
      <SmoothScroll enabled>
        <div className="app-shell">
          <a className="app-skip-link" href="#main">Skip to content</a>

          <aside className={cn('app-sidebar', mobileOpen && 'app-sidebar--open')} aria-label="BELL terminal navigation">
            <div className="app-sidebar__brand-row">
              <Link href="/" aria-label="BELL home" className="app-brand">
                <Image src="/assets/bell-logo-transparent.png" alt="" aria-hidden="true" width={48} height={48} className="app-brand__logo" priority />
                <span><BellWordmark className="app-brand__name" /><small className="app-brand__descriptor">MARKET TERMINAL</small></span>
              </Link>
              <button type="button" className="app-menu-toggle app-menu-toggle--close" aria-label="Close navigation" onClick={() => setMobileOpen(false)}>
                <X aria-hidden="true" />
              </button>
            </div>

            <div className="app-sidebar__navigation">
              {NAV_GROUPS.map((group) => (
                <section key={group.label} className="app-sidebar__nav-group" aria-label={group.label}>
                  <p className="app-sidebar__section-label">{group.label}</p>
                  <nav className="app-sidebar__nav" aria-label={`${group.label} navigation`}>
                    {group.items.map(({ href, label, detail, icon: Icon }) => (
                      <Link key={href} href={href} aria-current={isActive(href) ? 'page' : undefined}>
                        <Icon className="app-sidebar__nav-icon" size={17} strokeWidth={1.6} aria-hidden="true" />
                        <span className="app-sidebar__nav-copy"><b>{label}</b><small>{detail}</small></span>
                      </Link>
                    ))}
                  </nav>
                </section>
              ))}
            </div>

            <SidebarSession minute={minute} />

            <div className="app-sidebar__bottom">
              <p className="app-sidebar__section-label">Network</p>
              <div className="app-sidebar__network-card">
                <span className="app-sidebar__network-label">Connected network</span>
                <span className="app-sidebar__network-brand" role="img" aria-label="Robinhood Chain">
                  <span className="app-sidebar__network-logo" aria-hidden="true" />
                  <b aria-hidden="true">Chain</b>
                </span>
                <span>Mainnet · Chain 4663</span>
              </div>
              <a className="app-sidebar__reference" href="https://robinhoodchain.blockscout.com/" target="_blank" rel="noreferrer noopener">Block explorer <span aria-hidden="true">↗</span></a>
              <a className="app-sidebar__social" href="https://x.com/BELLdexFi" target="_blank" rel="noopener noreferrer"><FaXTwitter aria-hidden="true" /> Follow BELL on X <span aria-hidden="true">↗</span></a>
            </div>
          </aside>

          {mobileOpen && <button type="button" aria-label="Close navigation overlay" className="app-sidebar-overlay" onClick={() => setMobileOpen(false)} />}

          <div className="app-workspace">
            <header className="app-terminal-bar">
              <div className="app-terminal-bar__left">
                <button
                  type="button"
                  className="app-menu-toggle app-menu-toggle--open"
                  aria-label="Open navigation"
                  aria-expanded={mobileOpen}
                  onClick={() => setMobileOpen(true)}
                ><Menu aria-hidden="true" /></button>
                <p><span>Markets</span><span aria-hidden="true">/</span><b>{pageName}</b></p>
              </div>
              <div className="app-terminal-bar__right"><MarketClock minute={minute} /><WalletButton /></div>
            </header>

            <div className="app-status-wrap">
              <MainnetStatusBanner />
              <ChainGuard />
            </div>

            <main id="main" className={cn('app-page', path === '/swap' && 'app-page--swap')}>
              <div key={path} className="app-route-enter" data-direction={routeDirection}>
                {children}
              </div>
            </main>

            <footer className="app-footer">
              <div className="app-footer__inner">
                <span>Robinhood Chain Mainnet · 4663</span>
                <span>Noncustodial Uniswap v4 infrastructure.</span>
                <span>Fees and caps do not guarantee fills or returns.</span>
                <a className="app-footer__social" href="https://x.com/BELLdexFi" target="_blank" rel="noopener noreferrer" aria-label="BELL on X"><FaXTwitter aria-hidden="true" /> BELL on X ↗</a>
              </div>
            </footer>
          </div>
        </div>
      </SmoothScroll>
    </FundingProvider></WalletProvider>
  );
}
