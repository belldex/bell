# BELL v7.1: rencana deploy mainnet (tahap 3 — Dynamic Depth-Scaled Caps)

16 Des 2026. **Pembaruan v7.1:** Deploy v7.0 (`0xf53e…6cc0`, 0 pool dibuat, 0 pengajuan allowlist) diarsipkan ke `deployments/v7/mainnet-4663-v7.0-superseded.json`. Atas keputusan lead, v7.1 menambahkan **dynamic depth-scaled caps** (24 jam / >=4 sampel berjarak >=4 jam, kebal flash-LP, turun instan saat withdraw) sehingga pool bisa mulai dari seed kecil (`21 USDG`) lalu ditambah likuiditas bertahap sementara `maxIn` naik otomatis mengikuti depth 1%. Spek: `docs/v7-shared-hook-spec.md` (bagian 14). Aturan isolasi tetap: semua alamat baru, tidak ada tulisan ke kontrak yang ada.

## 0. Apa yang sudah ada

| Bagian | Berkas | Sudah dijalankan |
| --- | --- | --- |
| Skrip deploy (plan, rehearse, run) | `contracts/script/v7/DeployV7.s.sol` | `rehearse()` dan penolakan `run()` tanpa konfirmasi, di fork. `run()` dengan konfirmasi **belum**. `plan()` belum dengan alamat deployer asli (belum diberikan) |
| Skrip pool resmi | `contracts/script/v7/CreateOfficialPool.s.sol` | hanya dikompilasi; belum dijalankan |
| Build rilis dan cek | `packages/v7/scripts/build.mjs`, `check-sources.mjs` | dijalankan terhadap artefak lokal |
| Verifikasi exact match Sourcify | `packages/v7/scripts/verify-exact.mjs` | hanya `--dry-run` terhadap manifest latihan. Pengiriman ke Sourcify **belum** |
| CI | `.github/workflows/v7-shared-hook.yml` | belum dijalankan di GitHub |

## 1. Angka dari latihan di fork (tanpa broadcast)

`forge script … --sig "rehearse()"` pada fork mainnet, deployer sementara tanpa kunci. Seluruh tumpukan dipasang dari nol lewat skrip yang sama dengan `run()`.

| Langkah | Gas | ETH pada harga gas sekarang (0,020052 gwei) | ETH pada estimasi forge (0,040080 gwei, kira-kira dua kali harga sekarang) |
| --- | --- | --- | --- |
| Seluruh deploy (10 kontrak, estimasi forge per transaksi, termasuk calldata) | 37.217.040 | **0,000746** | 0,001492 |
| Deploy, selisih `gasleft` di dalam eksekusi (tanpa calldata dan biaya transaksi) | 30.497.690 | | |
| `createAndSeed` NVDA/USDG, seed 101 USDG | 4.180.999 | 0,000084 | 0,000168 |
| Satu swap lewat `BellSharedRouter` | 455.149 | 0,000009 | 0,000018 |

Catatan: ini biaya gas L2 pada harga yang terbaca hari ini dan belum termasuk komponen data ke L1 bila ada. Sebagai pembanding, catatan ANT di repo (`docs/einstein-ant-launch.md`) menghitung 423.000 gas per report dan 0,0007 ETH per jam untuk 80 report, yang setara dengan harga gas kira-kira 0,02 gwei; jadi komponen L1 tidak tampak dominan, tetapi angkanya perkiraan. Siapkan minimal 0,01 ETH di dompet deployer sebagai penyangga.

Hasil latihan lain: salt hook 0x1957 (6.487 percobaan, mining instan), alamat hook akhirnya `…12cc0` (bit 0x2cc0), 10 kontrak, 1 pool terdaftar di Lens, swap 0,5 USDG menghasilkan 0,002486 NVDA, quote Lens untuk jumlah yang sama sesudah swap itu 0,002483 NVDA (sedikit lebih kecil karena harga pool sudah bergeser oleh swap pertama), fee 3.000 pips (fee fase PRE/POST pada saat latihan), batas masuk 5,05 USDG. Alamat di latihan memakai deployer sementara; **alamat nyata akan berbeda** (bergantung pada alamat dan nonce deployer).

## 2. Daftar periksa sebelum deploy (IZIN untuk langkah yang mengirim)

### 2.1 Build dan sumber
- [ ] Sumber v7 dibekukan dengan tag git (mis. `v7.0.0-rc1`). Satu karakter yang berubah mengubah metadata hash, bytecode, dan alamat hook (yang akan diajukan ke allowlist Uniswap).
- [ ] Build rilis di CI Linux dari tag itu: `pnpm v7:build` lalu `node packages/v7/scripts/check-sources.mjs --strict --freeze` (menulis `deployments/v7/frozen-sources.json`). Deploy dari artefak CI itu atau dari build lokal yang hash bytecodenya sama dengan `deployments/v7/build.json`.
- [ ] `node packages/v7/scripts/build.mjs --no-build` lolos: ukuran semua kontrak di bawah 24.000 byte dengan metadata, 53 byte metadata ada, tidak ada library yang perlu di-link, setelan profil v7.
- [ ] Suite penuh lulus di CI: `forge test --root contracts --match-path "test/shared/*.t.sol"` dengan `FOUNDRY_PROFILE=v7` (unit, isolasi, fuzz, diferensial, lelang, Lens) dan suite fork.

### 2.2 Dompet deployer
- [ ] Alamat deployer ditetapkan lead (`V7_DEPLOYER`). Nonce deployer diperiksa tepat sebelum `plan()` karena alamat factory dan hook diturunkan dari nonce; jangan kirim transaksi lain dari dompet itu di antara `plan()` dan `run()`.
- [ ] Saldo ETH ≥ 0,01 (perkiraan pemakaian 0,00075 sampai 0,0015 ETH).
- [ ] Kunci hanya dipakai lewat `--account`/`--private-key` forge pada saat `run()`; tidak pernah ditulis ke berkas atau log.

### 2.3 Konstanta dan alamat (dikunci di kode, diperiksa ulang oleh `_postconditions` saat deploy)
| Item | Nilai |
| --- | --- |
| PoolManager (Uniswap) | `0x8366a39CC670B4001A1121B8F6A443A643e40951` |
| PositionManager (Uniswap) | `0x58daec3116aae6D93017bAAea7749052E8a04fA7` |
| AssetRegistry / CalendarRegistry / SessionRegistry / SafetyControllerV2 (baca saja) | `0xb02c…9b18` / `0x7781…9003` / `0xC8E4…8Ae8` / `0x5518…505d` |
| HaltRegistry (baca saja) | `0xc7cD9dd031989536EfFB999BcA4cCc92e03F6A1B` |
| USDG | `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168` |
| Penerima fee layanan | `0x58Cd82a008cB9a6c0c605991b40a09BD6aa1a6fC` |
| Fee layanan | 49 USDG (49.000.000 mentah), kekal |
| Seed minimum awal | **20 USDG** (keputusan lead 16 Des: tetap 20 USDG, tidak perlu dinaikkan lagi kecuali nanti diperlukan lewat 6.1); rentang kekal 10 sampai 1.000 USDG; jeda 2 hari; kedaluwarsa 7 hari; hanya lewat governance `0x5518…505d` |
| Parameter lelang | lead 600 s, settle 900 s, 512 siklus, 25 order, pembagi order minimum 100 |
| Bit alamat hook | `0x2cc0` (tanpa callback remove-liquidity) |

- [ ] Governance di `0x5518…505d`: `governanceDelaySeconds` bernilai 0 (jeda 2 hari seed minimum dibangun di factory, bukan dari controller). Pengecualian aturan isolasi 1 untuk jalur governance seed minimum sudah disetujui lead (keputusan 11).
- [ ] Descriptor USDG di AssetRegistry: bukan stok, `capabilityMask` 0, kelima adapter nol (dicek on-chain 15 Des; dicek ulang sebelum deploy).

## 3. Urutan deploy (IZIN)

Urutan transaksi dari deployer (nonce n0 sampai n0+8), semuanya satu skrip `DeployV7.run()`:

1. `BellPolicyOracleV3(HaltRegistry)` (membuat `BellPolicyDependencyReader`)
2. `BellModeEvaluator`
3. `BellSharedValidator(AssetRegistry, SafetyController)`
4. `BellSharedAuctionRegistry(factory yang diprediksi)`
5. `BellSharedAuctionModule(factory yang diprediksi, registry, USDG, 600, 900, 512, 25, 100)`
6. `BellSharedHook` lewat CREATE2 deterministik `0x4e59…956C`, salt hasil mining (alamat bit 0x2cc0)
7. `BellSharedFactory` (konstruktornya mengikat modul ke registry)
8. `BellSharedRouter(PoolManager, WETH)`
9. `BellSharedLens(hook)`

Perintah (PowerShell; lead yang menjalankan setelah mengizinkan). Tahap simulasi:

```powershell
$env:FOUNDRY_PROFILE = "v7"
$env:V7_DEPLOYER = "<alamat deployer>"
C:\Users\sifaq\.foundry\bin\forge.exe script script/v7/DeployV7.s.sol --root contracts --sig "plan()" --fork-url $env:RH_MAINNET_RPC_PRIMARY
```

`plan()` hanya mensimulasikan dan mencetak alamat, salt, dan estimasi gas; jangan tambahkan `--broadcast`. Setelah izin, deploy sungguhan:

```powershell
$env:V7_BROADCAST = "yes"
$env:V7_CONFIRM = "I-CONFIRM-V7-MAINNET-DEPLOY-4663"
C:\Users\sifaq\.foundry\bin\forge.exe script script/v7/DeployV7.s.sol --root contracts --sig "run()" --rpc-url $env:RH_MAINNET_RPC_PRIMARY --account <nama keystore> --broadcast
```

`run()` menolak bila chain bukan 4663, `V7_BROADCAST` bukan `yes`, frasa konfirmasi salah, atau `deployments/v7/mainnet-4663.json` sudah ada. Ia juga menolak build yang bukan profil v7 (tidak ada metadata ipfs). Penolakan tanpa konfirmasi sudah dicoba di fork (tiga kasus, semua revert dengan pesan yang benar). Skrip menulis `deployments/v7/mainnet-4663.json` setelah sukses. Bila satu transaksi gagal di tengah: hentikan; hook, factory, dan registry yang sudah ter-deploy tidak bisa ditambal (tidak ada setter); deploy ulang dari nonce baru dengan alamat baru, dan catat yang gagal.

## 4. Daftar periksa sesudah deploy

- [ ] `deployments/v7/mainnet-4663.json` ada dan 10 alamatnya punya kode.
- [ ] Alamat hook berakhir dengan bit `0x2cc0` (`address & 0x3fff == 0x2cc0`) dan `getHookPermissions()` tanpa remove.
- [ ] `hook.factory() == factory`, `factory.hook() == hook`, `registry.auctionFactoryModule() == module`, `factory.serviceFee() == 49e6`, `factory.minSeedUsdg() == 20e6` (opsional diubah lewat langkah 6.1 bila suatu saat diperlukan), `serviceRecipient == 0x58Cd…a6fC`, `hook.auctionRegistry() == registry` (semua sudah diperiksa `_postconditions` saat deploy; ulangi lewat `cast call`).
- [ ] Runtime tiap kontrak sama dengan build di luar slot immutable: `node packages/v7/scripts/verify-exact.mjs --dry-run` (mode ini membaca chain dan membandingkan kode; tidak menghubungi Sourcify).
- [ ] Tidak ada penulisan ke kontrak lama: transaksi deploy hanya membuat kontrak baru (periksa daftar transaksi deployer).
- [ ] Hook tidak memegang token; factory tidak memegang token.

## 5. Verifikasi Sourcify (IZIN)

Urutan: dry-run → **uji satu transaksi** (butir 14, izin terpisah dari lead) → `verify-exact`.

```powershell
node packages/v7/scripts/verify-exact.mjs --dry-run                 # apa yang akan dikirim; tidak menghubungi Sourcify
node packages/v7/scripts/verify-exact.mjs                           # mengirim dan membaca balik; keluar 1 bila ada yang bukan exact_match
node packages/v7/scripts/verify-exact.mjs --auctions                # menambah lelang per pool dari event factory
```

Skrip menolak mengirim apa pun ke Sourcify bila ada alamat tanpa kode atau kode yang berbeda dari build, dan mengirim teks sumber yang sudah dinormalkan ke LF (hash cocok dengan metadata). Uji satu transaksi: kontrak mainan dengan dua bentuk kunci sumber (profil `[profile.v7]` dan, bila dicoba, root terpisah) untuk memastikan Sourcify menerima kunci yang dipakai; belum dijalankan.

Gerbang: tahap 4 dan seterusnya tidak dimulai sebelum `verify-exact` hijau untuk seluruh manifest.

## 6. Pool resmi dari dompet lead (IZIN)

Tiap pool: fee 49 USDG + seed di sisi USDG minimal 1 USDG di atas minimum factory saat itu (minimum dicek terhadap principal terukur, dan pembulatan bisa mengurangi sedikit). Selama minimum 20: pool uji dengan 21 USDG. Setelah minimum naik ke 100: 101 USDG. Skrip menolak jumlah di bawah `factory.minSeedUsdg() + 1 USDG`.

Sebelum membuat pool, perhatikan:
- Pembuatan pool **terbuka untuk siapa saja sejak factory ter-deploy**; tidak ada saklar untuk menutupnya. Selama minimum 20 USDG, orang lain bisa membuat pool NVDA, ANT, AAPL, atau TSLA lebih dulu dengan seed kecil.
- Satu pasangan hanya satu pool, dan batas per transaksi (10% dari seed), jendela (40%), dan penutupan (5%) dikunci dari seed saat pembuatan. Pool dengan seed 21 USDG punya batas per transaksi sekitar 2,1 USDG di sesi reguler dan tidak bisa dinaikkan. Jadi pasangan yang ingin dipakai serius jangan dibuat dengan seed uji.

Contoh di bawah memakai seed uji 21 USDG dan alamat NVDA; ganti token, id, jumlah, dan tick sesuai pasangan yang dipilih lead.

```powershell
$env:V7_POOL_BROADCAST = "yes"
$env:V7_POOL_CONFIRM = "I-CONFIRM-V7-OFFICIAL-POOL-4663"
$env:V7_FACTORY = "<factory dari manifest>"; $env:V7_CREATOR = "<dompet lead>"
$env:V7_STOCK = "0xd0601CE157Db5bdC3162BbaC2a2C8aF5320D9EEC"; $env:V7_STOCK_ID = "0x9d718288c84e1620400de986e2d65853512a357734ffcfb2565e15de427f8fe7"
$env:V7_USDG_AMOUNT = "21000000"; $env:V7_STOCK_AMOUNT = "<mentah, 18 desimal>"; $env:V7_TICK = "223320"
C:\Users\sifaq\.foundry\bin\forge.exe script script/v7/CreateOfficialPool.s.sol --root contracts --sig "run()" --rpc-url $env:RH_MAINNET_RPC_PRIMARY --account <keystore> --broadcast
```

ANT: token `0xbbB6c29bCc3a1028A2B54310DF73F4F7A3bcB373`, id `0x20c51040b2883238f3a070778b4fafe3f42bf072e07d762511ffe4380643ecea`, tick sekitar 231780 (sekitar 85,8 USD per ANT); jumlah ANT disesuaikan harga hari itu. Pool ANT v7 memakai aturan standar 10/40/5 persen dari seed, dua kali lipat pool ANT lama (yang memakai setengahnya). Pool ANT lama tetap di tumpukan lama.
- [ ] Sesudahnya: bukti pool seperti pool sekarang (swap kecil lewat router, quote Lens sama dengan hasil, keluar lewat PositionManager).
- [ ] `lens.register(poolId)` untuk tiap pool.

### 6.1 (Opsional) Ubah seed minimum lewat governance (IZIN)

**Status:** Keputusan lead 16 Des: tetap di **20 USDG**, tidak perlu dinaikkan ke 100 USDG setelah deploy. Prosedur di bawah disimpan sebagai jalur opsional bila suatu saat lead ingin mengubah minimum (rentang 10–1.000 USDG). Perubahan baru berlaku 2 hari setelah diantrekan, dan pool yang sudah ada tidak terpengaruh.

**Cara:**
1. Siapkan calldata `queueMinSeed(100000000)` (100 USDG, 6 desimal) untuk factory dari manifest: `cast calldata "queueMinSeed(uint128)" 100000000`.
2. Antrekan sebagai governance call di `SafetyControllerV2` `0x5518…505d`: `queueGovernanceCall(factory, calldata, deadline, ecdsaSignature, pqSignature)`, ditandatangani peran `GOVERNANCE` (ECDSA + PQ, satu leaf), dengan pola `scripts/deploy/mainnet-calendar-hybrid-lib.mjs`. Skrip operator khusus untuk v7 belum ditulis.
3. Eksekusi operasi itu: `executeGovernanceCall(operationId)` (jeda controller 0, siapa saja boleh). Ini yang memanggil `factory.queueMinSeed`; jeda 2 hari mulai dari sini.
4. Periksa: `factory.pendingMinSeed()` berisi `100000000`, `eta`, dan `expiry`.
5. Setelah `eta` (2 hari) dan sebelum `expiry` (7 hari sesudah `eta`): siapa saja memanggil `factory.applyMinSeed()`. Tidak perlu tanda tangan. Bila lewat `expiry`, panggil `cancelExpiredMinSeed()` lalu ulangi dari langkah 2 (memakai leaf baru).
6. Periksa: `factory.minSeedUsdg() == 100000000`.

Jalur ini diuji di Foundry dengan governance yang di-prank: unit (`test_governanceRaisesTheMinimumFromTwentyToOneHundredAfterTwoDays`) dan fork (`test_F9_governanceRaisesTheMinimumAndOnlyLaterPoolsFeelIt`). Langkah 2 dengan tanda tangan asli belum pernah dijalankan.

## 7. Pengajuan dan pihak luar (IZIN, setelah exact match dan pool resmi)

1. Uniswap Labs: formulir allowlist hook dan hooklist, dengan satu alamat hook, bukti exact match Sourcify, mask `0x2cc0`, tanpa admin atau upgrade, `hookData` kosong (router polos bisa swap, F3 di fork), pool resmi sebagai contoh.
2. 1inch dan 0x: pertanyaan peninjauan hook; keputusan mereka tidak bisa dijanjikan.
3. DefiLlama TVL dan fees: tambah alamat PoolManager resmi dan factory baru; TVL per `poolId` dari event (spek 12.3), bukan saldo PoolManager.

## 8. Yang tidak boleh terjadi

- Tidak ada broadcast, transaksi uji Sourcify, atau penggunaan kunci tanpa izin lead pada saat itu.
- Tidak ada pengiriman ke Sourcify sebelum kontrak ada di mainnet dan kodenya sama dengan build.
- Tidak ada penyebutan "diaudit" atau "oracle independen" di materi apa pun.
- Hook dan factory tidak bisa ditambal; kesalahan berarti deploy baru dengan alamat baru dan pengajuan allowlist ulang.
