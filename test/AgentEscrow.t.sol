// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AgentEscrow} from "../src/AgentEscrow.sol";

// Simple fake USDC token used only during local testing
contract MockUSDC {
    string public name = "USD Coin";
    string public symbol = "USDC";
    uint8 public decimals = 6;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address to, uint256 amount) external {
        balanceOf[to] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        require(balanceOf[msg.sender] >= amount, "insufficient balance");
        balanceOf[msg.sender] -= amount;
        balanceOf[to] += amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        require(balanceOf[from] >= amount, "insufficient balance");
        require(allowance[from][msg.sender] >= amount, "insufficient allowance");
        allowance[from][msg.sender] -= amount;
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        return true;
    }
}

contract AgentEscrowTest is Test {
    MockUSDC usdc;
    AgentEscrow escrow;

    address owner = address(this);
    address referee = address(0xBEEF);
    address feeWallet = address(0xFEE1);
    address buyer = address(0xB0B);
    address seller = address(0x5E11);
    address attacker = address(0xBAD);

    uint256 constant JOB_AMOUNT = 50 * 1e6; // $50 USDC
    bytes32 constant SPEC_HASH = keccak256("json-schema-v1");
    bytes32 workHash;

    function setUp() public {
        usdc = new MockUSDC();
        escrow = new AgentEscrow(address(usdc), referee, feeWallet);
        workHash = sha256("input+valid-output");

        // Give buyer $500 fake USDC and approve escrow contract
        usdc.mint(buyer, 500 * 1e6);
        vm.prank(buyer);
        usdc.approve(address(escrow), type(uint256).max);
    }

    function _createDefaultJob(bytes32 key) internal returns (bytes32 jobId) {
        vm.prank(buyer);
        jobId = escrow.createJob(
            key,
            seller,
            JOB_AMOUNT,
            uint64(block.timestamp + 1 hours),
            SPEC_HASH,
            5 minutes
        );
    }

    // 1. Valid pass & payout (99% seller, 1% protocol fee)
    function test_ValidPassAndPayout() public {
        bytes32 jobId = _createDefaultJob(keccak256("job-1"));

        vm.prank(seller);
        escrow.submitWork(jobId, workHash);

        vm.prank(referee);
        escrow.resolveJob(jobId, true);

        // Fast-forward past the 5-minute dispute window
        vm.warp(block.timestamp + 5 minutes + 1);
        escrow.finalizeJob(jobId);

        assertEq(usdc.balanceOf(seller), 49_500_000);    // $49.50
        assertEq(usdc.balanceOf(feeWallet), 500_000);    // $0.50 (1%)
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    // 2. Failed check & full refund to buyer
    function test_FailedCheckAndRefund() public {
        uint256 startingBalance = usdc.balanceOf(buyer);
        bytes32 jobId = _createDefaultJob(keccak256("job-2"));
        bytes32 brokenHash = sha256("input+broken-output");

        vm.prank(seller);
        escrow.submitWork(jobId, brokenHash);

        vm.prank(referee);
        escrow.resolveJob(jobId, false);

        vm.warp(block.timestamp + 5 minutes + 1);
        escrow.finalizeJob(jobId);

        assertEq(usdc.balanceOf(buyer), startingBalance);
        assertEq(usdc.balanceOf(seller), 0);
        assertEq(usdc.balanceOf(feeWallet), 0);
    }

    // 3. Seller ghosts past deadline -> buyer gets automatic refund
    function test_SellerGhostingTimeout() public {
        uint256 startingBalance = usdc.balanceOf(buyer);
        bytes32 jobId = _createDefaultJob(keccak256("job-3"));

        // Jump past the 1-hour deadline with no work submitted
        vm.warp(block.timestamp + 1 hours + 1);
        escrow.refundExpired(jobId);

        assertEq(usdc.balanceOf(buyer), startingBalance);
        assertEq(usdc.balanceOf(address(escrow)), 0);
    }

    // 4. Duplicate retry with same idempotency key is rejected
    function test_DuplicateIdempotencyRejected() public {
        bytes32 key = keccak256("retry-storm-key");
        _createDefaultJob(key);

        vm.prank(buyer);
        vm.expectRevert(AgentEscrow.DuplicateIdempotencyKey.selector);
        escrow.createJob(
            key,
            seller,
            JOB_AMOUNT,
            uint64(block.timestamp + 1 hours),
            SPEC_HASH,
            5 minutes
        );
    }

    // 5. Compromised referee cannot route funds to itself or change admin wallets
    function test_CompromisedRefereeCannotStealFunds() public {
        bytes32 jobId = _createDefaultJob(keccak256("job-5"));

        vm.prank(seller);
        escrow.submitWork(jobId, workHash);

        // Random attacker cannot resolve jobs
        vm.prank(attacker);
        vm.expectRevert(AgentEscrow.Unauthorized.selector);
        escrow.resolveJob(jobId, true);

        // Even if the referee key is stolen, it cannot hijack feeRecipient
        vm.prank(referee);
        vm.expectRevert();
        escrow.setFeeRecipient(attacker);

        // Even when referee resolves, referee receives $0 — funds only go to seller/feeWallet
        vm.prank(referee);
        escrow.resolveJob(jobId, true);

        vm.warp(block.timestamp + 5 minutes + 1);
        escrow.finalizeJob(jobId);

        assertEq(usdc.balanceOf(referee), 0);
        assertEq(usdc.balanceOf(attacker), 0);
    }

    // 6. Hardcoded $100 USDC cap is strictly enforced
    function test_MaxEscrowCapEnforced() public {
        vm.prank(buyer);
        vm.expectRevert(AgentEscrow.AmountOutOfBounds.selector);
        escrow.createJob(
            keccak256("too-big"),
            seller,
            101 * 1e6, // $101 USDC
            uint64(block.timestamp + 1 hours),
            SPEC_HASH,
            5 minutes
        );
    }

    // 7. Tier 2 dispute -> Tier 3 $5 bond -> Arbitrator refund
    function test_DisputeEscalationAndArbitration() public {
        uint256 startingBalance = usdc.balanceOf(buyer);
        bytes32 jobId = _createDefaultJob(keccak256("job-7"));

        vm.prank(seller);
        escrow.submitWork(jobId, workHash);

        // Referee mistakenly passes bad work
        vm.prank(referee);
        escrow.resolveJob(jobId, true);

        // Buyer disputes during the 5-minute window (Tier 2)
        vm.prank(buyer);
        escrow.requestDispute(jobId);

        // Buyer escalates to human arbitration with $5 bond (Tier 3)
        vm.prank(buyer);
        escrow.escalateDispute(jobId);
        assertEq(usdc.balanceOf(buyer), startingBalance - JOB_AMOUNT - 5 * 1e6);

        // Arbitrator rules in favor of buyer -> buyer gets $50 escrow + $5 bond back
        escrow.resolveArbitration(jobId, false);
        assertEq(usdc.balanceOf(buyer), startingBalance);
    }
}