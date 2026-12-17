"use client";

import Link from "next/link";
import { FaXTwitter } from "react-icons/fa6";
import { useEffect, useRef } from "react";
import { Arrow } from "./arrow";
import { BrandLogo } from "./bell-mark";
import { BellWordmark } from "@/components/ui/Logo";

/* The last section. A fixed footer sits under the opaque content (the curtain);
   a one-screen spacer after the content lets the curtain peel away and reveal it.
   While it is hidden behind the curtain it is inert, so keyboard focus and screen
   readers never land on something nobody can see. */

export function FinalReveal({ appName }: { appName: string }) {
  const spacerRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const spacer = spacerRef.current;
    const footer = footerRef.current as
      | (HTMLElement & { inert: boolean })
      | null;
    if (!spacer || !footer) return;
    let spacerVisible = false;

    let curtain = getComputedStyle(footer).position === "fixed";
    const sync = () => {
      /* when the curtain is off (short windows, reduced motion) the footer is ordinary content */
      curtain = getComputedStyle(footer).position === "fixed";
      footer.inert = curtain ? !spacerVisible : false;
    };
    const io = new IntersectionObserver((entries) => {
      spacerVisible = entries[0]?.isIntersecting ?? false;
      sync();
    });
    io.observe(spacer);

    /* the footer rises into place as the curtain lifts: --fr runs 0 -> 1 across the spacer */
    let raf = 0;
    const rise = () => {
      raf = 0;
      if (!curtain) {
        footer.style.setProperty("--fr", "1");
        return;
      }
      const top = spacer.getBoundingClientRect().top;
      const fr = Math.min(
        1,
        Math.max(0, (window.innerHeight - top) / window.innerHeight),
      );
      footer.style.setProperty("--fr", fr.toFixed(3));
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(rise);
    };
    const onResize = () => {
      sync();
      schedule();
    };
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", onResize);
    sync();
    rise();
    return () => {
      if (raf) cancelAnimationFrame(raf);
      io.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return (
    <>
      <div className="lp-spacer" ref={spacerRef} aria-hidden="true" />
      <footer
        className="lp-final"
        ref={footerRef}
        aria-labelledby="final-title"
        inert
      >
        <div className="lp-final__main">
          <h2 className="lp-final__title" id="final-title">
            Know the session. <em>Respect the limits.</em>
          </h2>
          <p className="lp-final__lead">
            Mainnet contracts, price feeds and wallet-based pool creation are live. Create a pool from your wallet and it appears in the public directory with its liquidity, fee and trading policy.
          </p>
          <div className="lp-actions">
            <Link className="lp-btn lp-btn--primary" href="/pools">
              Open app <Arrow />
            </Link>
            <Link className="lp-btn lp-btn--ghost" href="/protocol">
              Review risk policy
            </Link>
            <Link className="lp-btn lp-btn--ghost" href="/create">
              Create pool
            </Link>
          </div>
        </div>

        <div className="lp-final__foot">
          <div className="lp-cols">
            <div className="lp-cols__brand">
              <Link
                className="lp-brand"
                href="/"
                aria-label={`${appName} home`}
              >
                <BrandLogo size={48} />
                <BellWordmark>{appName}</BellWordmark>
              </Link>
              <p>
                Mainnet pools for AAPL, ANT, NVDA, and TSLA with USDG, WETH, and MEME counterassets — including BELL v7.1 on the canonical Uniswap v4 PoolManager. Fees and flow limits apply in every supported session.
              </p>
              <div className="lp-ecosystem" aria-label="Built on Robinhood Chain and Uniswap v4">
                <span className="lp-ecosystem__item">
                  <span
                    className="lp-ecosystem__logo lp-ecosystem__logo--robinhood"
                    aria-hidden="true"
                    style={{ ["--logo-src" as string]: 'url("/landing/partners/robinhood.svg")' }}
                  />
                  <span className="lp-ecosystem__suffix">Chain</span>
                </span>
                <span className="lp-ecosystem__divider" aria-hidden="true" />
                <span className="lp-ecosystem__item">
                  <span
                    className="lp-ecosystem__logo lp-ecosystem__logo--uniswap"
                    aria-hidden="true"
                    style={{ ["--logo-src" as string]: 'url("/landing/partners/uniswap.svg")' }}
                  />
                  <span className="lp-ecosystem__suffix">v4</span>
                </span>
              </div>
              <a
                className="lp-footer-contract"
                href="https://robinhoodchain.blockscout.com/address/0xc5d6c1d90c8a87a07e2670b99b1556e818803228"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="0xc5d6c1d90c8a87a07e2670b99b1556e818803228"
              >
                <code>0xc5d6c1d90c8a87a07e2670b99b1556e818803228</code>
              </a>
            </div>
            <nav aria-label="App navigation">
              <h2>App</h2>
              <ul>
                <li><Link href="/pools">Pool directory</Link></li>
                <li><Link href="/revenue">Protocol revenue</Link></li>
                <li><Link href="/v5">v5: Closing Bell</Link></li>
                <li><Link href="/vault">v5.2: Einstein Vault</Link></li>
                <li><Link href="/nest">v6: Nest</Link></li>
                <li><Link href="/swap">Swap router</Link></li>
                <li><Link href="/create">Create pool</Link></li>
                <li><Link href="/positions">Manage positions</Link></li>
              </ul>
            </nav>
            <nav aria-label="Protocol and verification">
              <h2>Protocol</h2>
              <ul>
                <li><Link href="/protocol">Policy rules</Link></li>
                <li><Link href="/protocol#contracts">Deployed contracts (v7.1)</Link></li>
                <li><Link href="/integrate">Integrate &amp; Lens SDK</Link></li>
                <li><Link href="/#facts">Mainnet snapshot</Link></li>
                <li><Link href="/clock-relay">Clock Relay</Link></li>
                <li><Link href="/einstein">Einstein</Link></li>
                <li><Link href="/upstairs">Upstairs</Link></li>
                <li><Link href="/specialist">Specialist</Link></li>
                <li>
                  <a href="https://defillama.com/protocol/bell-pools" target="_blank" rel="noopener noreferrer">
                    DefiLlama <span className="arr" aria-hidden="true">↗</span>
                  </a>
                </li>
                <li>
                  <a className="lp-footer-x" href="https://x.com/BELLdexFi" target="_blank" rel="noopener noreferrer">
                    <FaXTwitter aria-hidden="true" /> BELL on X <span className="arr" aria-hidden="true">↗</span>
                  </a>
                </li>
              </ul>
            </nav>
            <nav aria-label="Market policy and legal">
              <h2>Policy & Legal</h2>
              <ul>
                <li><Link href="/#sessions">Market sessions</Link></li>
                <li><Link href="/#planned-close">Planned close</Link></li>
                <li><Link href="/proof">Exit proof</Link></li>
                <li><Link href="/terms">Terms of use</Link></li>
                <li><Link href="/privacy">Privacy policy</Link></li>
              </ul>
            </nav>
          </div>
          <p className="lp-legal">
            <span>BELL is not affiliated with, endorsed by, or officially connected with Robinhood Markets, Inc. · Independent audit incomplete</span>
          </p>
        </div>
        <span
          className="lp-word-out"
          aria-hidden="true"
          style={{ ["--chars" as string]: "Bourse-Event Liquidity Layer".length }}
        >
          BOURSE-EVENT LIQUIDITY LAYER
        </span>
      </footer>
    </>
  );
}
