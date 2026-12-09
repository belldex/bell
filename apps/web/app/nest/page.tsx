import type { Metadata } from 'next';
import '@/components/landing/gyevo/landing.css';
import '@/components/landing/gyevo/bell-control-room.css';
import '@/components/legal/legal.css';
import '@/components/einstein/einstein.css';
import { NestPage } from '@/components/nest/nest-page';

const title = 'BELL v6 | Nest — Long-Term Accounts at the Close';
const description =
  'Personal, non-custodial, unpooled long-term accounts for tokenized stocks executed exclusively at BELL’s official on-chain close, protected by ECDSA + SHRINCS two-key security.';

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: '/nest/' },
  openGraph: { title, description, url: '/nest/', type: 'website' },
  twitter: { card: 'summary_large_image', title, description },
};

export default function Page() {
  return <NestPage />;
}
