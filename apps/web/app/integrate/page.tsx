import type { Metadata } from 'next';
import '@/components/landing/gyevo/landing.css';
import '@/components/landing/gyevo/bell-control-room.css';
import '@/components/legal/legal.css';
import '@/components/proof/proof.css';
import '@/components/integrations/integrations.css';
import { IntegratePage } from '@/components/integrate/integrate-page';

const title = 'BELL | Quote a pool before you route';
const description = 'One Lens for every BELL pool: whether a swap will go through, what comes out, at what fee, and the largest size that passes right now.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/integrate/' },
  openGraph: { title, description, url: '/integrate/', type: 'website' },
};

export default function Page() {
  return <IntegratePage />;
}
