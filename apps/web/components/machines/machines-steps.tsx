"use client";

import { useEffect, useRef, useState } from "react";

/* The four steps, with a sticky diagram that lights the node of the step on screen.
   The node details are the real pilot of 22 Dec 2026. Without script the first node stays lit. */

type Step = { title: string; body: string };
type Node = { who: string; line: string; sub: string };

export function MachinesSteps({ steps, nodes }: { steps: readonly Step[]; nodes: readonly Node[] }) {
  const [active, setActive] = useState(0);
  const refs = useRef<(HTMLLIElement | null)[]>([]);

  useEffect(() => {
    const els = refs.current.filter(Boolean) as HTMLLIElement[];
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.isIntersecting) setActive(Number((e.target as HTMLElement).dataset.i));
        }
      },
      { rootMargin: "-42% 0px -48% 0px", threshold: 0 },
    );
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, []);

  return (
    <div className="mc-flow">
      <div className="mc-flow__sticky" aria-hidden="true">
        <ol className="mc-nodes">
          {nodes.map((n, i) => (
            <li key={n.who} className={i === active ? "is-on" : i < active ? "is-past" : ""}>
              <span className="mc-nodes__dot" />
              <span className="mc-nodes__who">{n.who}</span>
              <span className="mc-nodes__line">{n.line}</span>
              <span className="mc-nodes__sub">{n.sub}</span>
            </li>
          ))}
        </ol>
      </div>
      <ol className="mc-steps">
        {steps.map((s, i) => (
          <li key={s.title} data-i={i} ref={(el) => { refs.current[i] = el; }} className={i === active ? "is-on" : ""}>
            <h3>{s.title}</h3>
            <p>{s.body}</p>
          </li>
        ))}
      </ol>
    </div>
  );
}
