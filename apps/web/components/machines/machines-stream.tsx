"use client";

import { useEffect, useRef } from "react";

/* Hero picture: glyphs of the money itself (USDG and the machine's digits) leave the machine, pass through
   HEPH's paymaster ring and land in the owner's Nest, where each landing sends out a ripple.
   The picture is decoration: the facts are in the HTML labels next to it. It draws about 150 glyphs at most
   ~30 times a second, stops when the hero is off screen or the tab is hidden, and shows one still frame
   when the visitor prefers reduced motion. */

const CHARS = "USDG0123456789";
const COUNT = 150;
const FRAME_MS = 33;
const TAU = Math.PI * 2;

type P = { t: number; sp: number; ch: string; off: number; sz: number; hot: boolean };

const rnd = (n: number) => {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};

export function MachinesStream() {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const parts: P[] = Array.from({ length: COUNT }, (_, i) => ({
      t: rnd(i + 1),
      sp: 0.045 + rnd(i + 9) * 0.05,
      ch: CHARS[Math.floor(rnd(i + 3) * CHARS.length)],
      off: (rnd(i + 5) - 0.5) * 2,
      sz: 11 + rnd(i + 7) * 8,
      hot: rnd(i + 11) > 0.82,
    }));
    const ripples: { t: number }[] = [];

    let w = 0;
    let h = 0;
    let dpr = 1;
    const resize = () => {
      const r = canvas.getBoundingClientRect();
      dpr = Math.min(2, window.devicePixelRatio || 1);
      w = r.width;
      h = r.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);

    let mx = 0;
    let my = 0;
    let lx = 0;
    let ly = 0;
    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      mx = ((e.clientX - r.left) / r.width - 0.5) * 2;
      my = ((e.clientY - r.top) / r.height - 0.5) * 2;
    };
    window.addEventListener("pointermove", onMove, { passive: true });

    /* the route: machine (top left) -> paymaster ring (middle) -> Nest (bottom right) */
    const pt = (t: number) => {
      const A = { x: w * 0.14, y: h * 0.2 };
      const B = { x: w * 0.5, y: h * 0.5 };
      const C = { x: w * 0.86, y: h * 0.8 };
      const k1 = { x: w * 0.4, y: h * 0.12 };
      const k2 = { x: w * 0.6, y: h * 0.88 };
      if (t < 0.5) {
        const u = t * 2;
        const a = 1 - u;
        return { x: a * a * A.x + 2 * a * u * k1.x + u * u * B.x, y: a * a * A.y + 2 * a * u * k1.y + u * u * B.y };
      }
      const u = (t - 0.5) * 2;
      const a = 1 - u;
      return { x: a * a * B.x + 2 * a * u * k2.x + u * u * C.x, y: a * a * B.y + 2 * a * u * k2.y + u * u * C.y };
    };

    const draw = (time: number, step: number) => {
      ctx.clearRect(0, 0, w, h);
      lx += (mx - lx) * 0.06;
      ly += (my - ly) * 0.06;
      const ox = lx * 14;
      const oy = ly * 10;

      /* faint route */
      ctx.strokeStyle = "rgba(238,236,229,0.07)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 0; i <= 60; i++) {
        const p = pt(i / 60);
        if (i === 0) ctx.moveTo(p.x + ox * 0.4, p.y + oy * 0.4);
        else ctx.lineTo(p.x + ox * 0.4, p.y + oy * 0.4);
      }
      ctx.stroke();

      /* paymaster ring */
      const pulse = 0.5 + 0.5 * Math.sin(time * 0.0016);
      const B = pt(0.5);
      ctx.strokeStyle = `rgba(226,116,120,${0.35 + pulse * 0.3})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(B.x + ox * 0.6, B.y + oy * 0.6, 34 + pulse * 4, 0, TAU);
      ctx.stroke();
      ctx.strokeStyle = "rgba(226,116,120,0.18)";
      ctx.beginPath();
      ctx.arc(B.x + ox * 0.6, B.y + oy * 0.6, 54 + pulse * 6, 0, TAU);
      ctx.stroke();

      /* Nest: a rounded square that glows on every landing */
      const N = pt(1);
      const glow = Math.min(1, ripples.reduce((s, r) => s + Math.max(0, 1 - r.t), 0));
      ctx.strokeStyle = `rgba(238,236,229,${0.5 + glow * 0.4})`;
      ctx.fillStyle = `rgba(226,116,120,${0.06 + glow * 0.16})`;
      ctx.lineWidth = 1.4;
      const s = 46;
      const nx = N.x + ox - s / 2;
      const ny = N.y + oy - s / 2;
      ctx.beginPath();
      ctx.roundRect(nx, ny, s, s, 10);
      ctx.fill();
      ctx.stroke();
      for (const r of ripples) {
        ctx.strokeStyle = `rgba(226,116,120,${Math.max(0, 0.55 * (1 - r.t))})`;
        ctx.beginPath();
        ctx.arc(N.x + ox, N.y + oy, 26 + r.t * 70, 0, TAU);
        ctx.stroke();
      }

      /* the machine: a small dial */
      const A = pt(0);
      ctx.strokeStyle = "rgba(238,236,229,0.55)";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(A.x + ox, A.y + oy, 22, 0, TAU);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(A.x + ox, A.y + oy);
      ctx.lineTo(A.x + ox + Math.cos(time * 0.0009) * 16, A.y + oy + Math.sin(time * 0.0009) * 16);
      ctx.stroke();

      /* glyphs */
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (const p of parts) {
        p.t += p.sp * step;
        if (p.t >= 1) {
          p.t -= 1;
          if (p.hot) ripples.push({ t: 0 });
        }
        const q = pt(p.t);
        const spread = Math.sin(p.t * Math.PI) * 26 * p.off;
        const nearRing = Math.abs(p.t - 0.5) < 0.04;
        const x = q.x + ox * (0.4 + p.t * 0.6) + spread * 0.6;
        const y = q.y + oy * (0.4 + p.t * 0.6) + spread * 0.8;
        const a = Math.min(1, p.t * 6, (1 - p.t) * 6) * (p.hot ? 1 : 0.62);
        ctx.font = `${p.sz}px "Geist Mono", ui-monospace, monospace`;
        ctx.fillStyle = nearRing || p.hot ? `rgba(226,116,120,${a})` : `rgba(238,236,229,${a})`;
        ctx.fillText(p.ch, x, y);
      }
      for (let i = ripples.length - 1; i >= 0; i--) {
        ripples[i].t += 0.02 * step;
        if (ripples[i].t >= 1) ripples.splice(i, 1);
      }
    };

    if (reduced) {
      draw(0, 0);
      return () => {
        ro.disconnect();
        window.removeEventListener("pointermove", onMove);
      };
    }

    let raf = 0;
    let last = 0;
    let visible = true;
    const io = new IntersectionObserver(([e]) => { visible = e.isIntersecting; }, { threshold: 0 });
    io.observe(canvas);
    const loop = (time: number) => {
      raf = requestAnimationFrame(loop);
      if (!visible || document.hidden || time - last < FRAME_MS) return;
      const step = Math.min(3, (time - last) / 16.7);
      last = time;
      draw(time, step);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      io.disconnect();
      ro.disconnect();
      window.removeEventListener("pointermove", onMove);
    };
  }, []);

  return <canvas ref={ref} className="mc-stream" aria-hidden="true" />;
}
