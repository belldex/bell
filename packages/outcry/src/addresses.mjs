// Every contract Outcry reads. Sources: deployments/v7/mainnet-4663.json, evidence/v5/deploy.json, evidence/nest/deploy-v61.json.
export const CHAIN_ID = 4663;
export const PUBLIC_RPC = 'https://rpc.mainnet.chain.robinhood.com';
// BELL's own read-only door to the same chain. It serves no logs and accepts nothing that changes state.
export const SITE_RPC = 'https://bellstocks.tech/rpc';

export const LENS = '0x9917d5E200c71Aa979717CB7B4A2B916BCE0d853';
export const HOOK = '0xD43DaE57533E3623bE30eBe4B5806C3BB8d5eCC0';
export const ROUTER = '0x388Ca6BCd0CDe4239CD8b9781ba468B1Ced7ABD5';
export const POOL_MANAGER = '0x8366a39CC670B4001A1121B8F6A443A643e40951';
export const QUOTER = '0x8Dc178eFB8111BB0973Dd9d722ebeFF267c98F94';
export const STATE_VIEW = '0xF3334192D15450CdD385c8B70e03f9A6bD9E673b';
export const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
export const USDG = '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168';

// Stock tokens a Nest can hold, shown even when the current plan no longer lists them.
export const NEST_ASSETS = ['0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC', '0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373']; // NVDA, ANT

// The registry that records trading halts of a stock.
export const HALT_REGISTRY = '0xc7cD9dd031989536EfFB999BcA4cCc92e03F6A1B';

// The pools that came before v7.1, on BELL's own PoolManager. Outcry reports their state and builds no tickets for them.
export const OLDER_LENS = '0xd9903a30447aab0a1c5fbdaffeb2568d98a42456';
export const OLDER_POOL_MANAGER = '0x8b26FEfa276860592D45114Cb30B335DdDd87B56';

export const CLOSING_AUCTIONS = {
  NVDA: { auction: '0xeeD1b85802a020037c0F96140a27C545F3e0ed3e', stock: '0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC' },
  ANT: { auction: '0x28e46AA4aF42ceAee09ED48Ddf86819Fa7A22cc9', stock: '0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373' },
};

// The factories outcry_nest looks in, the one in use first. Older ones carry legacy: true.
export const NEST_FACTORIES = [
  { address: '0xc3E16189A573959CE2Ac9acFc94FB77139d8B122', legacy: false }, // v6.1
  { address: '0x59962Fa1933e9A853dE86b60335a44776f4A0448', legacy: true }, // v6
];
