import type { Metadata } from 'next';
import '@/components/landing/gyevo/landing.css';
import '@/components/landing/gyevo/bell-control-room.css';
import '@/components/legal/legal.css';
import '@/components/einstein/einstein.css';
import { NestStatementPage } from '@/components/nest/nest-statement-page';
import rehearsalStatement from '@/components/nest/rehearsal-statement.json';
import mainnetNest1 from '@/components/nest/mainnet-nest-1.json';
import mainnetNest2 from '@/components/nest/mainnet-nest-2.json';

export function generateStaticParams() {
  return [
    { address: 'rehearsal' },
    { address: rehearsalStatement.nestAccount.toLowerCase() },
    { address: mainnetNest1.nestAccount.toLowerCase() },
    { address: mainnetNest2.nestAccount.toLowerCase() },
  ];
}

export const metadata: Metadata = {
  title: 'BELL v6 Nest | Daily Account Statement',
  description: 'Deterministic daily Nest account statement rebuilt strictly from chain events and official on-chain close prints.',
};

export default async function Page({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  return <NestStatementPage addressParam={address} />;
}
