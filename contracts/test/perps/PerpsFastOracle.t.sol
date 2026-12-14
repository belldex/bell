// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {SiliquaFastOracle, ISiliquaOperators} from "../../src/perps/SiliquaFastOracle.sol";
import {SiliquaAdapter} from "../../src/perps/SiliquaAdapter.sol";
import {OperatorList} from "../../src/perps/testnet/OperatorList.sol";
import {Vm} from "./PerpsBase.sol";

/// @notice Fed with reports Siliqua's three operators really signed (captured 2026-12-14T08:30:31Z).
contract PerpsFastOracleTest {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    bytes32 private constant H100 = 0x5f4173d72ba8e6e76182a9fe2ee366220e3e89a9ebfe36b16c1a6638dbcde573;
    uint64 private constant OBSERVED = 1797237031;
    uint64 private constant SLOT_START = OBSERVED - (OBSERVED % 600);
    address private constant SILIQUA = 0xB42CeA618e0fF2B964ED7919aef71B4ac8CA4f35;

    SiliquaFastOracle private oracle;

    function setUp() public {
        address[] memory list = new address[](3);
        list[0] = 0x1DEFE68b4b385D0d1b49363842fA2289cAFdFFEE;
        list[1] = 0x410885b7d802D0823a0391da7F9A5609F01851aF;
        list[2] = 0x7a324b340da9ea8c3EcF8F40e2E057CE4c7C9D62;
        bytes32 domain = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("SiliquaOracle"),
                keccak256("1"),
                uint256(4663),
                SILIQUA
            )
        );
        oracle = new SiliquaFastOracle(ISiliquaOperators(address(new OperatorList(list))), domain);
        vm.warp(OBSERVED + 90);
    }

    function _reports() private pure returns (SiliquaFastOracle.Report[] memory r) {
        r = new SiliquaFastOracle.Report[](3);
        r[0] = SiliquaFastOracle.Report(4390000, 7, 10000, hex"6228dcefcc98b4a594d278873ad7e3d69cf663f3417641c2f9a8005a79ec1c97413eab97a84fa06f5b195809f4b24fe2356bb5369e5d564411b61cd50c2508e71b");
        r[1] = SiliquaFastOracle.Report(4390000, 7, 10000, hex"44dbf25b8e8b96e4644fcab3dc6ed16dc227ea3fe0f284d1a0625bb9adc44bed7ffe121ee6eeacd0edb755d7ee984be391d687f7ac3fdd86e65be0dbc6bf0fe71c");
        r[2] = SiliquaFastOracle.Report(4390000, 7, 10000, hex"e9afcb3c3aa3986b0c90723961f4e1a9d51a54f0f1a42bd15c13375de5b87f157ecbdf647e3bab89d9ec65fc47aeb49008641bbf04c536c56466c9111e3c01e71c");
    }

    function _otherMarket() private pure returns (SiliquaFastOracle.Report[] memory r) {
        r = new SiliquaFastOracle.Report[](3);
        r[0] = SiliquaFastOracle.Report(8500000, 7, 10000, hex"583922b9fc29a93feba4710fb05e4acf2d0abfd79772c86dd7cb9559ad0636131f136e77ee54b7d2046b611752758b05875de1b5f6b8e880e60811567114e61d1c");
        r[1] = SiliquaFastOracle.Report(8500000, 7, 10000, hex"249546463c50d48fa41f9eaaf1e981b68a74759571e935b5554eff01e483740f260e4e07575569ecd73b9f052b96da05f5244048633e6d802398f77449d130b41c");
        r[2] = SiliquaFastOracle.Report(8500000, 7, 10000, hex"17d438c340996de5d6a179ae7e10d652e0938adb8ecc0ab4321a60ea6746e5ed3d0f61154e3b385207e7951cfa7ae02738a145594edeb4a8eca2df24720f39ee1b");
    }

    function _pick(SiliquaFastOracle.Report[] memory all, uint256 a, uint256 b)
        private
        pure
        returns (SiliquaFastOracle.Report[] memory r)
    {
        r = new SiliquaFastOracle.Report[](2);
        (r[0], r[1]) = (all[a], all[b]);
    }

    function _refused(uint64 observedAt, SiliquaFastOracle.Report[] memory reports, bytes4 error_) private {
        vm.expectRevert(error_);
        oracle.submit(H100, observedAt, reports);
    }

    function test_realSignaturesFillTheSlotOnce() public {
        oracle.submit(H100, OBSERVED, _reports());
        (bool finalized, uint256 value, uint8 sources,, uint64 at, uint8 kept) = oracle.getSlot(H100, SLOT_START);
        require(finalized && value == 4390000 && sources == 7 && kept == 3 && at == OBSERVED + 90, "slot");
        (uint64 newest, uint256 latestValue) = oracle.latest(H100);
        require(newest == SLOT_START && latestValue == value, "latest");
        (bool ok, uint256 price,) = new SiliquaAdapter(oracle).latest(H100);
        require(ok && price == value, "adapter reads it");
        _refused(OBSERVED, _reports(), SiliquaFastOracle.AlreadyPublished.selector);
    }

    function test_twoOperatorsAreEnoughOneIsNot() public {
        SiliquaFastOracle.Report[] memory one = new SiliquaFastOracle.Report[](1);
        one[0] = _reports()[0];
        _refused(OBSERVED, one, SiliquaFastOracle.BadSigners.selector);
        oracle.submit(H100, OBSERVED, _pick(_reports(), 0, 2));
    }

    function test_oneOperatorCannotCountTwice() public {
        _refused(OBSERVED, _pick(_reports(), 1, 1), SiliquaFastOracle.BadSigners.selector);
    }

    function test_nothingSignedMayBeAltered() public {
        SiliquaFastOracle.Report[] memory r = _reports();
        r[0].value += 1;
        _refused(OBSERVED, r, SiliquaFastOracle.BadSigners.selector);
        // Another market's signatures, and another moment.
        _refused(OBSERVED, _otherMarket(), SiliquaFastOracle.BadSigners.selector);
        _refused(OBSERVED - 1, _reports(), SiliquaFastOracle.BadSigners.selector);
    }

    function test_onlyInItsOwnTimeWindow() public {
        vm.warp(OBSERVED - 1);
        _refused(OBSERVED, _reports(), SiliquaFastOracle.BadTime.selector);
        vm.warp(SLOT_START + 1201);
        _refused(OBSERVED, _reports(), SiliquaFastOracle.BadTime.selector);
        vm.warp(SLOT_START + 1200);
        oracle.submit(H100, OBSERVED, _reports());
    }
}
