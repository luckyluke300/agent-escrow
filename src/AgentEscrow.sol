// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract AgentEscrow is Ownable, Pausable, ReentrancyGuard {
    using SafeERC20 for IERC20;

    // --- Constants (USDC uses 6 decimals) ---
    uint256 public constant MAX_ESCROW_AMOUNT = 100 * 1e6; // $100 USDC cap in v1
    uint256 public constant PROTOCOL_FEE_BPS = 100;      // 1% fee (100 / 10,000)
    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant DISPUTE_BOND = 5 * 1e6;      // $5 USDC Tier 3 bond
    uint64 public constant MIN_DISPUTE_WINDOW = 5 minutes;
    uint64 public constant MAX_DISPUTE_WINDOW = 15 minutes;
    uint64 public constant REFEREE_TIMEOUT = 1 hours;

    enum JobStatus {
        None,
        Funded,
        Submitted,
        Resolved,
        Disputed,
        Arbitration,
        Completed,
        Refunded
    }

    struct Job {
        address buyer;
        address seller;
        uint256 amount;
        uint64 deadline;
        uint64 disputeWindow;
        uint64 submittedAt;
        uint64 disputeDeadline;
        bytes32 specHash;
        bytes32 decisionHash;
        JobStatus status;
        bool refereePassed;
        address bondPayer;
    }

    IERC20 public immutable usdc;
    address public referee;
    address public arbitrator;
    address public feeRecipient;

    mapping(bytes32 => Job) public jobs;

    // --- Events ---
    event JobCreated(bytes32 indexed jobId, address indexed buyer, address indexed seller, uint256 amount, bytes32 specHash);
    event WorkSubmitted(bytes32 indexed jobId, bytes32 decisionHash);
    event JobResolved(bytes32 indexed jobId, bool passed, uint64 disputeDeadline);
    event DisputeRequested(bytes32 indexed jobId, address indexed by);
    event DisputeEscalated(bytes32 indexed jobId, address indexed bondPayer, uint256 bondAmount);
    event JobCompleted(bytes32 indexed jobId, address indexed seller, uint256 sellerAmount, uint256 fee);
    event JobRefunded(bytes32 indexed jobId, address indexed buyer, uint256 amount);
    event RefereeUpdated(address indexed newReferee);
    event ArbitratorUpdated(address indexed newArbitrator);
    event FeeRecipientUpdated(address indexed newFeeRecipient);

    // --- Errors ---
    error ZeroAddress();
    error InvalidSeller();
    error AmountOutOfBounds();
    error InvalidDeadline();
    error InvalidDisputeWindow();
    error DuplicateIdempotencyKey();
    error Unauthorized();
    error InvalidStatus();
    error DeadlinePassed();
    error NotExpiredYet();
    error DisputeWindowActive();
    error DisputeWindowClosed();
    error EmptyHash();

    constructor(
        address _usdc,
        address _referee,
        address _feeRecipient
    ) Ownable(msg.sender) {
        if (_usdc == address(0) || _referee == address(0) || _feeRecipient == address(0)) {
            revert ZeroAddress();
        }
        usdc = IERC20(_usdc);
        referee = _referee;
        arbitrator = msg.sender;
        feeRecipient = _feeRecipient;
    }

    // --- 1. Lock Escrow ---
    function createJob(
        bytes32 idempotencyKey,
        address seller,
        uint256 amount,
        uint64 deadline,
        bytes32 specHash,
        uint64 disputeWindow
    ) external whenNotPaused nonReentrant returns (bytes32 jobId) {
        if (seller == address(0) || seller == msg.sender) revert InvalidSeller();
        if (amount == 0 || amount > MAX_ESCROW_AMOUNT) revert AmountOutOfBounds();
        if (deadline <= block.timestamp) revert InvalidDeadline();
        if (disputeWindow < MIN_DISPUTE_WINDOW || disputeWindow > MAX_DISPUTE_WINDOW) {
            revert InvalidDisputeWindow();
        }
        if (specHash == bytes32(0)) revert EmptyHash();

        jobId = keccak256(abi.encodePacked(msg.sender, idempotencyKey));
        if (jobs[jobId].status != JobStatus.None) revert DuplicateIdempotencyKey();

        jobs[jobId] = Job({
            buyer: msg.sender,
            seller: seller,
            amount: amount,
            deadline: deadline,
            disputeWindow: disputeWindow,
            submittedAt: 0,
            disputeDeadline: 0,
            specHash: specHash,
            decisionHash: bytes32(0),
            status: JobStatus.Funded,
            refereePassed: false,
            bondPayer: address(0)
        });

        usdc.safeTransferFrom(msg.sender, address(this), amount);
        emit JobCreated(jobId, msg.sender, seller, amount, specHash);
    }

    // --- 2. Seller Submits Work Proof ---
    function submitWork(bytes32 jobId, bytes32 decisionHash) external whenNotPaused {
        Job storage job = jobs[jobId];
        if (job.status != JobStatus.Funded) revert InvalidStatus();
        if (msg.sender != job.seller) revert Unauthorized();
        if (block.timestamp > job.deadline) revert DeadlinePassed();
        if (decisionHash == bytes32(0)) revert EmptyHash();

        job.decisionHash = decisionHash;
        job.submittedAt = uint64(block.timestamp);
        job.status = JobStatus.Submitted;

        emit WorkSubmitted(jobId, decisionHash);
    }

    // --- 3. Tier 1: Automated Referee Decision ---
    // SECURITY INVARIANT: Referee can ONLY choose true (seller) or false (buyer).
    function resolveJob(bytes32 jobId, bool passed) external whenNotPaused {
        if (msg.sender != referee) revert Unauthorized();
        Job storage job = jobs[jobId];
        if (job.status != JobStatus.Submitted) revert InvalidStatus();

        job.refereePassed = passed;
        job.disputeDeadline = uint64(block.timestamp) + job.disputeWindow;
        job.status = JobStatus.Resolved;

        emit JobResolved(jobId, passed, job.disputeDeadline);
    }

    // --- 4. Finalize After Dispute Window ---
    function finalizeJob(bytes32 jobId) external whenNotPaused nonReentrant {
        Job storage job = jobs[jobId];
        if (job.status != JobStatus.Resolved) revert InvalidStatus();
        if (block.timestamp <= job.disputeDeadline) revert DisputeWindowActive();

        if (job.refereePassed) {
            _payoutSeller(jobId, job);
        } else {
            _refundBuyer(jobId, job);
        }
    }

    // --- 5. Tier 2: Dispute & Seller Auto-Refund ---
    function requestDispute(bytes32 jobId) external whenNotPaused {
        Job storage job = jobs[jobId];
        if (job.status != JobStatus.Resolved) revert InvalidStatus();
        if (msg.sender != job.buyer && msg.sender != job.seller) revert Unauthorized();
        if (block.timestamp > job.disputeDeadline) revert DisputeWindowClosed();

        job.status = JobStatus.Disputed;
        emit DisputeRequested(jobId, msg.sender);
    }

    function sellerAutoRefund(bytes32 jobId) external whenNotPaused nonReentrant {
        Job storage job = jobs[jobId];
        if (job.status != JobStatus.Disputed) revert InvalidStatus();
        if (msg.sender != job.seller) revert Unauthorized();

        _refundBuyer(jobId, job);
    }

    // --- 6. Tier 3: Paid Human Arbitration ---
    function escalateDispute(bytes32 jobId) external whenNotPaused nonReentrant {
        Job storage job = jobs[jobId];
        if (job.status != JobStatus.Disputed) revert InvalidStatus();
        if (msg.sender != job.buyer && msg.sender != job.seller) revert Unauthorized();

        job.bondPayer = msg.sender;
        job.status = JobStatus.Arbitration;

        usdc.safeTransferFrom(msg.sender, address(this), DISPUTE_BOND);
        emit DisputeEscalated(jobId, msg.sender, DISPUTE_BOND);
    }

    function resolveArbitration(bytes32 jobId, bool paySeller) external nonReentrant {
        if (msg.sender != arbitrator) revert Unauthorized();
        Job storage job = jobs[jobId];
        if (job.status != JobStatus.Arbitration) revert InvalidStatus();

        address bondWinner;
        if (paySeller) {
            _payoutSeller(jobId, job);
            bondWinner = (job.bondPayer == job.seller) ? job.seller : feeRecipient;
        } else {
            _refundBuyer(jobId, job);
            bondWinner = (job.bondPayer == job.buyer) ? job.buyer : feeRecipient;
        }

        usdc.safeTransfer(bondWinner, DISPUTE_BOND);
    }

    // --- 7. Automatic Timeout Refund (Works Even If Paused) ---
    function refundExpired(bytes32 jobId) external nonReentrant {
        Job storage job = jobs[jobId];
        bool sellerGhosted = (job.status == JobStatus.Funded && block.timestamp > job.deadline);
        bool refereeOffline = (
            job.status == JobStatus.Submitted &&
            block.timestamp > job.submittedAt + REFEREE_TIMEOUT
        );

        if (!sellerGhosted && !refereeOffline) revert NotExpiredYet();
        _refundBuyer(jobId, job);
    }

    // --- Admin Controls ---
    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function setReferee(address _referee) external onlyOwner {
        if (_referee == address(0)) revert ZeroAddress();
        referee = _referee;
        emit RefereeUpdated(_referee);
    }

    function setArbitrator(address _arbitrator) external onlyOwner {
        if (_arbitrator == address(0)) revert ZeroAddress();
        arbitrator = _arbitrator;
        emit ArbitratorUpdated(_arbitrator);
    }

    function setFeeRecipient(address _feeRecipient) external onlyOwner {
        if (_feeRecipient == address(0)) revert ZeroAddress();
        feeRecipient = _feeRecipient;
        emit FeeRecipientUpdated(_feeRecipient);
    }

    // --- Internal Helpers ---
    function _payoutSeller(bytes32 jobId, Job storage job) internal {
        job.status = JobStatus.Completed;
        uint256 fee = (job.amount * PROTOCOL_FEE_BPS) / BPS_DENOMINATOR;
        uint256 sellerAmount = job.amount - fee;

        usdc.safeTransfer(job.seller, sellerAmount);
        if (fee > 0) {
            usdc.safeTransfer(feeRecipient, fee);
        }
        emit JobCompleted(jobId, job.seller, sellerAmount, fee);
    }

    function _refundBuyer(bytes32 jobId, Job storage job) internal {
        job.status = JobStatus.Refunded;
        usdc.safeTransfer(job.buyer, job.amount);
        emit JobRefunded(jobId, job.buyer, job.amount);
    }
}