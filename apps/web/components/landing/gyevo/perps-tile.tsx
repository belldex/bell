"use client";

import { ArrowUpRight, Cpu } from "lucide-react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { change24, NAMES, usePrints } from "@/components/perps/board";
import { MAINNET, price } from "@/components/perps/chain";

// three.js is only fetched once this chapter is close to the screen.
const GpuScene = dynamic(() => import("@/components/perps/gpu-scene").then((m) => m.GpuScene), { ssr: false, loading: () => <div className="gx-gpu" /> });

/** The Perps feature of the landing: the pitch beside the three-card stack from /perps. */
export function PerpsTile() {
  const tile = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [selected, setSelected] = useState(0);
  const { prints } = usePrints();

  useEffect(() => {
    if (!tile.current) return;
    const watch = new IntersectionObserver(([entry]) => entry.isIntersecting && setNear(true), { rootMargin: "600px" });
    watch.observe(tile.current);
    return () => watch.disconnect();
  }, []);

  const cards = NAMES.map((name, i) => ({
    name: name.replace("RTX ", ""),
    price: prints[i].at(-1) ? price(prints[i].at(-1)!.value) : "",
    speed: 5 + Math.min(Math.abs(change24(prints[i])), 10) * 1.1,
  }));

  return (
    <div ref={tile} className="ct-perps" data-lp-reveal>
      <div className="ct-perps__copy">
        <span className="ct-badge" data-status={MAINNET ? "mainnet" : "testnet"}>{MAINNET ? "Mainnet" : "Testnet"}</span>
        <h3><Cpu aria-hidden="true" />BELL Perps</h3>
        <p>Long or short what it costs to rent a GPU for an hour, settled against Siliqua&apos;s onchain index. Every payout is reserved before the position opens.</p>
        <div className="ct-markets" role="group" aria-label="Market shown on the cards">
          {NAMES.map((name, i) => (
            <button key={name} type="button" aria-pressed={selected === i} onClick={() => setSelected(i)}>
              {name}<b>{prints[i].at(-1) ? price(prints[i].at(-1)!.value) : "—"}</b>
            </button>
          ))}
        </div>
        <Link href="/perps/" className="ct-cta">Open BELL Perps<ArrowUpRight size={16} aria-hidden="true" /></Link>
        <p className="ct-by">Index by<img src="https://siliqua.tech/siliqua-logo.png" alt="" width={22} height={22} /><span>Siliqua</span></p>
      </div>
      <div className="ct-perps__stage">
        {near ? <GpuScene cards={cards} selected={selected} onSelect={setSelected} /> : <div className="gx-gpu" />}
      </div>
    </div>
  );
}
