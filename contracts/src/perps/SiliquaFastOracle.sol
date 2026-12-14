// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {ISiliquaOracle} from "./ISiliquaOracle.sol";

/// @notice Who may sign. On mainnet this is Siliqua's oracle itself, so a removed operator stops counting.
interface ISiliquaOperators {
    function isOperator(address account) external view returns (bool);
}

/// @title SiliquaFastOracle
/// @notice Stores Siliqua's fast values, which operators sign off chain, in ten minute slots. Anyone may
/// deliver them: a slot takes the median of at least two operators that observed the same moment and
/// agree within 1%, once, and never changes. The slot is the one the observation falls in.
contract SiliquaFastOracle is ISiliquaOracle {
    struct Report {
        uint256 value;
        uint8 sources;
        uint32 methodologyVersion;
        bytes signature;
    }

    struct Price {
        uint128 value;
        uint64 finalizedAt;
        uint32 methodologyVersion;
        uint8 sources;
        uint8 keptCount;
    }

    uint64 public constant SLOT = 600;
    /// @dev A slot can still be filled this long after it ends; then it stays empty for good.
    uint64 public constant LATE_WINDOW = 600;
    uint256 public constant TOLERANCE_BPS = 100;
    uint256 public constant MIN_SIGNERS = 2;
    uint256 private constant MAX_SIGNERS = 15;
    bytes32 private constant REPORT_TYPEHASH = keccak256(
        "FastReport(bytes32 indexId,uint64 observedAt,uint256 value,uint8 sources,uint32 methodologyVersion)"
    );

    ISiliquaOperators public immutable operators;
    /// @notice Siliqua's EIP-712 domain: its mainnet oracle, whichever chain this contract is on.
    bytes32 public immutable domainSeparator;

    mapping(bytes32 => mapping(uint64 => Price)) private _prices;
    mapping(bytes32 => uint64) private _latest;

    event PricePublished(bytes32 indexed indexId, uint64 indexed slot, uint256 value, uint64 observedAt, uint8 signers);

    error BadTime();
    error AlreadyPublished();
    error BadSigners();
    error BadReport();
    error Disagreement();

    constructor(ISiliquaOperators operators_, bytes32 domainSeparator_) {
        operators = operators_;
        domainSeparator = domainSeparator_;
    }

    /// @param reports ordered by signer address, so that none can be counted twice.
    function submit(bytes32 indexId, uint64 observedAt, Report[] calldata reports) external {
        uint64 slot = observedAt - (observedAt % SLOT);
        if (observedAt > block.timestamp || block.timestamp > slot + SLOT + LATE_WINDOW) revert BadTime();
        if (_prices[indexId][slot].finalizedAt != 0) revert AlreadyPublished();
        uint256 count = reports.length;
        if (count < MIN_SIGNERS || count > MAX_SIGNERS) revert BadSigners();

        uint256[] memory values = new uint256[](count);
        uint8 sources = type(uint8).max;
        address last;
        for (uint256 i; i < count; ++i) {
            Report calldata r = reports[i];
            address signer = _signer(indexId, observedAt, r);
            if (signer <= last || !operators.isOperator(signer)) revert BadSigners();
            last = signer;
            if (r.value == 0 || r.value > type(uint128).max || r.methodologyVersion != reports[0].methodologyVersion) {
                revert BadReport();
            }
            if (r.sources < sources) sources = r.sources;
            // Kept sorted as they arrive.
            uint256 j = i;
            for (; j != 0 && values[j - 1] > r.value; --j) {
                values[j] = values[j - 1];
            }
            values[j] = r.value;
        }

        uint256 median = (values[(count - 1) / 2] + values[count / 2]) / 2;
        if (
            (values[count - 1] - median) * 10_000 > median * TOLERANCE_BPS
                || (median - values[0]) * 10_000 > median * TOLERANCE_BPS
        ) revert Disagreement();

        _prices[indexId][slot] = Price(
            uint128(median), uint64(block.timestamp), reports[0].methodologyVersion, sources, uint8(count)
        );
        if (slot > _latest[indexId]) _latest[indexId] = slot;
        emit PricePublished(indexId, slot, median, observedAt, uint8(count));
    }

    function getSlot(bytes32 indexId, uint64 slot)
        external
        view
        returns (bool, uint256, uint8, uint32, uint64, uint8)
    {
        Price memory p = _prices[indexId][slot];
        return (p.finalizedAt != 0, p.value, p.sources, p.methodologyVersion, p.finalizedAt, p.keptCount);
    }

    function latest(bytes32 indexId) external view returns (uint64 timestamp, uint256 value) {
        timestamp = _latest[indexId];
        value = _prices[indexId][timestamp].value;
    }

    function _signer(bytes32 indexId, uint64 observedAt, Report calldata r) private view returns (address) {
        bytes32 structHash =
            keccak256(abi.encode(REPORT_TYPEHASH, indexId, observedAt, r.value, r.sources, r.methodologyVersion));
        return ECDSA.recover(keccak256(abi.encodePacked("\x19\x01", domainSeparator, structHash)), r.signature);
    }
}
