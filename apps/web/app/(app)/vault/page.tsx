import type { Metadata } from 'next';
import { VaultPanel } from '@/components/vault/vault-panel';

const title = 'Einstein Vault | Post-quantum LP positions';
const description = 'Hold a BELL liquidity position that needs two signatures to move: your wallet and your own post-quantum SHRINCS key. Opt-in, no custody, not audited.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/vault/' },
  openGraph: { title, description, url: '/vault/', type: 'website', images: [{ url: '/og/einstein.png', width: 1200, height: 630, alt: 'Einstein Vault' }] },
  twitter: { card: 'summary_large_image', title, description, images: ['/og/einstein.png'] },
};

export default function Page() {
  return <VaultPanel />;
}
