"use client";

import Link from "next/link";
import deployment from "@/components/perps/deployment.json";
import { useEffect, useState } from "react";

/* The landing's grouped navigation. An item with `id` is a chapter of the homepage; one with `href`
   is its own page. */
export type NavItem = { name: string; desc: string; id?: string; href?: string };
export type NavGroup = { label: string; items: NavItem[] };

export const NAV_GROUPS: NavGroup[] = [
  { label: "Why BELL", items: [
    { id: "idea", name: "The problem", desc: "Stock tokens trade when the market is shut." },
    { id: "how", name: "How it works", desc: "The checks every swap must pass." },
    { id: "product", name: "Use BELL", desc: "Pools, creation, swaps and positions." },
  ] },
  { label: "Market hours", items: [
    { id: "policy-overview", name: "Market hours", desc: "Why each session changes the rules." },
    { id: "operating-policy", name: "Operating policy", desc: "Fees, swap limits and planned closes." },
    { id: "sessions", name: "Fees and sessions", desc: "Base fees across market hours." },
  ] },
  { label: "Trading day", items: [
    { id: "trading-day", name: "The full session", desc: "Open, market maker, block desk and close." },
    { id: "auction", name: "Opening Bell", desc: "One clearing price at the open." },
    { href: "/v5/", name: "Closing Bell", desc: "An onchain close for every BELL stock." },
    { href: "/specialist/", name: "The Specialist", desc: "Bonded market makers." },
    { href: "/upstairs/", name: "Upstairs", desc: "Block trades between two wallets." },
  ] },
  { label: "Products", items: [
    { href: "/perps/", name: "BELL Perps", desc: deployment.chainId === 4663 ? "GPU rent perpetuals." : "GPU rent perpetuals, on testnet." },
    { href: "/nest/", name: "Nest", desc: "Long-term accounts at the close." },
    { href: "/vault/", name: "Einstein Vault", desc: "Post-quantum LP positions." },
    { href: "/einstein/ant/", name: "Einstein Hooks", desc: "Halt and event aware pools." },
    { href: "/clock-relay/", name: "Clock Relay", desc: "The market clock on Base." },
  ] },
  { label: "Build", items: [
    { href: "/integrate/", name: "Quote with the Lens", desc: "Ask a pool before you route." },
    { href: "/integrations/", name: "Integrations", desc: "Metadata, errors and contract links." },
    { href: "/verify/", name: "Verify a pool", desc: "Four checks from a hook address." },
    { href: "/proof/", name: "Exit proof", desc: "When you can withdraw." },
    { href: "/elysium/", name: "Elysium testnet", desc: "BELL on a second chain." },
    { href: "/v4/", name: "v4 and ecosystem", desc: "Where BELL sits, with every address." },
  ] },
  { label: "On chain", items: [
    { id: "roadmap", name: "Deployment", desc: "Every contract, verified." },
    { id: "facts", name: "Mainnet status", desc: "Deployment and pool directory." },
    { id: "bell-token", name: "$BELL fees", desc: "Protocol fees, and who paid them." },
    { href: "/revenue/", name: "Revenue", desc: "Every fee transaction, linked." },
  ] },
];

type Go = (id: string) => (event: React.MouseEvent<HTMLAnchorElement>) => void;

export function NavGroups({ base, active, go }: { base: string; active: string | null; go: Go }) {
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <nav aria-label="Main navigation">
      <ul className="lp-groups">
        {NAV_GROUPS.map((group) => (
          <li
            key={group.label}
            className="lp-group"
            data-open={open === group.label}
            data-active={group.items.some((item) => item.id && item.id === active)}
            onPointerEnter={(e) => e.pointerType === "mouse" && setOpen(group.label)}
            onPointerLeave={(e) => e.pointerType === "mouse" && setOpen(null)}
            onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(null)}
          >
            <button type="button" aria-expanded={open === group.label} onClick={() => setOpen(open === group.label ? null : group.label)}>
              {group.label}
            </button>
            <div className="lp-group__panel" hidden={open !== group.label}>
              <ul>
                {group.items.map((item) => (
                  <li key={item.name}>
                    {item.id ? (
                      <a href={`${base}#${item.id}`} onClick={(e) => { setOpen(null); go(item.id!)(e); }}>
                        <b>{item.name}</b><span>{item.desc}</span>
                      </a>
                    ) : (
                      <Link href={item.href!} onClick={() => setOpen(null)}>
                        <b>{item.name}</b><span>{item.desc}</span>
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          </li>
        ))}
      </ul>
    </nav>
  );
}
