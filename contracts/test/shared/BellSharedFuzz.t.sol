// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SharedFixture, SToken} from "./SharedFixture.sol";
import {BellSharedHook, PoolInit, PoolCfg} from "../../src/v7/BellSharedHook.sol";
import {PoolState, Lifecycle, Mode} from "../../src/types/ProtocolTypes.sol";
import {IBellErrors} from "../../src/interfaces/ProtocolEvents.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";

/// @notice Fuzz: derived caps and their exact boundary for any seed size, and arbitrary pool configurations
/// (the hook accepts exactly the legitimate ones and never leaves a half-made pool behind).
contract BellSharedFuzzTest is SharedFixture {
    // token menu: 0 usdg, 1 stockA, 2 stockB, 3 counterasset W (oracleless), 4 token without a descriptor, 5 address without code
    address[6] internal menuToken;
    bytes32[6] internal menuId;

    function setUp() external {
        _baseSetup(false);
        SToken stockA = new SToken(18);
        SToken stockB = new SToken(18);
        SToken w = new SToken(18);
        SToken unlisted = new SToken(18);
        menuToken = [address(usdg), address(stockA), address(stockB), address(w), address(unlisted), address(0x1234)];
        menuId = [usdgId, keccak256("fzA"), keccak256("fzB"), keccak256("fzW"), keccak256("fzU"), keccak256("fzE")];
        assets.set(_descriptor(menuId[1], menuToken[1], true, 0x1e));
        assets.set(_descriptor(menuId[2], menuToken[2], true, 0x1e));
        assets.set(_descriptor(menuId[3], menuToken[3], false, 0));
    }

    // ------------------------------------------------------------ caps

    function testFuzz_capsAreDerivedAndTheTradeCapIsTheExactBoundary(uint64 raw) external {
        uint128 seed = uint128(20_000 + uint256(raw) % 1e12);
        PoolRef memory r = _newPool("fzcap", seed, seed);
        uint128[2] memory principal = hook.seedPrincipal(r.id);
        (uint128[2] memory trade, uint128[2] memory window, uint128[2] memory closure) = hook.derivedCaps(r.id);
        for (uint256 i; i < 2; ++i) {
            require(trade[i] == uint128(uint256(principal[i]) * 10 / 100), "trade");
            require(window[i] == uint128(uint256(principal[i]) * 40 / 100), "window");
            require(closure[i] == uint128(uint256(principal[i]) * 5 / 100), "closure");
            require(trade[i] > 0 && trade[i] <= window[i] && closure[i] <= 2 * trade[i] && closure[i] <= window[i], "cap shape");
        }
        uint128[2] memory maxClosure = evaluator.maximumClosureCap(trade, window, principal);
        require(closure[0] <= maxClosure[0] && closure[1] <= maxClosure[1], "evaluator bound");

        vm.warp(block.timestamp + 400);
        _setSession(r.assetId, PHASE_REGULAR);
        hook.refreshState(r.id);
        bool z = _usdgIsToken0(r);
        uint256 usdgCap = z ? trade[0] : trade[1];
        _swap(r, z, usdgCap); // exactly the cap fills
        vm.warp(block.timestamp + 700);
        _setSession(r.assetId, PHASE_REGULAR);
        vm.expectRevert();
        router.swap(r.key, z, -int256(usdgCap + 1), ""); // one unit above does not
    }

    // ------------------------------------------------------------ arbitrary configurations

    function testFuzz_registerPoolAcceptsExactlyTheLegitimateConfigs(
        uint8 s0, uint8 s1, uint8 sortSel, uint8 cls, uint8 aSel0, uint8 aSel1, uint8 tickMode, int24 tl, int24 tu,
        uint8 liqMode, uint128 liq, bool zeroHash, uint8 pauseSel
    ) external {
        PoolInit memory init = _build(s0, s1, sortSel, cls, aSel0, aSel1, tickMode, tl, tu, liqMode, liq, zeroHash);
        if (pauseSel % 4 == 1) safety.setPause(keccak256(abi.encode(uint8(2), init.token0)), true);
        if (pauseSel % 4 == 2) safety.setPause(keccak256(abi.encode(uint8(2), init.token1)), true);

        bool expected = _expectedValid(init);
        bytes32 id = hook.poolIdFor(init.token0, init.token1);
        bool registered;
        try hook.registerPool(init) returns (bytes32 got) {
            registered = true;
            require(got == id, "returned id is the canonical pool id");
        } catch {}
        require(registered == expected, "accepted or rejected the wrong configuration");

        if (!registered) {
            require(!hook.isRegistered(id), "a rejected config left a pool behind");
            return;
        }
        // consistent state of an accepted pool
        PoolCfg memory c = hook.poolCfg(id);
        require(c.registered && c.token0 == init.token0 && c.token1 == init.token1, "cfg tokens");
        require(c.asset0 == init.asset0 && c.asset1 == init.asset1 && c.poolClass == 1, "cfg assets");
        PoolState memory st = hook.state(id);
        require(st.lifecycle == uint8(Lifecycle.DEPLOYED) && st.mode == uint8(Mode.SETUP), "starts in setup");
        require(!hook.seedCaptured(id) && hook.seedPrincipal(id)[0] == 0, "no seed yet");
        require(hook.seedPositionId(id) == uint256(init.salt), "salt");
        (uint128[2] memory t,,) = hook.derivedCaps(id);
        require(t[0] == 0 && t[1] == 0, "caps are zero until the seed is captured");
        // a second registration of the same pair never changes the first
        bytes32 before = keccak256(abi.encode(hook.poolCfg(id), hook.state(id)));
        PoolInit memory again = init;
        again.requestHash = keccak256("other");
        try hook.registerPool(again) { revert("duplicate accepted"); } catch {}
        require(keccak256(abi.encode(hook.poolCfg(id), hook.state(id))) == before, "duplicate changed the pool");
    }

    /// @dev The fuzz above must not pass by rejecting everything: of the 6 x 6 menu pairs exactly stock x counterasset are
    /// legitimate (2 stocks x 2 counterassets = 4 pools), every one is accepted, and the others are rejected.
    function test_exactlyTheStockCounterassetPairsAreAccepted() external {
        uint256 accepted;
        for (uint256 i; i < 6; ++i) {
            for (uint256 j = i + 1; j < 6; ++j) {
                (uint256 a, uint256 b) = menuToken[i] < menuToken[j] ? (i, j) : (j, i);
                PoolInit memory init;
                init.token0 = menuToken[a];
                init.token1 = menuToken[b];
                init.asset0 = menuId[a];
                init.asset1 = menuId[b];
                init.poolClass = 1;
                init.requestHash = keccak256(abi.encode(i, j));
                init.tickLower = -6000;
                init.tickUpper = 6000;
                init.salt = bytes32(uint256(7));
                init.liquidity = 1e15;
                bool expected = _expectedValid(init);
                bool ok;
                try hook.registerPool(init) { ok = true; } catch {}
                require(ok == expected, "pair accepted or rejected wrongly");
                if (ok) ++accepted;
            }
        }
        require(accepted == 4, "wrong number of legitimate pairs");
    }

    // ------------------------------------------------------------ helpers

    function _build(
        uint8 s0, uint8 s1, uint8 sortSel, uint8 cls, uint8 aSel0, uint8 aSel1, uint8 tickMode, int24 tl, int24 tu,
        uint8 liqMode, uint128 liq, bool zeroHash
    ) internal view returns (PoolInit memory init) {
        uint256 i0 = s0 % 6;
        uint256 i1 = s1 % 6;
        // mostly sorted so the order check is not the only thing exercised
        if (sortSel % 4 != 0 && menuToken[i0] > menuToken[i1]) (i0, i1) = (i1, i0);
        init.token0 = menuToken[i0];
        init.token1 = menuToken[i1];
        init.asset0 = _assetFor(i0, aSel0, menuId[i1]);
        init.asset1 = _assetFor(i1, aSel1, menuId[i0]);
        init.poolClass = cls % 4 == 0 ? 0 : cls % 4 == 3 ? 2 : 1;
        init.requestHash = zeroHash ? bytes32(0) : keccak256(abi.encode("rh", s0, s1, tl, tu));
        init.tickLower = tickMode % 3 == 0 ? int24(-6000) : tl;
        init.tickUpper = tickMode % 3 == 0 ? int24(6000) : tu;
        init.salt = bytes32(uint256(7));
        init.liquidity = liqMode % 3 == 0 ? uint128(1e15) : liq;
    }

    function _assetFor(uint256 idx, uint8 sel, bytes32 otherId) internal view returns (bytes32) {
        uint8 m = sel % 5;
        if (m == 0 || m == 4) return menuId[idx]; // correct (twice as likely)
        if (m == 1) return bytes32(0);
        if (m == 2) return otherId;
        return keccak256("wrong");
    }

    /// @dev The legitimate-config rule written independently of the contract.
    function _expectedValid(PoolInit memory p) internal view returns (bool) {
        if (p.token0.code.length == 0 || p.token1.code.length == 0) return false;
        if (p.token0 >= p.token1) return false;
        if (p.asset0 == bytes32(0) || p.asset1 == bytes32(0) || p.asset0 == p.asset1) return false;
        if (p.poolClass != 1 || p.requestHash == bytes32(0) || p.liquidity == 0) return false;
        if (p.tickLower >= p.tickUpper || p.tickLower < TickMath.MIN_TICK || p.tickUpper > TickMath.MAX_TICK) return false;
        if (p.tickLower % 60 != 0 || p.tickUpper % 60 != 0) return false;
        (bool ok0, bool stock0) = _side(p.token0, p.asset0);
        (bool ok1, bool stock1) = _side(p.token1, p.asset1);
        if (!ok0 || !ok1 || stock0 == stock1) return false;
        return true;
    }

    function _side(address token, bytes32 asset) internal view returns (bool ok, bool stock) {
        for (uint256 i; i < 4; ++i) {
            if (menuToken[i] == token && menuId[i] == asset) {
                (bool paused,) = safety.pauseState(keccak256(abi.encode(uint8(2), token)));
                return (!paused, i == 1 || i == 2);
            }
        }
        return (false, false);
    }
}
