// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface Vm {
    function warp(uint256) external;
    function roll(uint256) external;
    function prank(address) external;
    function startPrank(address) external;
    function stopPrank() external;
    function expectRevert(bytes4) external;
    function expectRevert() external;
    function expectPartialRevert(bytes4) external;
    function createSelectFork(string calldata) external returns (uint256);
    function envOr(string calldata, string calldata) external returns (string memory);
    function deal(address, uint256) external;
    function store(address, bytes32, bytes32) external;
    function load(address, bytes32) external returns (bytes32);
    function targetContract(address) external;
}

abstract contract NestTestBase {
    Vm internal constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function assertEq(uint256 a, uint256 b) internal pure {
        require(a == b, "assertEq(uint256)");
    }

    function assertEq(uint256 a, uint256 b, string memory msg_) internal pure {
        require(a == b, msg_);
    }

    function assertEq(address a, address b) internal pure {
        require(a == b, "assertEq(address)");
    }

    function assertEq(bytes32 a, bytes32 b) internal pure {
        require(a == b, "assertEq(bytes32)");
    }

    function assertEq(bool a, bool b) internal pure {
        require(a == b, "assertEq(bool)");
    }

    function assertTrue(bool a) internal pure {
        require(a, "assertTrue");
    }

    function assertTrue(bool a, string memory msg_) internal pure {
        require(a, msg_);
    }

    function assertGt(uint256 a, uint256 b) internal pure {
        require(a > b, "assertGt");
    }

    function assertLe(uint256 a, uint256 b) internal pure {
        require(a <= b, "assertLe");
    }

    function assertApproxEqAbs(uint256 a, uint256 b, uint256 maxDelta) internal pure {
        uint256 diff = a >= b ? a - b : b - a;
        require(diff <= maxDelta, "assertApproxEqAbs");
    }
}
