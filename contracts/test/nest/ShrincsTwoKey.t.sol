// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {NestTestBase} from "./NestTestBase.sol";
import {ShrincsTwoKey, INestHashSig} from "../../src/nest/ShrincsTwoKey.sol";

contract MockHashSigVerifier is INestHashSig {
    function verify(bytes32 commitment, bytes32 digest, bytes calldata signature)
        external
        pure
        returns (bool valid, uint32 leafIndex)
    {
        if (signature.length != 96) return (false, 0);
        bytes32 sigCommit;
        bytes32 sigDigest;
        uint32 leaf;
        (sigCommit, sigDigest, leaf) = abi.decode(signature, (bytes32, bytes32, uint32));
        if (sigCommit != commitment || sigDigest != digest) return (false, 0);
        return (true, leaf);
    }
}

contract ShrincsTwoKeyHarness is ShrincsTwoKey {
    bytes32 public constant TEST_ACTION = keccak256("TEST_ACTION");
    bytes32 public constant RESERVE_ACTION = keccak256("RESERVE_ACTION");

    uint256 public actionCount;
    address public lastEscapeRecipient;

    constructor(address owner_, address verifier_, bytes32 commitment_, address recovery_, uint32 maxLeaves_)
        ShrincsTwoKey(owner_, verifier_, commitment_, recovery_, maxLeaves_)
    {}

    function doNormalAction(bytes32 params, address to, uint256 deadline, bytes calldata pqSignature)
        external
        onlyOwner
        returns (uint32 leaf)
    {
        leaf = _spendTwoKey(TEST_ACTION, params, to, deadline, pqSignature, false);
        actionCount += 1;
    }

    function doReserveAction(bytes32 params, address to, uint256 deadline, bytes calldata pqSignature)
        external
        onlyOwner
        returns (uint32 leaf)
    {
        leaf = _spendTwoKey(RESERVE_ACTION, params, to, deadline, pqSignature, true);
        actionCount += 1;
    }

    function finalizeEscape() external {
        address to = _consumeReadyEscape();
        lastEscapeRecipient = to;
    }
}

contract ShrincsTwoKeyTest is NestTestBase {
    MockHashSigVerifier internal verifier;
    ShrincsTwoKeyHarness internal guard;

    address internal owner = address(0xA11CE);
    address internal recovery = address(0xBEEF);
    address internal attacker = address(0xBAD);
    bytes32 internal commit1 = keccak256("pq-key-1");
    bytes32 internal commit2 = keccak256("pq-key-2");

    function setUp() public {
        vm.warp(1_765_000_000);
        verifier = new MockHashSigVerifier();
        guard = new ShrincsTwoKeyHarness(owner, address(verifier), commit1, recovery, 32);
    }

    function _sign(bytes32 commitment, bytes32 digest, uint32 leaf) internal pure returns (bytes memory) {
        return abi.encode(commitment, digest, leaf);
    }

    function test_rejectsNormalActionWithoutOwnerOrValidPQSignature() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 digest = guard.actionDigest(guard.TEST_ACTION(), bytes32(0), owner, deadline);
        bytes memory sig = _sign(commit1, digest, 1);

        // Wrong caller (attacker) cannot execute even with valid PQ sig
        vm.prank(attacker);
        vm.expectRevert(ShrincsTwoKey.NotOwner.selector);
        guard.doNormalAction(bytes32(0), owner, deadline, sig);

        // Owner alone with invalid PQ sig reverts
        vm.prank(owner);
        vm.expectRevert(ShrincsTwoKey.InvalidPQSignature.selector);
        guard.doNormalAction(bytes32(0), owner, deadline, hex"deadbeef");

        // Owner + valid PQ sig passes
        vm.prank(owner);
        uint32 leaf = guard.doNormalAction(bytes32(0), owner, deadline, sig);
        assertEq(leaf, 1);
        assertEq(guard.actionCount(), 1);
        assertEq(guard.leavesLeft(), 31);
    }

    function test_leafReplayAndReservedLeavesAndForwardSkip() public {
        uint256 deadline = block.timestamp + 1 hours;

        // Forward skip from leaf 1 to leaf 16 (last non-reserved leaf for maxLeaves=32, reserved=16)
        bytes32 d16 = guard.actionDigest(guard.TEST_ACTION(), bytes32(0), owner, deadline);
        vm.prank(owner);
        guard.doNormalAction(bytes32(0), owner, deadline, _sign(commit1, d16, 16));

        // Replay of leaf 16 reverts LeafSpent
        bytes32 dReplay = guard.actionDigest(guard.TEST_ACTION(), bytes32(0), owner, deadline);
        vm.prank(owner);
        vm.expectRevert(ShrincsTwoKey.LeafSpent.selector);
        guard.doNormalAction(bytes32(0), owner, deadline, _sign(commit1, dReplay, 16));

        // Leaf 17 is reserved -> normal action reverts LeafReserved
        vm.prank(owner);
        vm.expectRevert(ShrincsTwoKey.LeafReserved.selector);
        guard.doNormalAction(bytes32(0), owner, deadline, _sign(commit1, dReplay, 17));

        // Reserve-eligible action can spend leaf 17
        bytes32 dRes = guard.actionDigest(guard.RESERVE_ACTION(), bytes32(0), owner, deadline);
        vm.prank(owner);
        guard.doReserveAction(bytes32(0), owner, deadline, _sign(commit1, dRes, 17));
        assertEq(guard.leavesLeft(), 15);
    }

    function test_escapeHatch72HoursAndTwoKeyCancel() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 dStart = guard.actionDigest(guard.START_ESCAPE(), bytes32(0), recovery, deadline);

        // Anyone (relayer) can submit startEscape with SHRINCS signature alone
        vm.prank(attacker);
        guard.startEscape(deadline, _sign(commit1, dStart, 1));

        // Too early before 72 hours
        uint256 beforeReady = block.timestamp + 72 hours - 1;
        vm.warp(beforeReady);
        vm.expectRevert(ShrincsTwoKey.TooEarly.selector);
        guard.finalizeEscape();

        // Owner alone cannot cancel without SHRINCS
        vm.prank(owner);
        vm.expectRevert(ShrincsTwoKey.InvalidPQSignature.selector);
        guard.cancelEscape(beforeReady + 1 hours, hex"");

        // After 72 hours anyone can finalize strictly to recovery
        vm.warp(beforeReady + 1);
        vm.prank(attacker);
        guard.finalizeEscape();
        assertEq(guard.lastEscapeRecipient(), recovery);
    }

    function test_exhaustedLeavesEscapeWithoutSignature() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 dLast = guard.actionDigest(guard.RESERVE_ACTION(), bytes32(0), owner, deadline);
        vm.prank(owner);
        guard.doReserveAction(bytes32(0), owner, deadline, _sign(commit1, dLast, 32));
        assertEq(guard.leavesLeft(), 0);

        // Now anyone can start exhausted escape without any signature
        vm.prank(attacker);
        guard.startExhaustedEscape();
        vm.warp(block.timestamp + 72 hours);
        guard.finalizeEscape();
        assertEq(guard.lastEscapeRecipient(), recovery);
    }

    function test_keyRotation48HoursVoidsPendingEscape() public {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 dEsc = guard.actionDigest(guard.START_ESCAPE(), bytes32(0), recovery, deadline);
        guard.startEscape(deadline, _sign(commit1, dEsc, 1));

        address newRecovery = address(0xCAFE);
        bytes32 params = keccak256(abi.encode(commit2, newRecovery, uint32(64)));
        bytes32 dQueue = guard.actionDigest(guard.QUEUE_KEY_CHANGE(), params, address(0), deadline);
        vm.prank(owner);
        guard.queueKeyChange(commit2, newRecovery, 64, deadline, _sign(commit1, dQueue, 2));

        vm.warp(block.timestamp + 48 hours - 1);
        vm.expectRevert(ShrincsTwoKey.TooEarly.selector);
        guard.applyKeyChange();

        vm.warp(block.timestamp + 1);
        guard.applyKeyChange();

        ShrincsTwoKey.Key memory k = guard.keyState();
        assertEq(k.commitment, commit2);
        assertEq(k.recovery, newRecovery);
        assertEq(k.version, 2);
        assertEq(guard.leavesLeft(), 64);

        // Old escape (from version 1) is now voided even after 72h
        vm.warp(block.timestamp + 48 hours);
        vm.expectRevert(ShrincsTwoKey.NoEscape.selector);
        guard.finalizeEscape();
    }
}
