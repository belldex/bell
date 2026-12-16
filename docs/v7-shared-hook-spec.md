# BELL v7 tahap 1: spek desain hook bersama di PoolManager Uniswap

Draf 15 Des 2026. Status: menunggu persetujuan lead. Belum ada kode kontrak, tes, atau deploy. Tidak ada berkas lama yang diubah.

Sumber yang dibaca: `briefs/BELL_v7_Canonical_PoolManager_Shared_Hook_Dev_Brief.md`, `BellHook`, `BellHookV2`, `BellHookV3`, `BellPoolFactory`, `BellPoolFactoryV3`, `BellHookDeployerV3`, `BellPolicyOracle`, `BellPolicyOracleV2`, `BellPolicyOracleV3` (halt), `BellPolicyDependencyReader`, `BellModeEvaluator`, `BellRouter`, `BellAuctionRegistry`, `BellAuctionFactoryModule`, `ProtocolTypes.sol`, `SwapEvaluation.sol`, `ClosureBudget`, `PolicyConstants`. Tes fork `CanonicalPoolManagerRehearsal.t.sol` tidak ada di `main`; adanya di branch `origin/ci/canonical-pm-test` (commit `1aacadc`, `6e735af`). Isinya saya baca dari sana. Angka ukuran kontrak dari artefak build lokal di `contracts/out`; diukur ulang di tahap 2.

Nama baru (semua alamat baru, tidak ada yang menimpa):

| Baru | Porting dari |
| --- | --- |
| `BellSharedHook` | `BellHook` + `BellHookV2` + `BellHookV3` |
| `BellSharedFactory` | `BellPoolFactory` + `BellPoolFactoryV3` |
| `BellSharedValidator` | pemeriksaan admisi di `BellPoolFactory._validate/_admitted` dan `BellHook._validateConfig` |
| `BellSharedRouter` | `BellRouter` |
| `BellSharedAuctionRegistry`, `BellSharedAuctionModule`, `BellSharedOpeningAuction` | `BellAuctionRegistry`, `BellAuctionFactoryModule`, `BellOpeningAuction` (lihat pertanyaan 4) |
| `BellSharedLens` | `BellUnifiedLens` (tidak bisa dipakai apa adanya, lihat bagian 3.8) |
| Oracle, reader, evaluator | instance baru dari kode yang sama (`BellPolicyOracleV3`, `BellPolicyDependencyReader`, `BellModeEvaluator`), tanpa edit source |

Yang dibaca saja dari tumpukan lama: calendar, session, asset, safety registry, dan HaltRegistry. Tidak ada satu pun panggilan tulis ke kontrak lama (lihat 3.9 soal `applyPoolOracleUpdates`).

---

## 0. Ringkasan keputusan desain

1. Satu `mapping(bytes32 poolId => Pool) _pools` adalah satu-satunya storage yang bisa berubah di hook. Semua state, seed, bucket, dan konfigurasi pool ada di dalam struct `Pool`. Tidak ada variabel storage lain.
2. Dari 30 `immutable` di `BellHook` (32 kalau dihitung `auctionRegistry` di V2 dan `poolManager` dari `BaseHook`; brief menulis ±37, selisihnya tidak mengubah desain), 11 jadi `immutable` global di hook bersama (sama untuk semua pool), 3 jadi konstanta, dan sisanya masuk ke `PoolCfg` per pool (4 slot) atau dihapus.
3. Batas per transaksi, jendela, dan penutupan tidak lagi ditulis pembuat pool. Hook menurunkannya dari principal seed yang diukur: 10%, 40%, 5% (usulan A, pertanyaan 1).
4. Snapshot swap dan hash callback pindah ke transient storage, dikunci per `poolId`. Ini menghemat gas jauh lebih besar daripada biaya membaca konfigurasi dari storage (bagian 6).
5. Hook dibuat sekali dengan CREATE2 (alamat dengan bit `0x2cc0`), bukan satu per pool. `BellHookDeployerV3` dan penambangan salt per pool hilang.
6. Cakupan v7.0: hanya `SESSION_ONLY` + `PUBLIC` liquidity. `PRICE_GUARDED`, `TREASURY_ONLY`, dan jalur update oracle lewat hookData dihapus (bagian 3.9). Ini yang membuat tidak ada panggilan tulis ke registry lama.

---

## 1. Konfigurasi per pool

### 1.1 Apa yang terjadi pada tiap `immutable`

| `immutable` di `BellHook` | Di hook bersama | Alasan |
| --- | --- | --- |
| `poolManager` (BaseHook) | `immutable` global | PoolManager resmi, sama untuk semua pool |
| `_positionManager` | `immutable` global | PositionManager resmi |
| `_factory` | `immutable` global | `BellSharedFactory`, satu-satunya yang boleh `registerPool`/`activatePool` |
| `_assetRegistry`, `_calendarRegistry`, `_safetyController`, `sessionRegistry` | `immutable` global | registry baca-saja, satu sumber kebenaran |
| `policyOracle`, `modeEvaluator` | `immutable` global | stateless; instance baru |
| `auctionRegistry` (V2) | `immutable` global | sudah dikunci per `poolId` di registry-nya |
| `templateCodeHash` | `immutable` global | satu hook, satu hash |
| `_policyId` | konstanta `keccak256("bell-shared-v1")` | dulu per pool tapi factory sudah mengikatnya ke profil, jadi sama untuk semua |
| `_poolFee` | konstanta `DYNAMIC_FEE_FLAG` | dulu divalidasi harus dynamic |
| `_tickSpacing` | konstanta `60` | dulu divalidasi harus 60 |
| `_token0`, `_token1` | `PoolCfg` | per pool |
| `_asset0`, `_asset1` | `PoolCfg` | per pool |
| `_poolClass` | `PoolCfg` (1 byte) | v7.0 hanya `SESSION_ONLY`, tapi tetap disimpan karena oracle dan evaluator memakainya |
| `_tradeCap0/1`, `_windowCap0/1`, `_closureCap0/1` | diturunkan dari `seed.principal` | usulan A; kalau lead pilih B, jadi 3 slot di `PoolCfg` |
| `_liquidityMode` | dihapus | hanya `PUBLIC` |
| `_treasuryAdapter` | dihapus | tidak ada `TREASURY_ONLY` |
| `_referenceMode` | dihapus | di kode sekarang tidak pernah ditafsirkan (komentar di `_validateConfig` mengakuinya) |
| `referenceAdapter0/1` | dihapus | tidak ada `PRICE_GUARDED` |
| `poolId` | dihitung dari `PoolKey`, jadi kunci mapping | |
| `configHash` | dihitung saat dibaca, tidak disimpan | `keccak256` atas 4 slot konfigurasi lebih murah daripada satu SLOAD dingin |

### 1.2 Struct

```solidity
/// Ditulis sekali di registerPool(), tidak pernah ditulis lagi.
struct PoolCfg {
    address token0;       // slot 0 (20 byte)
    uint8   decimals0;    //   +1  cache dari decimals(); dulu dibaca tiap swap
    uint8   decimals1;    //   +1
    uint8   poolClass;    //   +1  v7.0: selalu SESSION_ONLY
    bool    registered;   //   +1  penanda keberadaan pool
    address token1;       // slot 1
    bytes32 asset0;       // slot 2
    bytes32 asset1;       // slot 3
}

struct Pool {
    PoolCfg     cfg;                                        // 4 slot, tulis-sekali
    PoolState   state;                                      // tipe lama, tidak diubah
    Buckets     buckets;                                    // tipe lama
    SeedContext seed;                                       // tipe lama, ditambah tidak ada field
    mapping(uint64 closureNonce => uint128[2]) episodeGross;
}

mapping(bytes32 poolId => Pool) private _pools;
```

`PoolState`, `Buckets`, dan `SeedContext` dipakai persis seperti di `BellHook` supaya oracle dan evaluator tidak perlu disentuh.

Argumen untuk `PoolInit` yang dikirim factory ke hook:

```solidity
struct PoolInit {
    address token0;  address token1;
    bytes32 asset0;  bytes32 asset1;
    uint8   poolClass;            // harus SESSION_ONLY di v7.0
    bytes32 requestHash;          // ikatan permintaan, sama seperti beginSeed sekarang
    int24   tickLower; int24 tickUpper;
    bytes32 salt;                 // tokenId PositionManager (dari nextTokenId)
    uint128 liquidity;
}
```

### 1.3 Cara factory mengisinya, sekali, tanpa setter

`BellSharedFactory.createAndSeed` memanggil `hook.registerPool(init)` (menggantikan `beginSeed`) dalam transaksi yang sama dengan `PoolManager.initialize`, seeding, dan `activatePool`. Pengamannya sama dengan sekarang:

- `registerPool` hanya menerima `msg.sender == factory`.
- Menulis `cfg` hanya kalau `!_pools[poolId].cfg.registered`. Sesudah itu tidak ada fungsi yang menulis `cfg`. Tidak ada setter, tidak ada owner.
- Transaksi yang gagal membatalkan semuanya, jadi tidak ada pool setengah jadi.
- `poolId` dihitung hook sendiri dari `PoolKey(token0, token1, DYNAMIC_FEE_FLAG, 60, address(this))`. Factory tidak mengirim `poolId`.
- `configHash(poolId) = keccak256(abi.encode(block.chainid, address(this), TEMPLATE_CODE_HASH, POLICY_ID, cfg))`. Dihitung, tidak disimpan. Router memverifikasi nilai ini sama seperti sekarang.

Dua alamat yang saling butuh (hook butuh factory, factory butuh hook) diselesaikan seperti di rehearsal: alamat factory diprediksi dari nonce deployer (`vm.computeCreateAddress`), alamat hook dari CREATE2 dengan salt yang ditambang sekali untuk bit `0x2cc0`.

---

## 2. Tata letak penyimpanan

Semua dikunci per `poolId`. Tidak ada array pool, tidak ada penghitung global, tidak ada loop atas semua pool. Pool ditemukan lewat event (`PoolCreated` memuat `poolId`).

| Data | Lokasi | Siklus tulis |
| --- | --- | --- |
| Konfigurasi | `_pools[id].cfg` (4 slot) | sekali, di `registerPool` |
| `PoolState` | `_pools[id].state` | `_afterSwap` (hanya `oldValidUntil`), `activatePool`, `refreshState`, `activateStagedPool` |
| `Buckets` | `_pools[id].buckets` | hanya `_afterSwap` (`_settleSwap`) |
| `episodeGross` | `_pools[id].episodeGross[nonce]` | hanya `_afterSwap` saat closure latch aktif |
| `SeedContext` | `_pools[id].seed` | `registerPool`, `_beforeInitialize`, `_beforeAddLiquidity`, `_afterAddLiquidity`, `activatePool` |
| Snapshot swap | transient, basis `keccak256(abi.encode("bell.shared.snap", id))` | `_beforeSwap` menulis, `_afterSwap` memakai |
| Hash callback | transient, basis + 1 | idem; `_afterSwap` menolnya |

Aturan yang dikunci dengan tes:

1. `_pools` adalah satu-satunya variabel storage non-konstanta. Tes membaca `forge inspect BellSharedHook storageLayout` dan gagal kalau ada variabel lain.
2. `_pools[` hanya muncul di satu fungsi akses `_pool(bytes32 id) returns (Pool storage)`. Semua kode lain menerima `Pool storage p`. Cek grep di CI.
3. Transient: kunci selalu memuat `poolId`. Swap pool A di dalam transaksi yang sama dengan swap pool B tidak saling menimpa.

Catatan transient: snapshot (`Context` + `Snapshot` di `SwapEvaluation.sol`) kira-kira 14 slot menurut hitungan saya, dan kode sekarang menulisnya ke storage lalu menghapusnya di `_afterSwap`. Di tahap 2 snapshot diserialisasi ke transient lewat assembly (`tstore`/`tload`), karena Solidity 0.8.26 belum mendukung `transient` untuk struct. `PoolManager` resmi sendiri memakai transient storage, jadi chain mendukungnya. Semantik tidak berubah: snapshot memang hanya hidup dari `beforeSwap` sampai `afterSwap`.

---

## 3. Pemetaan perilaku hook ke versi per pool

Notasi: `p = _pools[poolId]`. `poolId` dalam callback selalu `key.toId()` dari `PoolKey` yang dikirim PoolManager (modifier `onlyPoolManager` dari `BaseHook`). Dalam fungsi eksternal, `poolId` dari argumen.

### 3.1 Registrasi dan inisialisasi pool

| Sekarang | Hook bersama |
| --- | --- |
| Konstruktor memvalidasi konfigurasi, `lifecycle=DEPLOYED` | `registerPool(init)`, hanya factory. Memvalidasi (bagian 4), menulis `cfg`, `lifecycle=DEPLOYED`, `mode=SETUP`, `seed.requestHash/ticks/salt/liquidity` |
| `beginSeed(...)` | digabung ke `registerPool` |
| `_beforeInitialize`: key harus cocok, `sender == factory`, `lifecycle==DEPLOYED`, `requestHash != 0` | sama; `_pool(key.toId())` harus `registered`, kalau tidak revert. Ini juga yang menolak orang yang memanggil `PoolManager.initialize` langsung dengan `hooks = BellSharedHook` |

### 3.2 Seed capture

| Sekarang | Hook bersama |
| --- | --- |
| `_beforeAddLiquidity` saat `DEPLOYED/SEEDING`: `_validateSeedModification` (ticks, salt, liquidity cocok dengan `beginSeed`; provider tepercaya), `modificationPending=true` | sama, atas `p.seed` |
| `_trustedSeedProvider`: `sender == positionManager && positionManagerCaller() == factory` | sama; `positionManager` dan `factory` `immutable` global |
| `_afterAddLiquidity`: `SeedAccounting.seedPrincipal(delta, feesAccrued)`, simpan `principal`, `captured=true`, emit `SeedCaptured` | sama |
| `_validatePublicIncrease` saat `LIVE/STAGED`: `hookData` kosong, `sender == positionManager`, `positionManagerCaller() != 0` | sama |

Catatan PositionManager bersama: di PositionManager resmi semua orang bisa mint. Factory membaca `nextTokenId()` dan mint di transaksi yang sama, lalu memeriksa `nextTokenId() == tokenId + 1`. Tidak ada pihak lain yang bisa menyela di tengah satu transaksi, dan `PositionManager` memakai `_mint` (bukan `_safeMint`), jadi tidak ada callback ke penerima. Rehearsal C2 lulus dengan jalur ini.

### 3.3 Aktivasi dan siklus hidup

| Sekarang | Hook bersama |
| --- | --- |
| `activatePool(requestHash, tokenId)`, hanya factory | `activatePool(poolId, requestHash, tokenId)`, hanya factory. Pemeriksaan sama (`SEEDING`, `captured`, `!activated`, `requestHash` cocok). Pemeriksaan `PUBLIC` vs tokenId tetap; cabang `TREASURY_ONLY` hilang |
| cek `closureCap <= maximumClosureCap(trade, window, principal)` | dengan usulan A selalu benar secara konstruksi; tetap dipanggil sebagai pemeriksaan lawan terhadap `modeEvaluator` |
| `block.timestamp >= REOPEN_MINIMUM_SEPARATION_SECONDS` | sama |
| `_activationStatus()` lewat `policyOracle.activationStatus` → 1 (buka), 2 (tutup terverifikasi), 3 (staged) | sama; input oracle dibangun dari `p` |
| `activateStagedPool()`, `refreshState()` untuk STAGED | `activateStagedPool(poolId)`, `refreshState(poolId)` |

Tambahan: saat aktivasi hook menolak pool kalau `principal[0]` atau `principal[1]` di bawah `MIN_SEED_RAW = 1_000` unit mentah per sisi. Alasan: cap diturunkan dengan pembagian bilangan bulat (5% dari principal), dan principal sangat kecil menghasilkan cap nol. Ini pemeriksaan teknis, bukan batas ekonomi (batas ekonomi: pertanyaan 2).

### 3.4 Penahanan lelang

`BellHookV2` memanggil `IBellAuctionRegistry(auctionRegistry).blocksSwaps(poolId)` di `_beforeSwap` dan `_beforeAddLiquidity`, revert `AuctionActive`. Registry sudah dikunci per `poolId`. Di hook bersama: sama, `immutable auctionRegistry` global, `poolId` dari key. Registry mengembalikan `false` kalau pool tidak punya lelang, jadi pool tanpa lelang tidak tertahan. Port `BellOpeningAuction` itu sendiri: pertanyaan 4.

### 3.5 Fee sesi, batas per transaksi, jendela, penutupan

| Perilaku | Dimana | Hook bersama |
| --- | --- | --- |
| Fee: REGULAR 500, PRE/POST 3000, OVERNIGHT 5000, CLOSED 10000, plus aturan 5 menit pertama, korporasi, repricing | `BellModeEvaluator._prepare` + `FeePolicy` | tidak berubah; hook meneruskan `lpFeeUnits | OVERRIDE_FEE_FLAG` |
| Batas per transaksi 10%, jendela 40% (rolling 300 detik), pengali per fase (PRE/POST 1/2, OVERNIGHT 1/4, CLOSED 1/5 dan 1/4, guard 1/5 dan 1/4) | `FlowBudget.effectiveLimits/consume` | tidak berubah; `tradeCap`, `windowCap` dihitung hook per baca |
| Batas penutupan 5% dari seed, per episode, per `closureNonce` | `ClosureBudget.consumeEpisode` | sama; `p.episodeGross[nonce]` |
| Penulisan `Buckets` dan `episodeGross` | `_settleSwap` | sama, hanya ke `p` |

Turunan cap (usulan A):

```
tradeCap[i]   = principal[i] * 10 / 100
windowCap[i]  = principal[i] * 40 / 100
closureCap[i] = principal[i] *  5 / 100
```

Beda dari sekarang, dan harus disetujui lead: sekarang cap diisi pembuat pool dari jumlah yang ia niatkan (`amount / 10` dst. di rehearsal), sedangkan `principal` yang diukur hook bisa sedikit lebih kecil di salah satu sisi karena pembulatan likuiditas. Hasil per pool bisa beda beberapa unit mentah. Aturannya (10/40/5) tetap sama. Dalam kode sekarang aturan 10/40/5 hanyalah konvensi frontend; hook hanya memeriksa `closure <= min(2*trade, window, principal/10)`. Pembuat pool publik yang menulis `trade = window` lolos validasi sekarang. Dengan A, celah itu tidak ada.

### 3.6 Halt

`BellPolicyOracleV3._haltedUntil` membaca `HaltRegistry.haltedUntil(assetId)` untuk `asset0` dan `asset1` pool (staticcall 50.000 gas, gagal berarti "tidak halt"). Kalau halt, pool dihitung sebagai CLOSED terencana: fee 10.000, cap penutupan, dan `refreshState` harus dipanggil untuk mencatat latch. Di hook bersama: sama, memakai instance baru `BellPolicyOracleV3` yang menunjuk ke HaltRegistry yang sudah ada (baca saja). Halt itu fakta per aset: dua pool yang memuat aset yang sama ikut halt bersama. Itu perilaku yang diinginkan (kebenaran pasar dari satu tempat), bukan kebocoran antar pool. Latch, nonce, dan `episodeGross` tetap per pool.

### 3.7 `refreshState`, pause per pool, recovery 60 detik

| Sekarang | Hook bersama |
| --- | --- |
| `refreshState()` permissionless: evaluasi + `_state = nextState`, emit `ClosureStarted/Ended`, `ModeCheckpoint`. Tidak menyentuh `_buckets`/`_episodeGross` | `refreshState(poolId)`. Hanya menulis `p.state`. Event memuat `poolId` |
| Pause pool: oracle membaca `SafetyController.pauseState(targetId(1, input.hook))`. Satu hook per pool, jadi targetnya per pool | Satu hook bersama berarti targetnya akan sama untuk semua pool. Maka hook mengirim `input.hook = pauseTarget(poolId)` dengan `pauseTarget = address(uint160(uint256(poolId)))`. Oracle dan reader tidak berubah (mereka hanya memakai `input.hook` untuk target ini). Guardian memanggil `SafetyController.pausePool(pauseTarget(poolId))`. Resume lewat jalur governance yang sama. Hook menyediakan view `pauseTarget(poolId)` |
| Recovery: kandidat buka kembali (`reopenCandidateAt`), observasi dasar, pemisahan minimal `REOPEN_MINIMUM_SEPARATION_SECONDS = 60` | Dihitung `ModePolicy` di dalam oracle dari `PoolState` pool itu. Tidak berubah; state-nya per pool |
| `SafetyController.pausePool` menolak `address(0)` saja | Alamat pengganti tidak bisa bertabrakan dengan alamat kontrak nyata dalam praktik (160 bit hasil hash). Tes: pause `pauseTarget(A)` tidak mengubah `getPolicy(B)` |

Catatan: pause aset (`targetId(2, token)`) tetap per token, seperti sekarang; dua pool dengan token yang sama ikut berhenti. Itu perilaku yang diinginkan.

Diputuskan (pertanyaan 5): saklar darurat tingkat hook, yaitu `pauseState(targetId(1, address(this)))` dibaca di `_beforeSwap` dan `_beforeAddLiquidity`. Tidak pernah di jalur keluar.

### 3.8 Swap dan view

| Sekarang | Hook bersama |
| --- | --- |
| `_beforeSwap`: `hookData` boleh berisi paket update oracle; `callbackHash`; `getSlot0`; `policyOracle.prepareSwap(...)`; simpan snapshot | `hookData` harus kosong (3.9). Selebihnya sama; decimals dibaca dari `cfg`; snapshot ke transient |
| `_afterSwap`: cocokkan `callbackHash`, `_settleSwap` | sama |
| Callback remove-liquidity | tetap tidak ada; `getHookPermissions()` tetap `0x2cc0`. Tes: bit alamat dan `afterRemoveLiquidity == false` |
| `getPolicy()`, `state()`, `buckets()`, `episodeGross(nonce)`, `config()`, `poolKey()`, `configHash()`, `seedPrincipal()`, `seedCaptured()`, `seedPositionId()` | semua menerima `poolId` sebagai argumen pertama |

Akibat untuk kontrak lain (bukan bagian hook, tapi tercatat karena brief minta cek Lens): `BellRouter`, `BellUnifiedLens`, `BellOpeningAuction` memanggil `BellHook(hook).poolKey()`, `configHash()`, `getPolicy()`, `state()`, `poolId()` tanpa argumen. Ini tidak bisa dijawab oleh hook yang melayani banyak pool. Jadi Lens yang ada tidak akan mendaftar pool baru tanpa perubahan; jawaban untuk pertanyaan di brief: perlu `BellSharedLens` baru. `BellSharedRouter` menambah `poolId` di `SwapRequest` dan mengambil key dari `hook.poolKey(poolId)`.

### 3.8a Hasil tes diferensial terhadap `BellHook` (15 Des 2026)

`test/shared/BellSharedDifferential.t.sol` menjalankan skenario yang sama pada `BellHook` yang ada dan pada `BellSharedHook` (PoolManager v4 lokal, oracle V3, evaluator, registry, seed, dan kalender yang sama): swap kecil, tepat di batas per transaksi, satu unit di atasnya, deretan swap yang menghabiskan jendela, fee dan batas di tiap fase (PRE, REGULAR, POST, OVERNIGHT, CLOSED), pause pool, halt, pemulihan 60 detik, dan pause aset. Setelah tiap langkah dibandingkan: hasil swap (jumlah masuk dan keluar), selector revert dari hook, seluruh `PolicyView` (mode, fase, flag, alasan, fee, batas efektif, sisa jendela dan penutupan, validUntil, nonce), `PoolState`, `Buckets`, dan `episodeGross`. Semuanya sama. Skenario memuat isian dan penolakan di tiap fase.

Perbedaan yang sengaja, dan tidak lebih dari ini:

| Perbedaan | Dalam tes | Alasan |
| --- | --- | --- |
| Batas diturunkan dari principal yang diukur, bukan diisi pembuat | pool lama diberi batas yang sama dengan hasil turunan hook bersama (jadi selisih pembulatan tidak muncul) | keputusan lead 1 |
| `hookData` non-kosong ditolak | tidak dijalankan (hook lama menerimanya, hook baru `ContextMismatch`) | 3.9, aturan isolasi 1 |
| `configHash` dan `stateHash` berbeda | tidak dibandingkan | hash memuat alamat hook dan id pool yang memang berbeda |
| Target pause per pool memakai alamat turunan `pauseTarget(poolId)`, bukan alamat hook | tiap hook di-pause lewat targetnya sendiri | satu hook untuk banyak pool |
| Saklar pause tingkat hook | tidak ada di hook lama | keputusan lead 5 |

Catatan batas: tes ini jalan di PoolManager v4 lokal dengan registry tiruan, bukan di fork. Hook lama tidak bisa dibuat lewat factory-nya di fork tanpa menambah pembuatan pool lama, jadi yang diuji di fork adalah hook bersama itu sendiri (bagian 13).

### 3.9 Daftar perilaku yang sengaja dihapus

| Dihapus | Alasan | Dampak |
| --- | --- | --- |
| `TREASURY_ONLY` liquidity dan `TreasuryAdapter` | pembuatan publik hanya `PUBLIC`; mengurangi kode hook | Pool treasury tidak ada di v7.0. Pool lama tidak terpengaruh |
| `PRICE_GUARDED` + `referenceAdapter0/1` + `referenceMode` | memerlukan adapter Chainlink yang diberikan pembuat pool, memperluas permukaan serangan; pool mainnet yang ada di rehearsal adalah `SESSION_ONLY` | Hanya `SESSION_ONLY` di v7.0. Perlu konfirmasi lead (pertanyaan 3) |
| `hookData` dengan paket update oracle di swap, dan `prepareOracleUpdates(...)` | `SessionRegistry.applyPoolOracleUpdates` adalah panggilan tulis ke registry lama (aturan isolasi 1). `SESSION_ONLY` tidak butuh update sesi, dengan syarat sisi non-stok adalah aset tanpa sumber harga (`AssetPolicy.oraclelessCounterasset`: bukan stok, `capabilityMask == 0`, semua adapter nol). Sisi stok selalu dianggap sehat oleh `BellPolicyDependencyReader`; sisi non-stok yang punya adapter malah menuntut health report dari registry, yang tidak bisa diperbarui hook baru | `hookData` non-kosong ditolak dengan `ContextMismatch`. Router umum dengan `hookData` kosong tetap jalan (rehearsal C4) |
| Zero-arg views dan kecocokan `IBellHook` | satu hook banyak pool | Konsumen lama tidak bisa dipakai; port per tahap |
| Hook per pool (CREATE2 per pool, `BellHookDeployerV3`, tambang salt per pool) | satu hook bersama | Penambangan salt sekali, bukan per pembuatan pool |
| Cap yang diisi pembuat pool (kalau A) | lihat 3.5 | |
| `policyId`, `templateCodeHash` per pool | konstanta/global | |
| `decimals()` dibaca tiap swap | di-cache di `cfg` saat registrasi | Aset admitted divalidasi `descriptor.decimals == token.decimals()` |

---

## 4. Pembuatan pool oleh siapa saja dan validasi oleh hook

### 4.1 Alur `createAndSeed`

`BellSharedFactory.createAndSeed(CreateRequestV7)`: mengikuti `BellPoolFactory.createAndSeed` (urutan, saldo, refund, `_entered`), dengan perbedaan:

- Tidak ada `hookDeployer`, tidak ada `profileHash`, tidak ada `PoolConfig` di request. Profil global (PoolManager, PositionManager, registry) adalah `immutable` factory dan sama dengan yang di hook.
- Request memuat: `token0, token1, asset0, asset1, nonce, deadline, recipient, sqrtPriceX96, tickLower, tickUpper, liquidity, amountMax[2], maxServiceFee`. Tidak ada `salt`, tidak ada cap, tidak ada `poolClass` (selalu `SESSION_ONLY`).
- Urutan: validasi → `nonces[msg.sender]++` → `hook.registerPool(init)` → emit `PoolCreated(hook, poolId, configHash, creator, recipient)` → `PoolManager.initialize(key, sqrtPriceX96)` → tarik token, mint lewat PositionManager (`MINT_POSITION`, `SETTLE_PAIR`) → verifikasi posisi (`PositionReceipt.verifyPublicPosition`) → verifikasi saldo → `hook.activatePool(poolId, requestHash, tokenId)` → `establishAuction` (kalau ada) → biaya layanan → refund.
- Biaya layanan: 49 × 10^decimals USDG, ditarik ke `serviceRecipient` di akhir (bila ada langkah sebelumnya gagal, seluruh transaksi revert dan biaya tidak ditarik). `serviceToken`, `serviceRecipient`, `serviceFee` adalah `immutable`; tidak ada setter. Pembuat tidak boleh sama dengan penerima biaya (aturan yang ada).
- `maxServiceFee` melindungi pembuat; tidak ada penarikan lain.

### 4.2 Validasi oleh hook (karena publik)

Hook tidak percaya factory sepenuhnya: `registerPool` memeriksa semuanya sendiri. Pemeriksaan murah dilakukan di hook; pemeriksaan admisi aset dilakukan di `BellSharedValidator` (kontrak stateless, `immutable` di hook, dipanggil dengan STATICCALL), supaya kode hook tidak membengkak. Validator hanya bisa menjawab; hook yang menolak atau menerima.

Di hook:
- `msg.sender == factory`; pool belum `registered`.
- `token0 < token1`, keduanya punya kode, `asset0 != asset1`, keduanya `!= 0`.
- `poolClass == SESSION_ONLY`.
- `tickLower < tickUpper`, kelipatan 60, dalam `TickMath.MIN_TICK..MAX_TICK`; `liquidity != 0`; `requestHash != 0`.
- `decimals()` kedua token `<= 18`, lalu disimpan di `cfg`.

Di `BellSharedValidator` (view):
- Untuk tiap sisi: `assetRegistry.descriptorIdForToken(token) == asset`, `descriptor.id/token` cocok, `expectedCodeHash == token.codehash`, `implementationFingerprint != 0`, `evidenceHash != 0`, `descriptor.decimals == token.decimals()`. Artinya hanya aset yang sudah diterima registry yang bisa dipakai; pembuat tidak bisa membawa token sembarang.
- Tepat satu sisi `isStock` (aturan `SESSION_ONLY` di `BellPoolFactory._validate`), kalender stok tersedia, tidak ada pause aset (`targetId(2, token)`).
- Sisi non-stok harus lolos `AssetPolicy.oraclelessCounterasset`. Ini pemeriksaan baru: `BellPoolFactory._admitted` sekarang tidak menuntutnya untuk `SESSION_ONLY`, padahal tanpa itu pool bisa dibuat tapi swapnya tertahan menunggu health report yang tidak ada jalur memperbaruinya. Belum saya cek apakah descriptor USDG di registry mainnet memenuhinya (tidak ada RPC di sesi ini); wajib dicek di tes fork.

Di factory (pemeriksaan permintaan, sama seperti sekarang): deadline, nonce, `recipient > address(2)`, `recipient != factory/PositionManager`, `r.maxServiceFee >= serviceFee`, harga awal di dalam rentang tick seed, `amountMax != 0`.

Di hook saat aktivasi: principal minimal (3.3), `closureCap <= maximumClosureCap`, health dan kalender lewat `activationStatus`.

### 4.3 Kasus yang baru karena satu hook

- **Satu pool per pasangan.** `PoolKey` tetap (fee dinamis, spacing 60, hook bersama), jadi `NVDA/USDG` hanya bisa ada sekali. Sekarang tiap pembuat punya hook sendiri sehingga banyak pool untuk pasangan yang sama bisa ada. Risiko: pihak lain membuat `NVDA/USDG` lebih dulu dengan seed kecil. Pertanyaan 2.
- **Inisialisasi langsung di PoolManager.** Siapa pun bisa memanggil `PoolManager.initialize` dengan `hooks = BellSharedHook`. `_beforeInitialize` menolak karena `sender != factory` dan pool belum terdaftar.

---

## 5. Keamanan isolasi

### 5.1 Jaminan

| # | Jaminan | Bagaimana |
| --- | --- | --- |
| G1 | Satu pool tidak bisa menulis state pool lain | Satu mapping `_pools`; setiap fungsi bekerja lewat `Pool storage p`; `_pools[` hanya ada di `_pool()`. Tidak ada variabel storage lain (dikunci tes layout) |
| G2 | Identitas pool dalam callback tidak bisa dipalsukan | `poolId = key.toId()` dari PoolManager; `onlyPoolManager`. `PoolKey` memuat alamat hook, jadi pool dengan hook lain tidak bisa masuk |
| G3 | Fungsi eksternal hanya menyentuh pool yang disebut | `registerPool`/`activatePool` factory-only; `refreshState(poolId)`/`activateStagedPool(poolId)` permissionless tapi hanya menulis `p.state` dari hasil evaluasi `p` sendiri |
| G4 | Tidak ada admin atau setter | Tidak ada owner, proxy, delegatecall, setter. Konfigurasi tulis-sekali |
| G5 | Transient tidak bertabrakan | Kunci memuat `poolId`; hash callback dinolkan sesudah dipakai |
| G6 | Pause per pool | Target pause per pool (`pauseTarget(poolId)`); pause pool A tidak dibaca pool B |
| G7 | Kegagalan dependensi tidak menyebar | Evaluasi satu pool hanya membaca input pool itu; reader yang gagal jadi alasan blokir (`SETUP`), bukan revert ke pool lain |
| G8 | Tidak ada DoS lintas pool | Tidak ada loop atas pool; biaya swap tidak tergantung jumlah pool |

### 5.2 Kopling yang tetap ada (dinyatakan terang)

1. Aset yang sama di dua pool berbagi fakta tingkat aset: kalender, pause aset, halt, health. Ini kebenaran pasar dari satu sumber (aturan isolasi 2), bukan state pool.
2. Satu kode hook untuk semua pool: bug di hook berdampak ke semua pool. Jawabannya tes isolasi dan seed kecil di pool pertama.
3. Allowlist Uniswap berlaku per alamat hook: dicabut berarti semua pool terdampak (sudah di brief).
4. PoolManager resmi memiliki pengendali biaya protokol milik Uniswap; hook tidak mengontrolnya. Hook tidak bergantung padanya (`validateActual` memakai delta aktual termasuk biaya core).
5. Factory: `nonces[creator]` dan `_entered` bersifat global tetapi tidak dibaca hook.

### 5.3 Tes invarian yang membuktikannya

Handler membuat 3 sampai 4 pool dengan pembuat berbeda, lalu secara acak: swap (dua arah, ukuran sekitar batas), tambah likuiditas publik, `refreshState`, majukan waktu melintasi fase kalender (mock registry), pause/resume pool lewat `pauseTarget`, mulai/akhiri halt, buat pool baru.

| Invarian | Cara cek |
| --- | --- |
| I1 jejak penulisan: setiap slot storage hook yang ditulis oleh aksi pada pool `p` ada di dalam ruang slot `p` | `vm.record()` sebelum aksi, `vm.accesses(hook)` sesudahnya; hitung ruang slot `keccak256(abi.encode(p, slotOf(_pools)))` + offset struct, dan untuk `episodeGross` + `keccak256(nonce, ...)`; semua slot tulis harus masuk |
| I2 hash seluruh state pool `q != p` (`state`, `buckets`, `episodeGross[0..n]`, `seed*`, `cfg`) sebelum dan sesudah aksi pada `p` | sama persis |
| I3 `getPolicy(q)` sebelum dan sesudah pause/resume/halt untuk pool `p` yang tidak berbagi aset dengan `q` | sama persis. Untuk pool yang berbagi aset, hanya field turunan aset yang boleh berubah |
| I4 `buckets.currentGross + previousGross` tidak melewati `windowCap` per pool | tiap swap yang lolos |
| I5 gross episode per `closureNonce` tidak melewati `closureCap` | tiap swap saat latch |
| I6 hook tidak pernah memegang token | saldo hook nol |
| I7 `registered` tidak pernah turun dan `cfg` tidak pernah berubah | snapshot `cfg` tiap pool |
| I8 hook tidak punya callback remove-liquidity | bit alamat `0x2cc0`; `afterRemoveLiquidity` salah; keluar lewat PositionManager tidak memanggil hook |

Fuzz tambahan: kunci `poolId` hasil fuzz (token acak yang lolos validator mock) tidak pernah menulis ke pool lain; `afterSwap` tanpa `beforeSwap` revert; dua swap berurutan pada pool yang sama dalam satu transaksi.

---

## 6. Ukuran kontrak dan gas

### 6.1 Ukuran (EIP-170 = 24.576 byte)

| Kontrak | Runtime sekarang (`contracts/out`) |
| --- | --- |
| `BellHook` | 23.250 |
| `BellHookV3` (dasar hook bersama) | 23.620, sisa ruang 956 byte |
| `BellPolicyOracleV3` | 19.575 |
| `BellPolicyDependencyReader` | 9.303 |
| `BellModeEvaluator` | 14.030 |
| `BellPoolFactoryV3` | 22.498 |
| `BellRouter` | 8.045 |
| `BellOpeningAuction` | 13.519 |

Perkiraan untuk `BellSharedHook`, belum terukur:

- Bertambah: `registerPool` (pemeriksaan + penulisan 4 slot), akses mapping dan penghitungan `configHash`, serialisasi transient (assembly), view yang menerima `poolId`, `pauseTarget`. Kira-kira +1.000 sampai +1.800 byte.
- Berkurang: cabang `TREASURY_ONLY` (`_trustedSeedProvider`, `activatePool`), `_applyEncodedOracleUpdates` dan `prepareOracleUpdates`, builder `config()` 30 field, pembacaan 30 `immutable` (tiap `PUSH32` 33 byte). Kira-kira −800 sampai −1.600 byte. Konstruktor (validasi dependensi, `_probeProtocolFeeController`) tidak masuk runtime.
- Dugaan akhir 23.000 sampai 24.500 byte. Terlalu dekat batas untuk dijanjikan.

Gerbang tahap 2 (diukur di profil `v7` dengan metadata, lihat 6.3): compile pertama; bila runtime > 24.000 byte, turun dalam urutan ini: (1) pindahkan komposisi aktivasi/staged ke oracle (stateless), (2) pindahkan serialisasi snapshot ke library internal yang lebih ringkas, (3) pindahkan view besar (`config`) ke `BellSharedLens` yang membaca lewat getter kecil. Tidak ada delegatecall di semua urutan itu (tetap tidak ada delegatecall).

Factory: lebih kecil dari `BellPoolFactoryV3` (tanpa deployer, jalur `PRICE_GUARDED`, cabang treasury), perkiraan 15.000 sampai 19.000 byte.

### 6.2 Gas per swap (perkiraan, harus diukur)

Dasar hitungan: satu swap di hook sekarang menulis snapshot `Context` + `Snapshot` ke storage (kira-kira 14 slot menurut `SwapEvaluation.sol`) dan satu slot hash callback, lalu menghapusnya. Setiap penulisan nol ke bukan-nol di storage seharusnya sekitar 22.100 gas, dengan refund saat dihapus.

| Komponen | Perubahan kasar |
| --- | --- |
| Baca `cfg` (4 slot, dingin) | +8.400 |
| Baca `seed.principal` untuk cap (1 slot, dingin) | +2.100 |
| Hash kunci mapping dan `configHash` | +1.000 sampai +2.000 |
| `decimals()` di-cache (dua STATICCALL berkurang) | −4.000 sampai −6.000 |
| Snapshot dan hash callback ke transient, bukan storage (15 slot) | sekitar −300.000 sebelum refund; bersih sekitar −240.000 sampai −300.000 |
| Total bila transient dipakai | sekitar −240.000 sampai −290.000 |
| Total bila snapshot tetap di storage | sekitar +6.000 sampai +10.000 |

Cara mengukur di tahap 2: skenario sama (rehearsal C3/C4 di fork canonical PoolManager) dijalankan di `BellHookV3` dan `BellSharedHook`, bandingkan `gasUsed` swap pertama (dingin) dan kedua (hangat) dengan `forge snapshot`. Angka di atas adalah perkiraan sampai hasil itu ada.

### 6.3 Exact match di Sourcify: profil build v7 dan ukuran (syarat lead 15 Des)

Semua kontrak v7 harus `exact_match`, bukan `match`. Preseden di repo: hook lama hanya bisa `match` karena factory membangunnya tanpa metadata hash (`docs/einstein-ant-launch.md`), dan profil default `contracts/foundry.toml` memakai `bytecode_hash = "none"`. Nest, Lens, dan Perps exact match karena profil sendiri dengan `bytecode_hash = "ipfs"` dan `cbor_metadata = true`.

**Profil `v7`** (usulan, tabel baru di akhir `contracts/foundry.toml`):

```toml
[profile.v7]
src = "src/v7"              # hanya kontrak baru; impor ke src/libraries, src/types dst. tetap boleh
test = "test/shared"
out = "out-v7"
cache_path = "cache-v7"
libs = ["lib"]
auto_detect_remappings = false
solc_version = "0.8.26"
optimizer = true
optimizer_runs = 1          # sama dengan produksi (default, lens, perps)
via_ir = true
evm_version = "cancun"
bytecode_hash = "ipfs"
cbor_metadata = true
remappings = [ ...sama persis dengan [profile.lens]... ]
fs_permissions = [{ access = "read", path = "out-v7" }, { access = "read-write", path = "../deployments/v7" }]
```

Fakta tentang aman bagi build lama:
- Foundry hanya membaca tabel profil yang dipilih (`FOUNDRY_PROFILE=v7` atau `--profile v7`). Tabel baru tidak mengubah `[profile.default]`, `nest`, `lens`, `perps`, `pq_*`; setiap profil punya `out` dan `cache_path` sendiri, jadi artefak profil lain tidak tertimpa.
- Tes tahap 2 yang membuktikannya: `forge build` profil default sebelum dan sesudah penambahan profil; `deployedBytecode` semua artefak di `contracts/out` identik (hash per berkas).

**Ukuran dengan metadata.** Metadata CBOR ipfs menambah tepat 53 byte di ujung runtime (terukur dari `BellUnifiedLens` di `out-lens-ipfs`: `a2 64 'ipfs' 58 22 <34 byte> 64 'solc' 43 00 08 1a 00 33`). Metadata ikut dihitung EIP-170. Dasar `BellHookV3` 23.620 byte (tanpa metadata) menjadi sekitar 23.673 byte, sisa 903 byte. Gerbang 24.000 byte (keputusan 9) dihitung di profil `v7`, bukan profil default: tes ukuran memakai artefak `out-v7`. Batas initcode EIP-3860 (49.152 byte) tidak jadi masalah (hook sekitar 24.000 byte + argumen konstruktor).

### 6.4 Wadah build: root Foundry terpisah atau profil, dan kenapa profil default tidak diubah

Pertanyaan lead: kenapa tidak membuat hash metadata (ipfs) jadi bawaan di `contracts/foundry.toml`? Jawab: mengubah profil default mengubah bytecode semua kontrak yang dibangun dengannya (metadata 53 byte ikut di ujung kode), sehingga alamat hook hasil CREATE2, `templateCodeHash`, `profileHash`, tes hash rencana deploy di CI, manifes dan bukti yang ada ikut berubah atau rusak. Itu melanggar aturan isolasi. Tujuan "kontrak baru otomatis exact match, tanpa setup berulang" tetap bisa dipenuhi tanpa menyentuh profil default, lewat salah satu dari dua wadah:

| | A. Root Foundry terpisah (mis. `contracts-v7/`) | B. `[profile.v7]` di `contracts/foundry.toml` |
| --- | --- | --- |
| Berkas lama diedit | tidak ada | satu tabel baru di akhir `foundry.toml` |
| Profil default di sana ipfs? | ya (`foundry.toml` sendiri) | tidak; dipilih lewat `--profile v7` yang dibungkus skrip |
| Remapping dan lib | `../contracts/lib/...` dan `bell/=../contracts/src/` | sama dengan profil lens |
| Kunci path sumber di metadata | `../contracts/src/libraries/X.sol`, `../contracts/lib/v4-core/...`, `src/Y.sol` | `src/libraries/X.sol`, `lib/v4-core/...`, `src/v7/Y.sol` (bentuk yang sama dengan nest/lens/perps yang sudah exact match) |
| Sudah saya uji | ya: build sukses 0,2 detik; metadata punya kunci seperti di atas; dua build berturut-turut menghasilkan ujung bytecode identik; target remapping absolut menghasilkan kunci berisi path mesin (`D:/...`) sehingga bytecode tidak portabel: **wajib relatif** | belum (pola sama dengan profil lens yang sudah ada) |
| Risiko | Sourcify mungkin menolak kunci sumber berawalan `..` (belum diuji); skrip submit lama (`verify-exact.mjs`, `root = 'contracts'`) tidak memetakan kunci seperti itu, jadi skrip baru | kecil; satu-satunya edit adalah penambahan tabel |

Catatan tentang percobaan: percobaan lain untuk memakai `foundry-v7.toml` terpisah lewat `FOUNDRY_CONFIG` dan `--config-path` pada forge nightly 1.6.0 di mesin ini tidak berhasil (variabel diabaikan lalu forge membangun seluruh `contracts/`, atau forge crash). Saya hentikan percobaannya dan membersihkan semua berkas sementara; `contracts/out` dan `contracts/cache` tidak berubah. Jadi "berkas config alternatif di dalam `contracts/`" tidak dipakai sebagai opsi. Pernyataan di 6.3 awal soal berkas terpisah digantikan oleh tabel ini.

Impor dari `contracts/src` (oracle, evaluator, reader, library): tidak mengubah bytecode kontrak lama sama sekali (kontrak lama dibangun profil mereka sendiri dan berkasnya tidak diedit). Yang berubah hanya sisi v7: berkas yang diimpor muncul di `sources` metadata kontrak v7 lengkap dengan `keccak256` isinya, jadi berkas lama itu menjadi **dependensi beku**: kalau kelak ada yang mengedit `ModePolicy.sol` dkk., build ulang v7 dari HEAD menghasilkan metadata lain. Pencegah: tag rilis, dan berkas `deployments/v7/frozen-sources.json` berisi hash tiap berkas lama yang diimpor; CI gagal bila hash di checkout berbeda dari yang tercatat sebelum build rilis. Kunci path dalam metadata tidak masalah untuk Sourcify sejauh sumber yang dikirim memakai kunci dan isi yang sama; yang mudah salah adalah jalur absolut (A dengan remapping absolut) dan akhir baris.

**Rekomendasi: B (`[profile.v7]`) sekarang, A bila uji Sourcify lolos.** Alasan: B memakai bentuk kunci yang sudah terbukti exact match di mainnet untuk nest, lens, dan perps; A menambah satu ketidakpastian (kunci `..`) tanpa manfaat bagi hasil akhir. Langkah pertama tahap 2 adalah uji kecil: satu kontrak mainan dengan dua bentuk kunci (diminta persetujuan lead sebelum menulis ke mainnet; satu transaksi deploy murah) untuk melihat apakah Sourcify v2 menerima A. Bila ya, pindah ke A karena profil default-nya sudah ipfs dan nol edit pada berkas yang ada. Hasil akhirnya sama bagi pengguna: satu perintah.

**Satu perintah, selalu exact match** (skrip pembungkus, berkas baru):

| Perintah | Isi |
| --- | --- |
| `pnpm v7:build` | `forge build` dengan wadah v7 (`--root contracts --profile v7 --force` untuk B), lalu cek `settings` metadata (ipfs, cbor, runs 1, via_ir, cancun, tanpa library), cek ukuran (gerbang 24.000 termasuk metadata), tulis `build-<tag>.json` |
| `pnpm v7:verify-exact` | membaca `deployments/v7/mainnet-4663.json`, mengajukan tiap alamat ke Sourcify v2, memeriksa `exact_match`, **keluar gagal bila ada yang bukan** |
| `pnpm v7:check` | build dua kali dan membandingkan, hash dependensi beku, hash sumber vs metadata |

Skrip ini berada di paket baru `packages/v7` (pola `packages/*` sudah ada di `pnpm-workspace.yaml`, jadi `pnpm --filter @bell/v7 run build`). Alias di `package.json` akar (`v7:build` dst.) adalah satu edit kecil pada berkas yang ada; tanpa alias, perintahnya `pnpm --filter @bell/v7 build`.

**Gerbang CI** (workflow baru `.github/workflows/v7-exact-match.yml`, workflow lama tidak diubah): pada PR yang menyentuh `contracts/src/v7/**`, `packages/v7/**`, atau konfigurasi v7, jalankan `v7:check`; pada tag rilis, jalankan `v7:build`, simpan artefak; setelah deploy dan manifes terisi, jalankan `v7:verify-exact` dan gagalkan bila ada kontrak yang bukan `exact_match`. Dengan gerbang ini, kontrak v7 baru tidak bisa masuk manifes tanpa exact match.

---

## 7. Rencana tes tahap 2

Setelah spek disetujui. Urutan kerja: kontrak inti → tes unit → differential → fuzz/invarian → fork → CI.

1. **Unit** (`contracts/test/shared/*.t.sol`, PoolManager lokal dari v4-core lewat harness yang ada seperti `BaseHookCompatibilityHarness`, registry mock yang ada):
   - `registerPool`: tiap jalur `BadConfig` (token urutan, tanpa kode, aset sama, kelas salah, tick salah, validator menolak), hanya factory, tidak bisa dua kali.
   - `_beforeInitialize`: sender bukan factory, pool tidak terdaftar, `initialize` dua kali.
   - Seed: provider salah, liquidity/ticks/salt salah, double capture, `modificationPending`.
   - Aktivasi: buka, tutup terverifikasi, staged lalu `activateStagedPool`, principal terlalu kecil.
   - Cap: pas di 10% per transaksi, 40% jendela rolling, 5% penutupan (±1 unit), pengali per fase.
   - Fee per fase, 5 menit pertama, korporasi, halt (fee 10.000 + cap penutupan).
   - `refreshState`: latch mulai/akhir, kandidat buka kembali, pemisahan 60 detik (59 gagal, 60 lolos).
   - Pause per pool lewat `pauseTarget`, pause aset, saklar hook (kalau disetujui).
   - Penahanan lelang pada swap dan tambah likuiditas; keluar tetap bebas.
   - `hookData` non-kosong ditolak; `afterSwap` tanpa `beforeSwap`; `callbackHash` tidak cocok.
2. **Differential** terhadap hook lama: skenario yang sama (urutan waktu, fase kalender mock, swap) dijalankan di `BellHookV3` dan `BellSharedHook`, bandingkan `PolicyView` (mode, canSwap, reason, fee, cap efektif, sisa), `PoolState` setiap langkah, selector revert. Beda yang diperbolehkan: nilai cap mentah (usulan A) dan `hookData` non-kosong; keduanya dicatat di tes.
3. **Fuzz**: ukuran swap sekitar batas; urutan waktu dan fase; `PoolInit` acak; kunci pool acak; `hookData` acak.
4. **Invarian isolasi**: bagian 5.3, `fail_on_revert = true` seperti `foundry.toml`.
5. **Layout/CI**: tes `storageLayout`; grep `_pools[` hanya di `_pool()`; tes ukuran runtime (`<= 24.000`).
6. **Fork di PoolManager resmi** (`RH_MAINNET_RPC_SECONDARY`, workflow seperti `canonical-pm-fork-test.yml`, tanpa broadcast):
   - Pasang seluruh tumpukan baru; buat `NVDA/USDG` dan `ANT/USDG` dengan pembuat berbeda.
   - Swap lewat `BellSharedRouter` dan router polos dengan `hookData` kosong untuk kedua pool.
   - Pause pool 1 lewat `pauseTarget`; pool 2 tetap swap.
   - Keluar likuiditas lewat PositionManager resmi untuk kedua pool; hook tidak dipanggil.
   - `PoolManager.initialize` langsung oleh pihak luar revert.
   - Pembuatan pasangan yang sama dua kali revert.
   - Bit alamat hook `0x2cc0`.
   - Perbandingan gas dengan `BellHookV3` pada skenario yang sama.
   - Tidak ada penulisan ke kontrak lama: ambil `vm.accesses` pada alamat registry lama selama seluruh skenario; harus kosong untuk penulisan.
7. **CI**: workflow baru `.github/workflows/shared-hook-tests.yml` (berkas baru; workflow lama tidak diubah).

### 7.1 Tes exact-match dan reproduksibilitas (syarat lead)

8. **Build reproducible.** `forge build --profile v7 --force` dua kali dari clone bersih menghasilkan `deployedBytecode` dan `bytecode` identik per kontrak (hash disimpan di `deployments/v7/build-<tag>.json`).
9. **Bytecode deploy fork = hasil build profil v7.** Tes fork memasang seluruh tumpukan dari `type(X).creationCode` profil v7, lalu untuk tiap kontrak membandingkan `address.code` dengan `deployedBytecode` artefak: sama persis di luar rentang `immutableReferences` (dibaca dari JSON artefak lewat `vm.readFile`/`vm.parseJson`), dan 53 byte ujung (metadata) sama persis. Untuk hook bersama: alamat dari CREATE2 deterministik (`0x4e59…956C`, ada di chain 4663) dengan salt tambangan, cek bit `0x2cc0` dan `keccak256(initcode)` sama dengan yang dihitung skrip penambang.
10. **Tidak ada library yang perlu di-link.** Tes membaca `settings.libraries` di metadata tiap kontrak dan gagal kalau tidak kosong. (Cek saya: tidak ada fungsi `external`/`public` di `src/libraries`; yang ada hanya deklarasi antarmuka di `PositionReceipt.sol`.)
11. **Sumber cocok hash metadata.** Skrip (bagian 11) menghitung `keccak256` tiap berkas sumber dan membandingkannya dengan `sources[*].keccak256` di metadata, sebelum deploy.
12. **Kontrak buatan kontrak.** Oracle membuat reader di konstruktornya; modul lelang membuat satu lelang per pool lewat `new`. Tes memastikan alamat anak ditemukan lewat getter/event dan masuk manifes.

---

## 8. Keputusan lead (15 Des 2026)

Semua pertanyaan 1 sampai 10 sudah dijawab. Pertanyaan 4 sampai 10: "ikut semua rekomendasi".

| # | Keputusan | Akibat di spek |
| --- | --- | --- |
| 1 | Cap diturunkan hook dari principal yang diukur: 10% per transaksi, 40% jendela, 5% penutupan. Pembuat tidak mengisi | 3.5, `PoolCfg` tanpa cap |
| 2 | Satu pool per pasangan. Seed minimum di sisi USDG (awal 100, diubah lead 16 Des menjadi 20; lihat bagian 10), dicek factory terhadap principal terukur. Bisa diatur terbatas lewat governance yang ada (bagian 10). Pool resmi (NVDA, lalu ANT) dibuat dari dompet lead sebelum pembuatan publik dibuka | 4.3, bagian 10 |
| 3 | v7.0 hanya `SESSION_ONLY` + `PUBLIC`, `hookData` kosong. `PRICE_GUARDED` dan `TREASURY_ONLY` versi sendiri. Analisis ANT (bagian 9) tidak mengubah cakupan: ANT sudah `SESSION_ONLY`, jadi ikut v7.0 | 3.9, bagian 9 |
| 4 | Opening auction dipindah di tahap 2: `BellSharedAuctionRegistry`, `BellSharedAuctionModule`, `BellSharedOpeningAuction` terikat `(hook, poolId)`. Closing auction menyusul sesuai urutan brief | 3.4 |
| 5 | Ada saklar darurat tingkat hook: `pauseState(targetId(1, address(hook)))` dibaca di `_beforeSwap` dan `_beforeAddLiquidity`; tidak pernah di jalur keluar | 3.7 |
| 6 | Oracle (`BellPolicyOracleV3`), reader, dan evaluator: instance baru dari source yang sama, tanpa edit. Satu-satunya yang dibaca dari tumpukan lama: asset, calendar, session, safety registry, dan HaltRegistry `0xc7cD9dd031989536EfFB999BcA4cCc92e03F6A1B` (alamat dari `evidence/einstein/ant-mainnet-record.json`) | 0, 3.6 |
| 7 | Penerima fee 49 USDG: `0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC` (sama dengan semua factory live), `immutable` di factory | 4.1 |
| 8 | Snapshot swap dan hash callback di transient storage, dikunci per `poolId` | 2, 6.2 |
| 9 | Gerbang ukuran hook: runtime paling besar 24.000 byte; bila terlampaui, urutan mitigasi di 6.1 tanpa mengubah perilaku | 6.1 |
| 10 | Konsumen lama (Nest, Specialist, Vault, Upstairs, closing auction, Lens, router) dibuat versi `poolId`-aware di tahap masing-masing; tahap 1 hanya mengunci ABI hook bersama | 3.8 |

### Masih menunggu lead (bagian 10.6)

| # | Pertanyaan | Rekomendasi |
| --- | --- | --- |
| 11 | Pengecualian tertulis atas aturan isolasi 1 untuk jalur governance (menulis antrean di `SafetyControllerV2` dan menghabiskan satu leaf `GOVERNANCE`) agar seed minimum bisa diatur | Setuju, hanya untuk mengatur kontrak baru. Kalau tidak: seed minimum permanen |
| 12 | v7.0 hanya pasangan stok/USDG? | Ya |
| 13 | Konstanta kekal di factory: rentang 10 sampai 1.000 USDG dan jeda 2 hari | Setuju, kecuali lead mau angka lain |

Catatan ANT yang dibawa ke tahap 2 (bagian 9.5): cakupan tidak berubah, dengan satu syarat uji fork (halt, pemulihan, penutupan akhir pekan tanpa report). Cap pool ANT baru dua kali lipat pool ANT yang live (yang live memakai setengah ukuran standar).

---

## 9. ANT/USDG di v7.0 (jawaban atas usulan SessionRegistry baru)

Dicek 15 Des 2026 dengan panggilan baca ke mainnet (RPC dari `.env`, tanpa tulis) dan source. Kesimpulan di 9.5.

### 9.1 Fakta pool ANT yang live

Hook `0x5839006Fdb458b81e50d9d393A775c1B5F406cc0`, `config()`: `poolClass = 1` (**SESSION_ONLY**, bukan 0), `liquidityMode = 0` (PUBLIC), `referenceMode = 0`, `referenceAdapter0/1 = 0`, `treasuryAdapter = 0`, PoolManager milik BELL (`0x8b26…7B56`). Sama dengan `scripts/einstein/create-ant-pool.mjs` (`poolClass: 1`). Jadi ANT sudah masuk definisi cakupan v7.0 (`SESSION_ONLY` + `PUBLIC`). Premis "ANT poolClass 0 / PRICE_GUARDED" tidak benar untuk pool yang live.

### 9.2 Apakah ANT butuh report di hookData untuk swap? Tidak

Pada saat pengecekan, `getPolicy()` pool ANT: `canSwap = true`, mode `ACTIVE`, `reasonBits = 0`. Pada saat yang sama `SessionRegistry(0xC8E4…8Ae8).health(ANT)` menjawab `ready = false`, `reasonBits = 256` (`REPORT_INVALID_OR_STALE`), `validUntil` sekitar 10,4 jam yang lalu. Artinya pool tetap bisa swap walau report ANT sudah basi: sesuai `BellPolicyDependencyReader`, kaki stok pada `SESSION_ONLY` dianggap sehat tanpa health report (`anytimeSessionOnlyStock`), dan sisi USDG tanpa sumber harga. Report yang dibawa swap (`/ant-update`) tidak diperlukan hook untuk mengizinkan swap; di source tidak ada jalur di mana harga report menentukan harga swap `SESSION_ONLY`.

Syarat sisi USDG (4.2) terpenuhi di registry mainnet: descriptor USDG `isStock = false`, `capabilityMask = 0`, kelima adapter nol, `decimals = 6`.

Catatan yang belum terbukti: komentar `ant-keeper.mjs` bilang pool yang RECOVERING butuh report yang lebih baru dari checkpoint dan penutupan terencana butuh anchor tertangkap, kalau tidak pool jadi HALTED. Dari kode reader yang sekarang, `SESSION_ONLY` tidak perlu keduanya (observasi diisi `block.timestamp`, penutupan terencana tanpa anchor). Komentar itu bisa warisan dari versi sebelum commit `f9b8142`, atau reader pool yang live berbeda. Harus dibuktikan di tes fork tahap 2: halt, pemulihan, dan penutupan akhir pekan pada pool `SESSION_ONLY` dengan `hookData` kosong dan tanpa report apa pun.

### 9.3 Jawaban pertanyaan 1 dan 2: usulan instance SessionRegistry baru

1. **Bisa baca konfigurasi lama tanpa tulis?** Sebagian. `SessionRegistry` menerima `assetRegistry` dan `calendarRegistry` di konstruktor, jadi instance baru bisa membaca descriptor dan `sourceConfig` ANT dari AssetRegistry lama dan kalender lama tanpa menulis ke sana. Tetapi konfigurasi delegasi ANT (`delegate`, `delegateUntil`, `delegateEpoch`) tidak ada di registry aset; ada di dalam empat `DelegatedAttestedSourceAdapter` yang live.
2. **Yang tetap menulis ke kontrak lama walau registry sudah baru:**
   - `SessionRegistry.refreshStockWithReports` memanggil `adapter.publishDirect(...)` dan `adapter.decodeVerified(...)`. Keduanya tanpa pembatasan pemanggil dan **menulis** state adapter lama (`_currentDirect`, `referencePrice18`, `referenceAt` lewat `_checkStep`). Jadi instance registry baru tetap menulis ke kontrak lama, dan melanggar aturan isolasi 1.
   - State itu juga dipakai tumpukan lama (batas lonjakan 3%, `observedAt` harus naik), jadi dua tumpukan akan saling mempengaruhi.
   - Menghindarinya butuh adapter baru, dan itu butuh descriptor baru di AssetRegistry baru, dan admisi lewat governance hybrid pada HybridAuth yang live (menghabiskan leaf governance = tulis ke kontrak lama), atau seluruh rantai auth baru. Itu pekerjaan jauh lebih besar dari tahap 1.
   - Penulisan operasional yang ada dan tidak melewati hook: HaltRegistry (`halt/renew/resume`, REPORTER hybrid-signed), kalender (`activateRoot/activateInterval`, keeper), pembaruan delegasi (workflow GitHub), `captureClose` (hanya untuk jalur yang butuh anchor; `SESSION_ONLY` tidak butuh). Semua itu dikerjakan operator pada registry lama dan tetap jalan; hook baru hanya membaca `haltedUntil`, kalender, descriptor, pause.

### 9.4 Risiko tambahan kalau jalur hookData dihidupkan untuk ANT

- Kode `_applyEncodedOracleUpdates` kembali ke hook yang sisa ruangnya hanya 956 byte (6.1).
- Pemanggil swap mengontrol payload yang ditulis ke registry bersama; payload buruk membuat swap pool itu revert dan memakan gas. Bukan kebocoran antar pool, tapi permukaan serangan baru.
- Update ditulis per aset, bukan per pool: dua pool dengan aset yang sama (mis. ANT/USDG dan ANT/WETH) berbagi state hasilnya. Ini kopling lintas pool yang sebelumnya kita larang.
- Instance registry baru itu kontrak ke-8 yang perlu manifes, bukti Sourcify, dan tes sendiri.

### 9.5 Kesimpulan

**ANT/USDG ikut v7.0, tanpa SessionRegistry baru dan tanpa jalur hookData.** Alasan: pool ANT sudah `SESSION_ONLY` + `PUBLIC`, dan bukti on-chain menunjukkan ia swap tanpa report segar. Usulan SessionRegistry baru tidak menyelesaikan masalah (adapter lama tetap tertulis) dan menambah risiko.

Syarat sebelum janji ini dipegang (masuk rencana tes tahap 2):
1. Tes fork: pool ANT baru di PoolManager resmi lewat siklus buka, halt dan pemulihan, penutupan akhir pekan, buka kembali, semuanya dengan `hookData` kosong. Kalau satu langkah macet karena butuh report, ANT turun ke v7.1 dan keputusan ini dibuka lagi.
2. Frontend: halaman swap yang kelak menunjuk ke tumpukan baru harus berhenti mengirim `oracleUpdates` untuk ANT (hook baru menolak `hookData` non-kosong). Router baru tidak menerima field itu.
3. Harga ANT di UI dan Lens tidak bergantung pada hook; sumbernya tetap Worker `/ant-update`, tidak berubah.

Dua hal yang perlu lead tahu:
- **Cap berbeda.** Pool ANT yang live memakai cap setengah ukuran standar: `seedPrincipal` USDG 4.800.000, `tradeCap` 240.000 (5%), `windowCap` 960.000 (20%), `closureCap` 120.000 (2,5%), karena dibuat dengan `--caps-factor 0.5`. Pool ANT baru di v7 akan mengikuti aturan standar 10/40/5% (keputusan lead no. 1), jadi batasnya dua kali lipat pool ANT sekarang untuk seed yang sama. Kalau ANT harus tetap seketat sekarang, itu butuh seed lebih kecil atau aturan sendiri (aturan sendiri = versi berikut, bukan v7.0).
- **Pool ANT lama tidak dipindah**, ia tetap hidup di tumpukan lama; pool ANT v7 adalah pool baru dengan seed dari dompet lead (brief, keputusan 2). Kalau seed 100 USDG minimum dipakai, ANT v7 butuh sekitar 100 USDG + token ANT yang setara + biaya 49 USDG.

---

## 10. Seed minimum yang bisa diatur terbatas (keputusan lead 15 Des 2026)

> **Keputusan lead 16 Des 2026: nilai awal diturunkan dari 100 ke 20 USDG dan dipertahankan di 20 USDG** (tidak perlu dinaikkan kembali ke 100 USDG setelah deploy; jalur governance tetap tersedia sebagai opsi bila suatu saat dibutuhkan). Rentang 10 sampai 1.000, jeda 2 hari, fee 49 USDG, dan aturan lain tidak berubah. Risiko yang sudah disampaikan ke lead dan diterima: selama minimum rendah, orang lain bisa membuat pool NVDA, ANT, AAPL, atau TSLA dengan seed kecil. Karena satu pasangan hanya satu pool dan batas diturunkan dari seed saat pembuatan, pasangan itu terkunci dengan batas kecil, dan perubahan minimum sesudahnya tidak mengubah pool yang sudah ada. Pembuatan terbuka sejak factory ter-deploy. Langkah opsional: `docs/v7-deploy-plan.md` bagian 6.1.

Aturan: mulai 20 USDG (semula 100); berubah hanya lewat governance BELL yang sudah ada, dengan jeda 2 hari dan dua tanda tangan; hanya di rentang tetap; hanya untuk pool yang dibuat sesudahnya; tidak pernah menyentuh pool yang ada. Dua temuan sebelum desainnya:

1. **Jeda 2 hari tidak datang dari governance yang ada.** `SafetyControllerV2` mainnet (`0x5518…505d`, `governance()` = dirinya sendiri) menjawab `governanceDelaySeconds() = 0` (`operationExpirySeconds = 604800`). Itu pilihan peluncuran yang disengaja (`docs/MAINNET-DEPLOY.md`, "bukan 48 jam penundaan yang dipertahankan"). Controller lama `0x7243…a179` juga 0. Jadi `queueGovernanceCall` lalu `executeGovernanceCall` bisa terjadi di blok yang sama. Jeda 2 hari harus dibangun di `BellSharedFactory` sendiri.
2. **"Dua tanda tangan" memang ada.** `HybridAuth.authorize` menuntut tanda tangan ECDSA dan PQ (SHRINCS) dalam satu aksi, peran `GOVERNANCE`, dan menghabiskan satu leaf PQ.

### 10.1 Kabel di `BellSharedFactory`

State (2 slot, bukan per pool):

```solidity
uint128 public minSeedUsdg;                 // satuan mentah USDG; awal 20 * 10**decimals
struct Pending { uint128 value; uint64 eta; uint64 expiry; }
Pending public pendingMinSeed;              // value == 0 berarti tidak ada
```

Konstanta (bukan setter): `MIN_SEED_FLOOR = 10 * 10**d`, `MIN_SEED_CEIL = 1000 * 10**d`, `MIN_SEED_DELAY = 172800` (nilai yang sama dengan `PolicyConstants.GOVERNANCE_MINIMUM_DELAY_SECONDS`), `MIN_SEED_EXPIRY = 604800`. `d` = decimals USDG, dibaca sekali di konstruktor (seperti `serviceFee`). Rentang 10 sampai 1.000 USDG adalah usulan saya; yang dipakai angka final dari lead.

Fungsi:

| Fungsi | Siapa | Efek |
| --- | --- | --- |
| `queueMinSeed(uint128 v)` | hanya `msg.sender == safetyController.governance()` | `FLOOR <= v <= CEIL` dan `v != minSeedUsdg` dan tidak ada pending; simpan `{v, now + 172800, now + 172800 + 604800}`; emit `MinSeedQueued` |
| `applyMinSeed()` | siapa saja | setelah `eta`, sebelum `expiry`: `minSeedUsdg = value`, hapus pending; emit `MinSeedApplied` |
| `cancelMinSeed()` | hanya governance | hapus pending; emit `MinSeedCancelled` |
| pending kedaluwarsa | | `applyMinSeed` revert; antre ulang (satu pending bisa dihapus siapa saja lewat `cancelExpired()` supaya tidak mengunci antrean) |

Pemeriksaan di `createAndSeed`: setelah seed terukur, `principal[usdgIndex] >= minSeedUsdg`; dibaca dari variabel itu saat transaksi pembuatan, jadi hanya pool yang dibuat sesudah `applyMinSeed` ikut aturan baru. Nilai ini tidak disimpan per pool dan tidak ada yang menulis ulang ke pool; hook tidak tahu nilai ini sama sekali. Karena dicek terhadap principal yang diukur (bukan jumlah yang diminta), sisi USDG yang membulat ke bawah tetap ditolak kalau di bawah batas.

`safetyController` di factory adalah `immutable` ke SafetyControllerV2 yang sudah ada (`0x5518…505d`), dibaca saja (`governance()`), sama seperti `CalendarRegistry.onlyGovernance`. Bila governance berpindah, factory ikut (ketergantungan bersama yang diakui di brief).

### 10.2 Siapa yang memanggil

Jalur governance yang sudah dipakai kalender dan admisi aset:

1. Operator menandatangani (ECDSA + PQ, peran `GOVERNANCE`, aksi `SAFETY_QUEUE_GOVERNANCE_CALL`) dan memanggil `SafetyControllerV2.queueGovernanceCall(factory, abi.encodeCall(queueMinSeed, (v)), deadline, ecdsa, pq)`.
2. Siapa saja memanggil `executeGovernanceCall(operationId)`; controller memanggil `factory.queueMinSeed(v)` (`msg.sender` = controller = `governance()`).
3. Setelah 2 hari, siapa saja memanggil `factory.applyMinSeed()` (tanpa tanda tangan).
4. Batal: langkah 1 dan 2 dengan `cancelMinSeed()`.

Biaya: satu leaf PQ peran `GOVERNANCE` per perubahan (dua kalau dibatalkan). Skrip operator baru (berkas baru, mengikuti pola `scripts/deploy/mainnet-calendar-hybrid-lib.mjs`), tidak mengubah skrip lama.

### 10.3 Aturan isolasi 1: yang disentuh dan yang tidak

- Kontrak baru tidak memanggil kontrak lama untuk fitur ini kecuali satu pembacaan `governance()`.
- Yang ditulis di kontrak lama saat operator memakai jalur ini: antrean dan status operasi di `SafetyControllerV2`, serta satu leaf dan nonce peran `GOVERNANCE` di `HybridAuth` dan `PQKeyRegistry`. Ini pemakaian normal governance, bukan perubahan parameter, peran, atau kepemilikan kontrak lama, tetapi secara harfiah itu panggilan tulis ke kontrak yang live. **Lead perlu mengakui ini sebagai pengecualian tertulis atas aturan 1** (hanya untuk mengatur kontrak baru lewat governance yang ada). Kalau lead tidak mau pengecualian ini, pilihannya: (a) seed minimum permanen 100 USDG (keputusan sebelumnya), atau (b) governance tersendiri untuk tumpukan baru (HybridAuth, PQKeyRegistry, SafetyControllerV2 baru dengan kunci baru): jauh lebih besar dan tidak disarankan untuk tahap ini.
- Pool yang ada dan hook lama tidak terlibat sama sekali.

### 10.4 Dampak ukuran dan gas (perkiraan, belum diukur)

- Ukuran: hanya di factory, sekitar +500 sampai +900 byte (3 fungsi, 4 event, modifier, struct). Perkiraan factory 15.000 sampai 19.000 byte tetap jauh di bawah 24.576. Hook: tidak berubah.
- Gas pembuatan pool: +1 SLOAD dingin untuk `minSeedUsdg` (sekitar 2.100) dan satu perbandingan; tidak terasa dibanding total pembuatan yang jutaan gas.
- Gas swap: nol, karena tidak ada yang dibaca hook.
- Gas governance: `queueMinSeed` sekitar 60.000 sampai 80.000 (satu slot pending tulis + satu pembacaan `governance()`); `applyMinSeed` sekitar 30.000; belum termasuk verifikasi hybrid di controller (mahal, ditanggung operator).

### 10.5 Tes tambahan tahap 2

Unit: rentang (batas pas dan di luar), hanya governance (pemanggil lain revert), jeda (sehari revert, dua hari lolos), kedaluwarsa, satu pending, batal, `applyMinSeed` oleh siapa saja. Pool yang dibuat sebelum dan sesudah perubahan: yang lama tidak berubah (state hook sama persis), yang baru memakai batas baru. Fork: jalur penuh lewat `SafetyControllerV2` mainnet yang sebenarnya (`queueGovernanceCall`, `executeGovernanceCall`) dengan penandatangan dipalsukan di fork saja, dan cek bahwa tidak ada penulisan lain ke kontrak lama selain yang disebut di 10.3.

### 10.6 Pertanyaan tambahan

11. **Pengecualian aturan 1 untuk jalur governance (10.3)**: setuju, atau seed minimum tetap permanen?
12. **Sisi non-stok harus USDG di v7.0?** Brief menyebut "sisi USDG". Modul lelang lama juga hanya mendukung USDG/stok. Rekomendasi: v7.0 hanya pasangan stok/USDG; pasangan lain (mis. dengan WETH) menyusul sebagai versi sendiri. Kalau tidak, aturan seed minimum perlu definisi untuk sisi non-USDG.
13. **Rentang 10 sampai 1.000 USDG** dan **jeda 2 hari** sebagai konstanta kekal di factory: konfirmasi angkanya (tidak bisa diubah sesudah deploy).

---

## 11. Rencana tahap 3: deploy dan verifikasi exact match

Hanya setelah tahap 2 lulus dan lead menyetujui. Urutan:

1. **Bekukan sumber.** Tag git pada commit rilis. Hash metadata ipfs bergantung pada isi setiap berkas sumber yang diimpor, termasuk komentar. Satu karakter yang berubah mengubah bytecode, dan untuk hook bersama mengubah alamat CREATE2 yang akan diajukan ke allowlist Uniswap. Jadi tidak ada edit sumber sesudah penambangan salt.
2. **Build rilis di CI Linux** (`forge build --profile v7 --force`), unggah artefak dan `build-<tag>.json` (hash bytecode, metadata, hash sumber). Deploy memakai artefak ini, bukan build lokal.
3. **Tambang salt** untuk hook bersama dari `keccak256(initcode)` artefak rilis (bit `0x2cc0`; sekitar 16.000 percobaan, murah). Alamat factory diprediksi dari nonce deployer. Hook dan factory saling mengikat alamat lewat argumen konstruktor, jadi urutan nonce dan argumen dibekukan di manifes sebelum broadcast.
4. **Deploy** (broadcast, alamat baru): oracle (membuat reader), evaluator, validator, registry lelang, modul lelang, hook bersama lewat CREATE2 deterministik, factory, router, lens. Hook lewat deployer deterministik standar, bukan lewat salinan `CreationCodeChunk` seperti hook lama, supaya bytecode on-chain sama dengan artefak (dan bisa exact match).
5. **Manifes tunggal** `deployments/v7/mainnet-4663.json` (berkas baru): nama, alamat, jenis (`direct`, `create2`, `created-by-contract`), jalur artefak, argumen konstruktor, hash sumber, tag rilis. Alamat kontrak buatan kontrak (reader, lelang) ditambahkan dari getter/event.
6. **Ajukan ke Sourcify v2** (`POST /v2/verify/metadata/4663/<address>` dengan metadata dan sumber persis, pola `scripts/einstein/verify-exact.mjs`), satu per alamat di manifes, lalu poll job.
7. **Gerbang**: skrip baru `scripts/v7/verify-v7-exact.mjs` membaca manifes, memeriksa `GET /v2/contract/4663/<address>` untuk setiap alamat, dan **keluar dengan kode gagal bila ada satu saja yang bukan `exact_match`** (termasuk `runtimeMatch` bukan exact). Workflow baru memanggilnya. Tahap 4 (allowlist) dan tahap 5 (pool pertama) tidak dimulai sebelum gerbang ini hijau.
8. **Lelang per pool.** Tiap pool yang dibuat membuat satu kontrak lelang baru, dan pembuatnya bisa siapa saja. Tiap instance perlu `exact_match` juga: skrip yang sama dijalankan terjadwal untuk setiap lelang yang tercatat di registry, dan mengabarkan bila ada yang belum. Catatan jujur: apakah Sourcify mencocokkan instance lelang dengan bytecode serupa yang sudah terverifikasi (immutable berbeda) harus dicoba di fork/mainnet kecil; kalau tidak, tiap instance diajukan satu per satu. Alternatif yang lebih bersih adalah lelang bersama dengan state per pool (versi berikutnya, di luar tahap 1).

### 11.1 Risiko yang bisa menggagalkan exact match dan pencegahnya

| Risiko | Pencegah |
| --- | --- |
| Akhir baris CRLF vs LF di mesin Windows (`core.autocrlf = true` di mesin ini; `.gitattributes` tidak mengatur `.sol`) | **Diuji, ternyata tidak mengubah bytecode.** solc mencatat hash teks yang sudah dinormalkan ke LF: dari 45 sumber hook, 14 berkas CRLF tetap cocok dengan hash metadata setelah normalisasi. Yang tetap harus benar adalah kiriman ke Sourcify: harus teks LF (skrip `packages/v7` mengirim teks ternormalkan dan menolak mengirim bila hash tidak cocok). Build rilis tetap dari CI Linux sebagai kebiasaan, bukan syarat bytecode |
| Path sumber di `lib/` dan impor relatif (`../lib/openzeppelin-uniswap-hooks/...`) | Hash dan kunci sumber dicatat metadata; submodule dipin ke commit yang sama; tes 11 memeriksa hash sebelum deploy |
| Remapping berbeda | `auto_detect_remappings = false`; daftar remapping sama persis dengan profil lens; impor di sumber baru memakai nama yang sama |
| Versi solc | `solc_version = "0.8.26"` terkunci; biner resmi (Sourcify memakai rilis resmi) |
| Optimizer, `via_ir`, `evm_version` | `runs = 1`, `via_ir`, `cancun` sama dengan produksi; satu profil untuk tes ukuran, build rilis, dan deploy |
| Opsi metadata (`bytecode_hash`, `cbor_metadata`, `use_literal_content`, `revert_strings`, `extra_output`) | dikunci di profil; tes membandingkan blok `settings` di metadata dengan nilai yang diharapkan |
| Library link | tidak ada library eksternal; tes 10 gagal bila `settings.libraries` tidak kosong |
| Sumber diedit setelah salt ditambang | pembekuan tag di langkah 1; skrip penambang dan deploy menolak bila `git describe` bukan tag rilis |
| Argumen konstruktor dan immutable | Sourcify mengganti rentang immutable saat mencocokkan runtime; yang dibandingkan adalah kode runtime, jadi konstruktor tidak menghalangi exact match. Argumen dicatat di manifes |
| Kontrak buatan CREATE2 atau `new` tanpa transaksi pembuatan langsung | exact match dinilai dari runtime; submit memakai alamat; alamat anak diambil dari getter/event |
| Ukuran melewati 24.576 byte setelah metadata | gerbang 24.000 byte diukur di profil v7 (6.3) |

### 11.1a Persiapan tahap 3: hasil (15 Des 2026, tanpa transaksi)

Rencana lengkap dengan daftar periksa: `docs/v7-deploy-plan.md`. Yang sudah ada dan yang sudah dijalankan:

| Bagian | Berkas | Status |
| --- | --- | --- |
| Skrip deploy | `contracts/script/v7/DeployV7.s.sol` (`plan()`, `rehearse()`, `run()`) | Latihan penuh di fork dijalankan (di bawah). `run()` menolak tanpa konfirmasi: tiga kasus dicoba di fork (tanpa `V7_BROADCAST`, `V7_REHEARSAL` kosong untuk `rehearse()`, frasa konfirmasi salah), semuanya revert dengan pesan yang benar. `run()` dengan konfirmasi dan `--broadcast` **belum pernah dijalankan** |
| Pembuatan pool resmi | `contracts/script/v7/CreateOfficialPool.s.sol` | dikompilasi; penolakan tanpa `V7_POOL_BROADCAST` dicoba di fork; pembuatan sungguhan belum |
| Verifikasi exact match | `packages/v7/scripts/verify-exact.mjs` | mode `--dry-run` dijalankan terhadap manifest latihan: mencetak 10 kontrak, jumlah sumber dan byte (teks LF), alamat tujuan POST, dan berhenti dengan "no code at …" karena kontrak latihan tidak ada di mainnet. Tidak ada yang dikirim ke Sourcify. Mode kirim dan mode `--auctions` belum diuji (butuh kontrak di mainnet) |
| Rencana dan daftar periksa | `docs/v7-deploy-plan.md` | ditulis |

Keputusan teknis saya (tanpa menunggu lead):
1. **Satu skrip untuk latihan dan deploy**, `_deployAll`, dipanggil oleh `plan()`, `rehearse()`, dan `run()`. Alasan: latihan membuktikan kode yang sama dengan yang akan dijalankan.
2. **Gerbang broadcast di dalam skrip**: chain id 4663, `V7_BROADCAST=yes`, frasa `I-CONFIRM-V7-MAINNET-DEPLOY-4663`, dan penolakan bila `deployments/v7/mainnet-4663.json` sudah ada. Skrip tidak bisa mendeteksi flag `--broadcast`, jadi `rehearse()` memakai deployer sementara tanpa kunci (tidak bisa mengirim walau `--broadcast` diberikan) dan `plan()` memakai alamat deployer tanpa kunci di lingkungan ini.
3. **Penolakan build non-v7**: skrip memeriksa bahwa creation code tiap kontrak berakhir dengan metadata ipfs 53 byte; build profil default (tanpa metadata) ditolak, karena tidak akan pernah exact match.
4. **Salt hook ditambang di dalam skrip** (atau dipasang lewat `V7_HOOK_SALT` dan diperiksa maskernya). Hasil latihan: salt `0x1957`.
5. **Evaluator tumpukan lama di tes fork** memakai evaluator live milik halt stack (`0x9DBF…5882`), karena `BellHookDeployerV3` mengunci hash kode build profil default dan metadata profil v7 mengubahnya; hash evaluator live dicek sama dengan konstanta itu.

Angka latihan di fork (tanpa broadcast, deployer sementara):

| Langkah | Gas | ETH pada 0,020052 gwei (harga sekarang) | ETH pada estimasi forge 0,040080 gwei |
| --- | --- | --- | --- |
| Seluruh deploy, estimasi forge per transaksi | 37.217.040 | 0,000746 | 0,001492 |
| Deploy, selisih `gasleft` di dalam eksekusi | 30.497.690 | | |
| `createAndSeed` NVDA/USDG, seed 101 USDG | 4.180.999 | 0,000084 | 0,000168 |
| Satu swap lewat `BellSharedRouter` | 455.149 | 0,000009 | 0,000018 |

Hasil fungsional latihan: 10 kontrak terpasang berurutan dengan alamat hook ber-bit `0x2cc0` (salt 6.487 percobaan), semua `_postconditions` lolos (hook dan factory saling menunjuk, registry dan modul terikat, fee 49 USDG ke `0x58Cd…a6fC`, seed minimum 100 USDG dengan rentang 10 sampai 1.000, governance `0x5518…505d`), pool NVDA/USDG dibuat lewat factory dengan seed 101 USDG, swap 0,5 USDG lewat router menghasilkan 2.486.257.878.929.222 NVDA mentah, Lens mendaftarkan pool dan quote Lens sesudahnya 2.482.844.147.385.522 (harga sudah bergeser oleh swap), fee 3.000 pips, batas masuk 5.050.000 mentah. Gas L2 saja; komponen data L1 tidak diukur.

Belum diuji di tahap 3: `run()` terhadap rantai sungguhan; `plan()` dengan alamat deployer asli; pengiriman ke Sourcify; `CreateOfficialPool` sampai selesai; perilaku Sourcify untuk kunci sumber (uji satu transaksi).

### 11.2 Pertanyaan tambahan untuk lead

14. **Wadah build.** Rekomendasi: `[profile.v7]` (satu tabel baru, profil default tidak diubah) sekarang, lalu pindah ke root terpisah bila uji Sourcify untuk kunci `..` lolos (bagian 6.4). Setuju satu transaksi uji kecil di mainnet untuk itu?
15. **"Semua kontrak" mencakup lelang per pool yang dibuat orang lain?** Rekomendasi: ya, dengan pemantau terjadwal (langkah 8); lelang bersama dengan state per pool menyusul sebagai penyederhanaan.

---

## 12. ABI dan event untuk konsumen off-chain (Phase 7)

Tujuan: situs, halaman Integrate/Depth, laporan volume, adapter DefiLlama, keeper, dan workflow harian cukup menambah alamat baru dan satu argumen `poolId`, tanpa memahami ulang bentuk data. Dibaca dari `scripts/integrations/*`, `workers/keeper-b`, `apps/web/lib`, dan `scripts/revenue/verify-revenue.mjs`.

### 12.1 Yang tetap sama dengan v1

| Item | Bentuk | Catatan |
| --- | --- | --- |
| `PoolCreated(address indexed hook, bytes32 indexed poolId, bytes32 configHash, address indexed creator, address recipient)` | signature dan topic0 sama (`0xf77c85c0…8548`) | dipancarkan `BellSharedFactory`; `hook` sama untuk semua pool, `poolId` yang membedakan. `discover-pools` dan `list-new-pools` cukup menambah alamat factory |
| `ServiceFeePaid(address indexed creator, address indexed token, uint128 amount, address recipient)` | sama (`0x3622e6c5…1afc`) | adapter fees DefiLlama dan `verify-revenue.mjs` menambah alamat factory baru; jumlah 49 USDG, penerima `0x58Cd…a6fC` sama |
| `PoolActivated`, `PoolStaged`, `SeedCaptured`, `ModeCheckpoint`, `ClosureStarted`, `ClosureEnded` | sama, semuanya sudah membawa `poolId` indexed pertama | `SeedCaptured` dan `ModeCheckpoint` dari hook; `PoolActivated`/`PoolStaged` dari factory. `BudgetConsumed` dideklarasikan di `IBellEvents` tetapi tidak dipancarkan kode yang saya baca di v1 maupun diusulkan di v7 |
| `SwapExecuted(payer, recipient, poolId, zeroForOne, exactInput, amountIn, amountOut, nonce)` | sama | dipancarkan `BellSharedRouter` |
| Event PoolManager `Initialize`, `Swap`, `ModifyLiquidity` | ABI v4-core; `Swap(bytes32 indexed id, …)` membawa `poolId` | berasal dari PoolManager resmi `0x8366…0951`, bukan `0x8b26…7B56`. Tes tahap 2 membandingkan topic0 dari ABI di `contracts/lib/v4-core` dengan log nyata di fork |
| Tipe `PolicyView`, `PoolState`, `Buckets`, `PoolConfig` (21 field), `CalendarLeaf`, `HealthView`, enum `Mode/Lifecycle/PoolClass` | tidak berubah (`ProtocolTypes.sol` diimpor apa adanya) | codec `packages/protocol` tetap benar |
| Error `IBellErrors` | sama, ditambah `AuctionActive` (sudah ada di V2) dan `HookPaused` (saklar hook) | |
| `nonces(address)` di router dan factory; `serviceFee()`, `serviceToken()`, `serviceRecipient()`, `positionManager()`, `permit2()` di factory | sama | |
| Hook bits `0x2cc0`, tanpa callback remove-liquidity | sama | |

### 12.2 Yang berubah

Hook (`BellSharedHook`): semua view menerima `poolId` sebagai argumen pertama.

| v1 (tanpa argumen) | v7 | Untuk siapa |
| --- | --- | --- |
| `getPolicy()` | `getPolicy(bytes32 poolId)` | situs, keeper, depth |
| `state()`, `buckets()`, `episodeGross(nonce)` | `state(poolId)`, `buckets(poolId)`, `episodeGross(poolId, nonce)` | keeper, bukti |
| `refreshState()` | `refreshState(poolId)` | keeper (permissionless) |
| `activateStagedPool()` | `activateStagedPool(poolId)` | keeper |
| `poolKey()`, `configHash()`, `poolId()` | `poolKey(poolId)`, `configHash(poolId)`; `poolId()` dihapus (hook melayani banyak pool) | router, situs |
| `config()` (21 field) | `poolCfg(poolId)` mengembalikan `PoolCfg` ringkas (4 slot); `BellSharedLens.config(poolId)` mengembalikan `PoolConfig` 21 field bentuk lama (cap dihitung dari principal, `treasuryAdapter`, `referenceAdapter*`, `referenceMode` nol, `liquidityMode` 0, `policyId` konstan) | skrip yang membaca `config()` hanya mengganti alamat dan nama fungsi |
| `seedPrincipal()`, `seedCaptured()`, `seedPositionId()` | versi `(poolId)` | modul lelang, bukti |
| (baru) `isRegistered(poolId)`, `pauseTarget(poolId)` | | Lens, operator guardian |
| `prepareOracleUpdates(...)` | dihapus (3.9) | |

Alasan `config()` dipindah ke Lens: pembuat struct 21 field memakan sekitar 1 KB runtime hook yang sudah mepet batas (6.1). Lens tidak punya batas itu.

Factory (`BellSharedFactory`): `createAndSeed(CreateRequestV7)` tanpa `PoolConfig` dan `salt` (`token0`, `token1`, `asset0`, `asset1` langsung di request); `predict(request)` mengembalikan `(poolId, requestHash)` karena hook tetap; getter baru `hook()`, `minSeedUsdg()`, `pendingMinSeed()`. `hookDeployer()` dan `profileHash()` dihapus. Dekode `createAndSeed` di `list-new-pools.mjs` (yang memulihkan `salt`) tidak diperlukan lagi: cukup `poolId` dari event.

Router (`BellSharedRouter`): `SwapRequestV7` = `SwapRequest` ditambah `bytes32 poolId`, tanpa `oracleUpdates` (hook menolak `hookData` non-kosong). `poolManager` immutable ke PoolManager resmi. Halaman swap berhenti memanggil `/ant-update` untuk pool v7 (bagian 9.5).

Lens (`BellSharedLens`): `hookForPool(poolId)` tetap (selalu hook bersama); `register(poolId)` permissionless, memeriksa `hook.isRegistered(poolId)` dan pembuatnya factory v7 (menggantikan pemulihan `salt` + `predict` yang sekarang); `listPools()`, `getPoolInfo(poolId)`, `getSwapStatus`, `quoteExactIn(poolId, …)` sama bentuknya. Tambah `config(poolId)` (di atas) dan `liquidity(poolId)`, `slot0(poolId)` berbasis `StateLibrary` pada PoolManager resmi.

### 12.3 Dua hal untuk Phase 7 yang tidak otomatis ikut

1. **TVL tidak bisa dibaca dari saldo PoolManager.** Di PoolManager milik BELL, saldo token PoolManager sama dengan TVL BELL. PoolManager resmi memegang token semua pool Uniswap, jadi `balanceOf(PoolManager)` salah. Adapter TVL harus menghitung per `poolId`: jumlah bersih `ModifyLiquidity` (delta) ditambah arus bersih `Swap` per `poolId` sejak `Initialize` (event, dapat diputar ulang), atau cadangan virtual dari `liquidity` dan `slot0` untuk perkiraan. Rekomendasi: arus bersih dari event sebagai angka resmi, cadangan virtual hanya sebagai pemeriksaan silang; Lens menyediakan `liquidity(poolId)` dan `slot0(poolId)` untuk itu.
2. **StateView.** `depth-snapshot.mjs` memakai StateView milik PoolManager BELL (`0x840d…d463`). Untuk PoolManager resmi perlu StateView resmi (belum saya cari alamatnya di chain) atau `BellSharedLens` yang membaca lewat `StateLibrary`. Rekomendasi: lewat Lens supaya tidak bergantung pada kontrak pihak ketiga.

Daftar pool untuk konsumen: event `PoolCreated` dari factory v7 (filter `hook`/factory), atau `Initialize` PoolManager dengan `hooks == hook bersama`, atau `Lens.listPools()` setelah `register`. Ketiganya memberi `poolId` yang sama; kunci tunggal untuk adapter volume dan TVL.

### 12.4 Pemetaan konsumen Phase 7

| Konsumen | Memanggil | Perubahan |
| --- | --- | --- |
| Halaman swap | Lens `quoteExactIn`, `getSwapStatus`; hook `getPolicy(poolId)`, `poolKey(poolId)`, `configHash(poolId)`; `BellSharedRouter.swap` | argumen `poolId`, alamat baru, tanpa `oracleUpdates` |
| Integrate/Depth, `depth-snapshot` | Lens `getPoolInfo`, `listPools`, StateView/`liquidity`, `slot0` | PoolManager dan sumber state baru (12.3) |
| `volume-report` | PoolManager `Swap` per `poolId` | alamat PoolManager baru, daftar pool dari `PoolCreated` |
| DefiLlama TVL | event `Initialize`/`ModifyLiquidity`/`Swap` | perhitungan per pool (12.3) |
| DefiLlama fees | `ServiceFeePaid` factory; fee swap dari `Swap.fee` × volume | tambah alamat factory baru |
| Keeper (`refreshState`, halt, kalender) | hook `refreshState(poolId)`, `getPolicy(poolId)`, `state(poolId)`; HaltRegistry dan kalender lama baca saja | argumen `poolId`; daftar pool dari Lens |
| Workflow harian (`depth-daily`, `list-new-pools`) | Lens `register(poolId)`, `PoolCreated` | tanpa pemulihan `salt` |
| Pengajuan Uniswap/1inch/0x | alamat hook bersama tunggal | satu alamat; mask `0x2cc0`; `hookData` kosong terbukti rehearsal C4 |

---

## 13. Hasil tahap 2 (dikerjakan 15 Des 2026, belum di-commit)

Kode: `contracts/src/v7/`. Tes: `contracts/test/shared/`. Skrip: `packages/v7/`. Workflow baru: `.github/workflows/v7-shared-hook.yml`.

Edit ke berkas yang sudah ada (semua dicek dengan `git diff --numstat`, tidak ada baris dihapus atau diubah):
- `contracts/foundry.toml`: `32 0`, tabel `[profile.v7]`, `.fuzz`, `.invariant` di akhir. (Catatan koreksi: sempat ada perubahan tak sengaja pada `script` di `[profile.perps]` akibat `sed` yang saya jalankan pada seluruh berkas; sudah dikembalikan sesi utama dan diverifikasi.)
- `package.json` akar: `3 0`, tiga skrip di atas `release:dry-run`: `v7:build`, `v7:check`, `v7:verify-exact` (masing-masing `pnpm --filter @bell/v7 run …`).
- `.gitignore`: `3 0` (satu baris kosong, `contracts/out-v7/`, `contracts/cache-v7/`).

### 13.1 Terukur vs perkiraan spek

| Hal | Perkiraan spek | Terukur |
| --- | --- | --- |
| Runtime hook (dengan metadata) | 23.000 sampai 24.500 byte | **20.204** byte |
| Runtime lain (dengan metadata) | factory 15.000 sampai 19.000 | factory 14.153, modul lelang 17.100, lelang 13.667, router 5.923, validator 1.849, registry 859, oracle V3 19.616, reader 9.344, evaluator 14.071, **Lens 23.439** (lama: 22.735 di profil default) |
| Gas swap dingin (skenario sama, PoolManager lokal) | -240.000 sampai -290.000 | hook per-pool 766.647, hook bersama 434.003: **-332.644 (-43%)** |
| Gas swap hangat | | 526.659 vs 240.215: **-286.444 (-54%)** |
| Bytecode deploy = build profil v7 | | identik byte-per-byte di luar slot immutable, 10 kontrak termasuk lelang per pool dan reader buatan oracle |

Pengukuran gas: oracle dan evaluator yang sama, PoolManager yang sama, seed yang setara, swap 1 USDG, alamat didinginkan dengan `vm.cool`.

### 13.2 Tes yang sudah dijalankan

| Cakupan | Berkas | Isi |
| --- | --- | --- |
| Unit hook | `BellSharedHook.t.sol` | 22 tes registrasi, validator, gerbang initialize, seed, cap turunan, swap, batas per transaksi, `hookData`, pause per pool dan hook, halt dan pemulihan, penahanan lelang; ditambah 2 tes penahanan lelang per pool |
| Governance seed minimum | `BellSharedFactory.t.sol` | 6 tes: batas rentang, hanya governance, jeda 2 hari, kedaluwarsa, satu antrean |
| Invarian isolasi | `BellSharedIsolation.t.sol` | 3 invarian × 64 run × 3.200 panggilan; 2 tes bahwa pemeriksanya bekerja |
| Fuzz | `BellSharedFuzz.t.sol` | 512 run batas cap turunan (tepat di batas lolos, satu unit di atasnya ditolak, untuk ukuran seed acak); 512 run konfigurasi pool acak (hook menerima persis yang sah, menolak sisanya, tidak meninggalkan pool setengah jadi, pendaftaran ulang tidak mengubah pool pertama); 1 tes yang menghitung bahwa persis 4 dari 15 pasangan menu diterima |
| Diferensial | `BellSharedDifferential.t.sol` | 3 skenario terhadap `BellHook`, lihat 3.8a |
| Gas | `BellSharedGas.t.sol` | perbandingan 13.1 |
| Lens | `BellSharedLens.t.sol` | 5 tes: daftar pool, bentuk `PoolConfig` v1, hasil quote sama dengan hasil swap nyata, alasan penolakan (pause pool, tahan lelang, pause hook, pool tak dikenal), view policy/slot0/likuiditas |
| Siklus lelang | `BellSharedAuctionCycle.t.sol` | lelang pembukaan penuh dengan registry, modul, dan lelang v7 yang asli: arm, jendela order (swap dan tambah likuiditas ditahan, keluar bebas), order beli dan jual, kunci saat buka, pool pulih, settle di harga bersih, klaim kedua pihak, saldo lelang kembali nol, pool bisa swap lagi; ditambah modul hanya bisa dipanggil factory yang terikat |
| Fork PoolManager resmi | `fork/BellSharedFork.t.sol` | F1 sampai F8 (pembuatan di PoolManager dan PositionManager resmi, router bersama dan router polos dengan `hookData` kosong, keluar lewat PositionManager saat pause hook disimulasikan, seed minimum, satu pool per pasangan, initialize langsung ditolak, pause satu pool, siklus ANT penuh tanpa report, lelang terpasang dan menahan swap); E1 bytecode deploy = build v7, E2 setelan metadata profil v7 |
| Baca HaltRegistry asli | `fork/…RealHalt` (`R1`) | oracle baru menunjuk ke HaltRegistry `0xc7cD…6A1B` yang live: registry menjawab `haltedUntil(ANT)` dengan satu kata, ANT tidak sedang halt, pool ANT baru bisa swap; jawaban halt (respons pembacaan yang sama, ditiru) membuat pool tertutup. Tidak ada penulisan ke registry |

### 13.2a Diferensial dan siklus lelang di fork (15 Des 2026)

Dipasang di PoolManager dan PositionManager resmi pada fork mainnet: tumpukan lama (`BellPoolFactoryV3` + `BellHookDeployerV3` + `BellHookV3` + `BellAuctionRegistry`/`Module`, pola `CanonicalPoolManagerRehearsal`) dan tumpukan v7 berdampingan, dengan kalender, registry aset, dan SafetyController yang asli.

| Tes | Hasil | Isi |
| --- | --- | --- |
| `test_D1_sameSwapsSameFeesSameBudgetsAsTheExistingStackOnTheFork` | lulus | Pool NVDA/USDG di tiap tumpukan dengan seed 101 USDG dan principal terukur yang sama (dicek sama), batas pool lama diisi dengan batas turunan hook bersama. Dibandingkan setelah pembuatan, setelah 400 detik, dan setelah tiap swap: hasil swap (masuk dan keluar), selector revert hook, seluruh `PolicyView` (mode, fase, flag, alasan, fee, batas efektif, sisa jendela dan penutupan, validUntil, nonce), `PoolState`, dan `Buckets`. 5 swap dibandingkan (3 terisi, 2 ditolak: tepat di batas per transaksi terisi, satu unit di atasnya ditolak) plus 1 swap arah sebaliknya, lalu pause pada masing-masing hook (pembacaan `pauseState` SafetyController ditiru, karena pause butuh guardian). Tidak ada perbedaan |
| `test_A1_theRealCalendarArmsTheAuctionOnlyAtAClosedToOpenBoundary` | lulus | Pada saat dijalankan fase NVDA nyata adalah PRE (1) dan berikutnya REGULAR (2), jadi `armNext()` mengembalikan false dan lelang tetap IDLE tanpa penahanan, sesuai aturan. Bila dijalankan saat kalender nyata CLOSED menuju PRE atau OVERNIGHT, tes ini menuntut `armNext()` benar |
| `test_A2_fullAuctionCycleOnTheForkWithAMockedCalendar` | lulus | Siklus penuh di PoolManager dan PositionManager resmi dengan factory, modul, registry, dan lelang v7 yang asli: arm, jendela order (swap ditahan), order beli dan jual, kunci saat buka, pemulihan pool, settle, klaim kedua pihak, saldo lelang nol, penahanan dilepas. **Jawaban kalender di-mock** |

## 14. Pembaruan v7.1 (16 Des 2026): Dynamic Depth-Scaled Caps

Keputusan lead sebelum pembuatan pool pertama dan sebelum pengajuan allowlist Uniswap: tumpukan v7.0 (`0xf53e…6cc0`, 0 pool, diarsipkan ke `deployments/v7/mainnet-4663-v7.0-superseded.json`) diganti oleh **v7.1** agar pool dapat dimulai dari seed kecil (`21 USDG`) lalu ditambah likuiditas secara bertahap sambil `maxIn` ikut naik otomatis sesuai depth aktif.

### 14.1 Mekanisme (`DepthState` per `poolId`, 2 slot di dalam `struct Pool`)
- `struct DepthState`: `uint128 settledLiquidity`, `uint128 candidateLiquidity`, `uint64 epochStart`, `uint64 lastSampleAt`, `uint64 lastAddBlock`, `uint8 samples`. Tetap di dalam mapping tunggal `_pools[poolId]` (jumlah variabel storage `BellSharedHook` tetap **1**).
- `POLICY_ID` dinaikkan ke `keccak256("bell-shared-v7.1")` agar `configHash` membedakan v7.1 dari v7.0.
- **Anti flash-LP & anti griefing (tanpa admin):**
  1. `_afterAddLiquidity` hanya mencatat `lastAddBlock = block.number` dan menurunkan `settled/candidate` bila `L_live` lebih kecil; tidak pernah memulai atau menaikkan kandidat di blok yang sama.
  2. Fungsi permissionless `syncDepth(poolId)` (serta `refreshState(poolId)` dan `_beforeSwap`) mengamati `L_live = StateLibrary.getLiquidity(...)`:
     - Bila `L_live < settledLiquidity` atau `L_live < candidateLiquidity`, keduanya langsung turun.
     - Bila `block.number > lastAddBlock` dan belum ada kenaikan yang matang (`candidateLiquidity <= settledLiquidity`) dan `L_live > settledLiquidity`, jendela 24 jam dimulai (`epochStart = now`, `candidateLiquidity = L_live`, `samples = 1`).
     - Selama kenaikan sedang matang, penambahan likuiditas oleh siapa pun tidak mereset `epochStart` (anti-griefing). Setiap jarak `>= 4 jam`, `samples` bertambah. Setelah `>= 24 jam` dan `samples >= 4`, `settledLiquidity` naik ke `candidateLiquidity` dan memancarkan `DepthSettled(poolId, settledLiquidity)`.
- **Rumus cap & penurunan instan saat withdraw:**
  - `L_eff = min(L_live, settledLiquidity)`.
  - Cadangan virtual di harga spot: `eq0 = mulDiv(L_eff, Q96, sqrtP) / 20`, `eq1 = mulDiv(L_eff, sqrtP, Q96) / 20`.
  - `principal[i] = max(seed.principal[i], eq[i])` (dibatasi `type(uint128).max / 100` anti overflow).
  - Akibatnya `tradeCap (10%) = max(10% seed, depth gerak harga 1%)`, `windowCap (40%) = 4×`, `closureCap (5%) = 0.5×`. Saat pembuatan pool (`settledLiquidity == 0`), perilaku 100% identik dengan v7.0. Saat LP menarik likuiditas, `L_eff` langsung turun di swap/quote berikutnya tanpa menambah callback remove-liquidity (`0x2cc0` utuh).
- **Konsumen (`BellSharedLens`):** langsung memantulkan cap dinamis tanpa perubahan kode karena membaca `hook.derivedCaps(poolId)` dan `hook.getPolicy(poolId)`.
- **Bukti tes:** `BellSharedDynamicCap.t.sol` (6 tes) + `BellSharedIsolation.t.sol` (`POOL_SLOTS = 21`, aksi `syncDepth` dalam invarian 64×3.200 panggilan).dingkan di fork karena halt asli butuh tanda tangan hybrid; dibandingkan di tes lokal.

### 13.3 Hal yang berbeda dari spek atau perlu diketahui

1. **Seed minimum dicek terhadap principal terukur**, bukan jumlah yang diminta; pembulatan likuiditas bisa membuat permintaan tepat di minimum terukur sedikit di bawahnya dan ditolak. Pembuat harus menyediakan sedikit di atas minimum (tes memakai 21 untuk minimum 20, dan 101 setelah minimum dinaikkan ke 100). Angka latihan dan hasil yang menyebut seed 101 USDG di 11.1a dan 13.2a berasal dari run 15 Des, sebelum keputusan 16 Des.
2. **`BellRouter` lama tidak bisa dipakai** pada hook bersama: ia selalu mengirim `hookData` berisi `(payer, requestHash, oracleUpdates)`. `BellSharedRouter` mengirim `hookData` kosong. Frontend dan keeper yang masih memakai router lama untuk pool v7 akan gagal.
3. **Pemulihan** setelah penutupan terencana atau halt butuh beberapa checkpoint `refreshState` berjarak 60 detik, tanpa report; sama dengan `ModePolicy` yang lama (diferensial 3.8a). Keeper memanggilnya berulang sampai ACTIVE.
4. **Lens**: `BellSharedLens.hook` adalah variabel storage yang diisi sekali di konstruktor, bukan `immutable`. Bentuk `immutable` membuat solc 0.8.26 via-IR gagal dengan "Internal compiler error: Assembly exception for bytecode" (dibisect: kegagalan hilang bila hook disimpan di storage; tidak ada hubungannya dengan isi logika). Tidak ada setter; efek ke exact match tidak ada. Runtime Lens 23.439 byte, di bawah gerbang 24.000 tetapi hanya 561 byte; jangan menambah fungsi tanpa mengukur lagi.
5. **Yang dipalsukan di tes** (read-only data, tidak mengubah apa pun di chain): di F7 jawaban interval kalender ANT dan registry halt (karena halt asli butuh tanda tangan hybrid); di tes siklus lelang kalender dan token mock; penahanan lelang di F8 memakai `blocksSwaps()` yang ditiru pada lelang asli. Siklus lelang penuh dan diferensial dijalankan di PoolManager v4 lokal dan, dengan batasan yang dijelaskan di 13.2a, di fork.
6. **Belum dikerjakan**: uji satu transaksi Sourcify dan transaksi tahap 3 apa pun (butuh persetujuan lead pada saat itu). Diferensial dan siklus lelang di fork: lihat 13.2a.
